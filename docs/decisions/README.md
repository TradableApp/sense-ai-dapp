# Architecture Decision Records

Significant design decisions for `sense-ai-dapp` (and cross-repo decisions that originate
here), in the [Michael Nygard ADR format](https://github.com/joelparkerhenderson/architecture-decision-record):
**Context · Decision · Consequences · Status**.

Each ADR is immutable once accepted. A decision that changes a prior one does not edit it —
it adds a new ADR and marks the old one **Superseded by ADR-NNNN**, so the *reasoning history*
is preserved.

| # | Title | Status |
|---|-------|--------|
| [0001](0001-chat-message-state-single-source.md) | Single source of truth for chat message state | Accepted (deferred — post-testnet) |
| [0002](0002-e2e-isolation-fresh-account.md) | E2E isolation: fresh account per test, not snapshot/revert | Accepted |
| [0003](0003-conversation-added-indexing-invariant.md) | `ConversationAdded` must fire for every persisted conversation | Accepted |
| [0004](0004-subgraph-fees-from-feeconfig.md) | Subgraph reads fees from indexed `FeeConfig`, not `eth_calls` (cross-repo) | Accepted |
| [0005](0005-realtime-cross-device-sync-and-multi-tee.md) | Real-time cross-device sync + multi-TEE scaling (durable + live planes) | Accepted (Phase 1 and the live plane built and run on localnet; testnet run to come; Phase 2 not built) |
| [0006](0006-oracle-authorization-and-rotation.md) | Oracle authorization & rotation — multi-oracle role + shared decryption key (cross-repo) | Accepted (built; the dApp checks the oracle's key from chain and still encrypts to the build's key, and a cut-over between two live oracles has not been exercised) |
| [0007](0007-oracle-keys-from-the-rofl-key-service.md) | Oracle keys come from the ROFL key service, and the oracle publishes its own encryption key (cross-repo) | Accepted (built; the ROFL manifest step is left for deployment) |
| [0008](0008-remote-prompts-switch.md) | A remote switch closes paid actions per network and agent (Firestore, per chain and agent, last confirmed state, reason codes only) | Accepted |
| [0009](0009-session-message-and-history-key.md) | The history key comes from one EIP-4361 message bound to the wallet, the site and the chain | Accepted |
| [0010](0010-maximum-fee-and-cancellation-from-escrow.md) | Every paying call names the most it agrees to pay, and a cancellation is paid from the escrow (cross-repo; supersedes the update section in ADR-0004) | Accepted |
| [0011](0011-answer-ratings-by-keyed-id.md) | Answer ratings are stored under an id only the session key holder can compute | Accepted |
| [0012](0012-which-fees-come-back.md) | A prompt's or regeneration's fee is held by the escrow and can come back; a branch, rename or delete fee is paid to the treasury (cross-repo) | Accepted; decision 3 built 2026-12-03 |

> ADR-0004 records a `sense-ai-subgraph` decision here because it is the indexing guarantee
> ADR-0003 depends on and the work landed alongside this dApp work. If the subgraph repo later
> grows its own `docs/decisions/`, move it there and leave a pointer.

## When to write an ADR

Write one for a decision a future contributor would ask *"why is it like this?"* about — an
architectural shape, a non-obvious trade-off, or a rejected alternative. Not for routine
changes (those live in the PR body / commit message) or rules (those go in `CLAUDE.md`).
