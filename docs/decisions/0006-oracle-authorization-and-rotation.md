# 6. Oracle authorization & rotation — multi-oracle role + shared decryption key

**Status:** Accepted; built, except that the dApp checks the key it reads from chain rather than
encrypting to it, and that a cut-over between two live oracles has not been exercised (tracked by
[tokenized-ai-agent#42](https://github.com/TradableApp/tokenized-ai-agent/issues/42) +
[CU-86d3cx5qt](https://app.clickup.com/t/86d3cx5qt)). Built:

- the oracle role on the agent contract: OpenZeppelin access control with `ORACLE_ROLE`
  (`grantRole` / `revokeRole`), owner-only `addOracle` / `removeOracle`, and the `isOracle` read; the single
  `setOracle` address is gone;
- an oracle that waits for its role instead of stopping: without it, it answers nothing, keeps the
  prompts queued and answers them once it holds the role;
- the subgraph's oracle set (`Oracle`) and its immutable change history (`OracleChange`);
- the shared decryption key, as decided in
  [ADR-0007](0007-oracle-keys-from-the-rofl-key-service.md): the replicas of one ROFL app take the
  same key from the ROFL key service, and the oracle publishes it on the agent;
- the dApp reading that key from the agent (`oracleEncryptionKey()`, an `eth_call`, never the
  subgraph) and comparing it with the key it is built with (`VITE_ORACLE_PUBLIC_KEY`): while the
  two differ, or while no key is published on any network but localnet, prompts, regenerations,
  branches, renames and deletes are switched off before anything is paid
  (`src/lib/oracleKeyCheck.ts`, through the payment gate);
- the e2e specs `T-GOV-ORACLE-01..03`.

Not built: the dApp encrypting to the key it reads (it encrypts to the build's key, so a new key
needs a new build before paid actions reopen), and a cut-over between two live oracles, which the
localnet's single oracle process does not exercise. Who publishes the key, and what happens to it
when an oracle is removed, is decided in ADR-0007: the owner no longer sets it.

**Applies to:** system-wide (`tokenized-ai-agent` contracts + oracle, `sense-ai-subgraph`,
`sense-ai-dapp`) — recorded here alongside the other decision logs; move to an oracle/infra
`docs/decisions/` if one is created and leave a pointer.
**Date:** 2026-06-18

## Context

When this was written, `EVMAIAgent` authorized the oracle with a single mutable
`address public oracle` and an `onlyOracle` modifier (`msg.sender == oracle`, reverts
`UnauthorizedOracle`). `setOracle(address)` was an **atomic single-address swap** (owner-only).
Answer/state submission — `submitAnswer` and two siblings — was `onlyOracle`-gated. Crucially, the
oracle's **signer keypair was also its ECIES decryption identity**: the dApp encrypted each
prompt's session key to that key (`VITE_ORACLE_PUBLIC_KEY`, baked into the
dApp's build; at the time it was never read from chain).

The SenseAI e2e campaign (Area 9d, `T-GOV-ORACLE-02`) demonstrated cross-layer that a **naive oracle
rotation is not zero-downtime**: rotating `setOracle` while a prompt is in flight leaves the running
oracle unable to submit the answer — `submitAnswer` reverts with `UnauthorizedOracle` and the oracle
then hits a **FATAL non-retryable error + CRITICAL alert** that wedges its event loop. Every in-flight
prompt is **orphaned** (recoverable only via the refund path). This is exactly the AUDIT §9(b)
concern: "a prompt submitted under the OLD oracle still gets answered, _or_ the rotation is sequenced
so no prompt is orphaned."

The industry-standard pattern for rotating a privileged role without downtime is **role-based access
control with multiple concurrent holders** (grant-then-revoke with an overlap window), not a single
mutable address.

## Decision

Adopt **multi-oracle role-based authorization + a shared decryption key** ("Option B").

1. **Contract:** replace `address oracle` + `onlyOracle` with
   **OpenZeppelin `AccessControlUpgradeable` + an `ORACLE_ROLE`** (`onlyRole(ORACLE_ROLE)` on the
   three submit functions). Rotation becomes `grantRole(ORACLE_ROLE, new)` → cutover →
   `revokeRole(ORACLE_ROLE, old)`; the overlap window prevents in-flight orphaning. Storage-layout
   care for the UUPS upgrade (append state, preserve the `__gap`).
2. **Shared decryption key** across oracle instances — exactly ADR-0005's "shared app-scoped keypair
   via ROFL `appd`" (also required for multi-TEE horizontal scaling). With a shared key, _any_
   authorized oracle can decrypt and answer _any_ prompt, so the **new oracle seamlessly picks up
   in-flight AND new prompts** during the overlap — no drain dependency on the old oracle. This is why
   Option B is preferred over Option A (a distinct key per oracle, where the old oracle must drain its
   own old-key prompts while the dApp switches new prompts to the new key — more moving parts and no
   seamless takeover).
3. **dApp:** read the **active oracle key from chain** rather than the build-baked
   `VITE_ORACLE_PUBLIC_KEY` — this also closes the existing staleness gap (an on-chain rotation never
   reaches the env-baked dApp today, so prompts encrypted to a stale key are submitted but never
   answered).
4. **Oracle:** be multi-oracle-aware and **resilient** — a single auth/`onlyOracle` revert must not be
   a FATAL non-retryable wedge (the second finding above).
5. **Subgraph:** index an oracle **set** (`OracleAdded`/`OracleRemoved` or OZ `RoleGranted`/
   `RoleRevoked`) instead of today's single `ProtocolConfig.oracleAddress`. While reworking the
   governance indexing, also adopt the industry-standard **"current + immutable change-log"** pattern:
   keep the mutable `ProtocolConfig`/`FeeConfig` **singletons** for fast current-state reads, and add
   **immutable per-change entities** (`@entity(immutable: true)` — e.g. `OracleChange`/`TreasuryChange`/
   `FeeChange { previous, new, txHash, blockNumber, timestamp, sender }`), _or_ extend the existing
   immutable `Activity` entity with governance event types. Today governance changes keep only the
   latest value + `updatedAt` (no audit trail), whereas the codebase already uses the immutable-log
   pattern for _user_ actions via `Activity` — governance config should match it for the change history
   (when/from→to/by-whom) that admin operations need.

## Consequences

- **Positive:** zero-downtime oracle rotation (no orphaned in-flight prompts); the same shared-key
  primitive unlocks multi-TEE horizontal scaling (ADR-0005); closes the env-baked oracle-key staleness
  gap; aligns with battle-tested OZ `AccessControl`.
- **Negative / cost:** a **UUPS storage-layout change requiring re-audit + redeploy**; the shared key
  depends on the **ADR-0005 ROFL shared-app-key spike** (a HIGH-risk item); an extra authorized oracle
  is extra attack surface — the admin role must be tightly held and the old oracle revoked promptly
  after cutover.
- **Phased delivery:** P1 contract (AccessControl + `ORACLE_ROLE`, grant/revoke, events, storage-safe
  UUPS, Hardhat tests for overlap/no-orphan) → P2 oracle (multi-oracle + shared key + remove the
  FATAL-wedge) → P3 subgraph (oracle-set indexing) → P4 dApp (read active key from chain) → P5 e2e
  (assert a _sequenced_ rotation is zero-downtime, replacing the current orphan guard). P1, P2, P3
  and P5 are built. P4 is built as a check: the dApp reads the key and switches paid actions off
  when it is not the key the build encrypts to, and does not yet encrypt to the key it reads.
- **e2e:** `T-GOV-ORACLE-02` used to assert that a rotation orphaned the prompt in flight. It now
  asserts the opposite for a rotation with an overlap, and `T-GOV-ORACLE-03` asserts that an oracle
  whose role is removed mid-flight keeps the prompt and answers it once the role is back. The
  localnet runs one oracle process, so a cut-over between two live oracles is not exercised.
- **Alternatives rejected:** the single-address atomic swap (the earlier design — orphans in-flight prompts);
  Option A distinct-key-per-oracle (old oracle must drain, more complex dApp key-switching, no seamless
  takeover); operational "drain before rotating" (pause + wait for all pending to settle — doesn't
  help an _urgent_ rotation, e.g. a compromised key).
