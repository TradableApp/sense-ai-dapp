import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { decodeFunctionResult, encodeFunctionData, parseAbi, toHex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';

// Single source of truth for the subgraph endpoint, shared with the rest of the suite.
// It is env-overridable (VITE_THE_GRAPH_API_URL) and sync-config.sh builds it from
// $PORT_GRAPH/$SUBGRAPH_NAME, so hardcoding localhost:8000 here would silently point
// this poller at nothing the moment either changes — and an unreachable endpoint makes
// it skip serialization as a "graph-less context" while every other helper queries the
// real graph. That is the self-disabling this module exists to prevent.
import { CHAIN, rpc as chainRpc, sendFrom as chainSendFrom, getChainConfig } from './chain';
import { ESCROW_FEE_READS_ABI, escrowStatusName, type EscrowStatusName } from './feeAmounts';
import { GRAPH_URL } from './graph';

const execFileAsync = promisify(execFile);
// Sibling repo that owns the contracts + hardhat-upgrades plugin + the OZ upgrades manifest. Anchor on
// THIS file (e2e/helpers/) rather than process.cwd(), so it resolves correctly no matter where
// Playwright is launched from: e2e/helpers → e2e → sense-ai-dapp → <siblings>/tokenized-ai-agent.
const AGENT_REPO_DIR = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'..',
	'..',
	'..',
	'tokenized-ai-agent',
);

// Single source of truth for the chain RPC, mirroring GRAPH_URL in ./graph. sync-config.sh
// writes VITE_CHAIN_RPC_URL from $PORT_HARDHAT, so hardcoding the port here would create a
// second source of truth that silently diverges the moment the port changes — every helper
// in this file would then talk to nothing while the dApp talked to the real chain. That is
// exactly the failure the hardcoded subgraph URL caused (CU-86d3dwme6): an unreachable
// endpoint produced a skipped wait rather than an error.
export const RPC_URL: string =
	CHAIN === 'testnet'
		? getChainConfig().rpcUrl
		: process.env.VITE_CHAIN_RPC_URL || 'http://127.0.0.1:8545';

// ── Per-test fresh accounts ───────────────────────────────────────────────────
// Hardhat's deterministic dev accounts (mnemonic "test test … junk"). Account 0
// is the deployer/oracle and account 1 is the legacy shared user (see
// mock-wallet.ts) — both are RESERVED. Indices 2..249 are derived from the
// mnemonic for per-test "fresh user" isolation: a test that needs a pristine
// history + plan claims one (via helpers/fresh-account.ts) so its on-chain state
// never collides with another test's. The pool is derived rather than hardcoded
// because a full serial run plus retry-spawned workers can consume more than the
// node's 20 prefunded accounts (a full run with retries burned through 58).
// allocateFreshAccount provisions every claim via enableFreshAccount
// (hardhat_setBalance + hardhat_impersonateAccount) — indices ≥ 20 are unusable
// without it.
// PUBLIC Hardhat test keys — NEVER use on any real network.
export interface HardhatAccount {
	address: string;
	privateKey: string;
}

const HARDHAT_MNEMONIC = 'test test test test test test test test test test test junk';
const FRESH_POOL_FIRST_INDEX = 2;
const FRESH_POOL_LAST_INDEX = 249;

export const FRESH_TEST_ACCOUNTS: readonly HardhatAccount[] = Array.from(
	{ length: FRESH_POOL_LAST_INDEX - FRESH_POOL_FIRST_INDEX + 1 },
	(_, i) => {
		const account = mnemonicToAccount(HARDHAT_MNEMONIC, {
			addressIndex: FRESH_POOL_FIRST_INDEX + i,
		});
		const key = account.getHdKey().privateKey;
		if (!key) {
			throw new Error(
				`fresh-account pool: no private key derived for index ${
					FRESH_POOL_FIRST_INDEX + i
				} — viem HD derivation contract changed?`,
			);
		}
		return {
			address: account.address,
			privateKey: toHex(key),
		};
	},
);

// Every call goes through the chain adapter: on testnet it refuses dev-node methods (so a
// localnet-only helper used from a testnet spec fails at the call, not as a confusing revert).
const rpc = chainRpc;

export async function getBlockNumber(): Promise<number> {
	const hex = (await rpc('eth_blockNumber')) as string;
	return parseInt(hex, 16);
}

export async function getBalance(address: string): Promise<bigint> {
	const hex = (await rpc('eth_getBalance', [address, 'latest'])) as string;
	return BigInt(hex);
}

/** Dev-node only: make a derived fresh-pool account fully usable. Indices ≥ 20 are
 *  outside the node's default 20 managed accounts, so they need BOTH an ETH balance
 *  (hardhat_setBalance) AND node-side signing rights (hardhat_impersonateAccount —
 *  the mock wallet submits via eth_sendTransaction, which only works for accounts
 *  the node manages or impersonates; without it: "Unknown account 0x…"). */
export async function enableFreshAccount(address: string, wei: bigint): Promise<void> {
	if (CHAIN !== 'localnet') {
		throw new Error(
			'enableFreshAccount is a dev-node operation — on testnet accounts are funded by the treasury',
		);
	}
	await rpc('hardhat_setBalance', [address, toHex(wei)]);
	await rpc('hardhat_impersonateAccount', [address]);
}

export async function mineBlocks(count: number): Promise<void> {
	await rpc('hardhat_mine', [`0x${count.toString(16)}`]);
}

export async function increaseTime(seconds: number): Promise<void> {
	await rpc('evm_increaseTime', [seconds]);
	await rpc('evm_mine', []);
}

export async function takeSnapshot(): Promise<string> {
	return (await rpc('evm_snapshot')) as string;
}

/** CONSECUTIVE unparseable bodies before warning (once) that the endpoint may be wrong.
 *  Consecutive, not cumulative: a wrong service on the port fails every single poll,
 *  whereas graph-node restarting returns a few error pages and then recovers — and the
 *  latter is explicitly the case this must NOT warn about. */
const PARSE_ERROR_WARN_AFTER = 5;

/** Poll the local subgraph's `_meta` head until it reaches `target`, or fail loudly.
 *
 *  This is the serialization that keeps each revert's mini-reorg small; without it
 *  unawaited reorgs queue into a backlog that strands the subgraph and silently kills
 *  answer hydration suite-wide (LOCALNET_SETUP troubleshooting).
 *
 *  It used to be "tolerant": ANY fetch rejection returned immediately, and the abort
 *  was 5s. That made the guard SELF-DISABLING exactly when it was needed — once
 *  graph-node is busy retrying a reorg it answers slowly, the 5s abort trips, the catch
 *  returns, serialization silently stops, and the next revert compounds the backlog.
 *  Observed: the subgraph stranded 59 blocks behind on a FRESH chain while this
 *  function's timeout error never once fired.
 *
 *  Now it separates the two cases:
 *    - graph genuinely absent (connection refused / DNS) → skip once, but SAY SO.
 *      Graph-less contexts (unit-ish specs that revert but never read the subgraph)
 *      must not break.
 *    - graph present but not advancing → keep waiting, then THROW. A stalled
 *      subgraph is the failure this exists to catch; it must never pass silently.
 *
 *  `timeoutMs` is a floor on the wait, not a hard ceiling: the deadline is checked at
 *  the top of the loop, so a request begun just before it expires runs to completion.
 *  Worst case is `timeoutMs + 15_500ms` (one full per-request abort plus the poll
 *  sleep). Pre-existing — the 5s abort gave the same shape — and harmless here, since
 *  the per-request abort still stops an unbounded stall from wedging afterEach.
 */
async function waitForGraphHead(target: number, timeoutMs = 120_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let everReachable = false;
	let lastHead: number | null = null;
	let connectionFailures = 0;
	// Consecutive, reset by any clean response (see PARSE_ERROR_WARN_AFTER); the
	// cumulative total is kept separately so the failure message can still report it.
	let parseErrors = 0;
	let parseErrorsTotal = 0;
	let timeouts = 0;
	// everReachable means "something is listening" and is set by a timeout too. This is
	// the narrower fact: an HTTP response of ANY kind arrived — including a 502 with an
	// HTML body. Deliberately NOT "responded usefully": it is set before res.json(), so
	// a run that returns unparseable bodies every time still counts as having responded,
	// and the diagnosis correctly reaches "answered but never returned an indexed head —
	// is the right service on that port?" rather than claiming nothing ever responded.
	// Moving it after the parse inverts that: a wrong service replying HTML 200 to every
	// poll would be reported as "never returned a response", which is false and points
	// at a stalled reorg instead of at the wrong service.
	let everSentHttpResponse = false;
	// MUST reflect only the LATEST poll: a transient startup error that later recovers
	// must not out-rank the real diagnosis. Enforced STRUCTURALLY by clearing it at the
	// top of every iteration rather than in each exit path — relying on individual
	// branches to remember has already produced this bug twice (a clean response, then
	// an unparseable one), and a timeout would have been a third. (graphErrors keeps the
	// cumulative count for reporting, since "errored earlier but recovered" is context.)
	let lastGraphError: string | null = null;
	let graphErrors = 0;

	while (Date.now() < deadline) {
		// Hoisted so the catch can ask the SIGNAL whether our own timeout fired,
		// rather than trying to identify the error — see the catch for why.
		const signal = AbortSignal.timeout(15_000);
		// Lets the catch tell a body-parse failure apart from a connection failure,
		// so each counter means exactly what its name says.
		let gotResponse = false;
		// Only THIS iteration's GraphQL error may survive to the diagnosis.
		lastGraphError = null;
		try {
			const res = await fetch(GRAPH_URL, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ query: '{_meta{block{number}}}' }),
				// 15s, not 5s: a graph-node mid-reorg is slow to answer, and aborting
				// early is what previously disabled this guard.
				signal,
			});
			// ANY HTTP response proves the endpoint exists, so mark it reachable BEFORE
			// parsing. graph-node can answer with a non-JSON body while starting up; if
			// that parse throw were left to the catch it would be miscounted as a
			// connection failure and could bail as "absent" — an endpoint that just
			// replied to us.
			gotResponse = true;
			everReachable = true;
			everSentHttpResponse = true;
			const body = (await res.json()) as {
				data?: { _meta?: { block?: { number?: number } } };
				errors?: Array<{ message: string }>;
			};
			// Reset the consecutive run ONLY now that the body has actually parsed.
			// Resetting on the mere arrival of a response would zero the counter every
			// iteration and the catch would re-increment it to 1, so the warning below
			// could never reach its threshold — an unreachable warning is worse than no
			// warning, because the code reads as though the case were covered.
			parseErrors = 0;
			// graph-node reports a MISSING or FAILED subgraph as GraphQL errors, not as a
			// transport failure — so without this the loop just sees "no head", waits the
			// full deadline and then blames a reorg backlog, discarding the one message
			// that said what was actually wrong. Mirrors graphQuery() in ./graph.
			if (body.errors?.length) {
				lastGraphError = body.errors[0].message;
				graphErrors += 1;
			}
			const head = body.data?._meta?.block?.number;
			// No `_meta` yet (subgraph still deploying) → keep waiting rather than
			// assuming it never will have one.
			if (typeof head === 'number') {
				lastHead = head;
				if (head >= target) return;
			}
		} catch {
			// Distinguish "graph is slow" from "graph is absent" via the SIGNAL, not the
			// error. Error identity is not portable across the runtimes this suite runs
			// under — measured 2026-07-27:
			//
			//                        | Bun            | Node
			//   AbortSignal.timeout  | TimeoutError   | TypeError
			//   AbortController.abort| AbortError     | TypeError
			//   connection refused   | Error          | TypeError
			//
			// so a name check (e.g. `err.name === 'AbortError'`) matches nothing on Bun
			// and cannot discriminate at all on Node. `signal.aborted` is true iff OUR
			// 15s timeout fired, on every runtime.
			if (signal.aborted) {
				// Graph accepted the request but was too slow to answer — that is the
				// STRUGGLING case, i.e. exactly what this guard exists to wait out.
				// Counting it toward "absent" is what made the old guard self-disable.
				timeouts += 1;
				// The endpoint is `localhost`, where connect() either succeeds or is
				// refused immediately — a 15s wait on loopback cannot be a pending
				// connection, so something IS listening and simply did not answer in
				// time. Treat that as proof of reachability, exactly as an HTTP
				// response is above. Without this, a graph that is slow and THEN dies
				// (timeouts, then 3 refusals) would trip the bail below and skip
				// serialization while reporting a "graph-less context" — the silent
				// self-disabling this function exists to prevent, in miniature.
				//
				// Deliberately no early bail on timeouts alone: a listener that never
				// answers within the full deadline is a BROKEN graph, not an absent
				// one, and must fail loudly rather than be skipped past.
				everReachable = true;
			} else if (gotResponse) {
				// Responded, but the body would not parse (graph-node restarting can
				// answer with a non-JSON error page). Tracked separately so the final
				// message never calls this a connection failure.
				parseErrors += 1;
				parseErrorsTotal += 1;
				// Warn but do NOT return: unlike a connection refusal, sustained parse
				// errors have a legitimate cause (graph-node serving error pages while
				// its GraphQL stack comes back up after a reorg), so bailing would
				// reintroduce the silent skip. `===` not `>=` so it fires once per
				// consecutive run rather than on all ~240 remaining polls (the counter
				// resets on a clean parse, so alternating runs of 5+ can warn again —
				// which is wanted: each sustained run is separately worth reporting).
				if (parseErrors === PARSE_ERROR_WARN_AFTER) {
					console.warn(
						`[revertToSnapshot] ${GRAPH_URL} returned ${parseErrors} unparseable responses — ` +
							'is the right service on that port? Still waiting; graph assertions after ' +
							'this revert would read phantom state if it never recovers.',
					);
				}
			} else {
				// A fast, connection-level rejection (refused / DNS) is real evidence of
				// an absent endpoint. Only bail once we've never had a good answer AND
				// seen several of these; after even one good answer, a later failure
				// means it is struggling, so we keep waiting.
				connectionFailures += 1;
				if (!everReachable && connectionFailures >= 3) {
					console.warn(
						`[revertToSnapshot] subgraph endpoint refused ${connectionFailures} connections — ` +
							'skipping graph re-sync wait (graph-less context). Graph assertions after this ' +
							'revert would read phantom state.',
					);
					return;
				}
			}
		}
		await new Promise(r => setTimeout(r, 500));
	}

	// A reorg backlog is only ONE of the ways this can fail, and naming it
	// unconditionally sends the reader to the wrong part of LOCALNET_SETUP. Diagnose
	// from what we actually observed, most specific first.
	let diagnosis: string;
	if (lastGraphError) {
		diagnosis = `graph is still reporting "${lastGraphError}" — the subgraph is missing or has FAILED, which is not a reorg backlog.`;
	} else if (!everReachable) {
		diagnosis = `nothing answered at ${GRAPH_URL} — check the graph is up and that this URL matches the one the suite queries.`;
	} else if (!everSentHttpResponse) {
		diagnosis = `${GRAPH_URL} accepted connections but never returned a response within 15s — graph-node is alive and not answering; suspect a stalled reorg or an OOM.`;
	} else if (lastHead === null) {
		diagnosis = `${GRAPH_URL} answered but never returned an indexed head — is the subgraph deployed, and is the right service on that port?`;
	} else {
		diagnosis = 'graph-node reorg backlog; see LOCALNET_SETUP troubleshooting.';
	}

	throw new Error(
		`revertToSnapshot: subgraph did not re-sync to block ${target} within ${timeoutMs}ms ` +
			`(last observed head: ${lastHead ?? 'none'}, ${timeouts} request timeout(s), ` +
			`${parseErrorsTotal} unparseable response(s), ${graphErrors} graph error(s), ` +
			`${connectionFailures} connection failure(s)) — ${diagnosis}`,
	);
}

export async function revertToSnapshot(snapshotId: string): Promise<void> {
	// evm_revert rewinds the CHAIN but not graph-node: its high-water mark stays at
	// the orphaned timeline's head, so waitForIndexing() no-ops (already "past" the
	// target block) and entities from the new timeline never index — every graph
	// assertion after a bare revert reads PHANTOM pre-revert state. Mine the new
	// timeline past the old head so graph-node detects the longer canonical chain
	// and reorgs onto it.
	const preRevertHead = await getBlockNumber();
	await rpc('evm_revert', [snapshotId]);
	const postRevertHead = await getBlockNumber();
	if (preRevertHead > postRevertHead) {
		await mineBlocks(preRevertHead - postRevertHead + 2);
		// …and WAIT for graph-node to unwind + re-sync before the next test runs.
		// Its reorg machinery processes one block per operation: dozens of
		// unawaited mini-reorgs queue into an hours-long backlog that strands the
		// subgraph far behind the chain (observed: 66 blocks), after which answer
		// hydration — which reads through the subgraph — silently dies suite-wide.
		// Serializing here keeps each unwind small (seconds) and the subgraph
		// current for every later spec. Skipped gracefully if the graph isn't up.
		await waitForGraphHead(await getBlockNumber());
	}
}

/** Install per-test chain snapshot/revert hooks for a spec. Call ONCE at the
 *  top of the describe (BEFORE any spec-local beforeEach, so state setup like
 *  fundAndActivatePlan lands inside the snapshot and is restored by the
 *  revert). Replaces the hand-rolled snapshotId + beforeEach/afterEach pattern
 *  that five specs each maintained separately.
 *
 *  SERIAL SUITES ONLY. The snapshot id lives in one closure shared by every test in
 *  the describe, and evm_snapshot/evm_revert are global to the node — with more than one
 *  worker, test A's afterEach could revert to test B's snapshot. playwright.config keeps
 *  the E2E_LOCAL_SERVICES run at workers=1 for exactly this reason; that constraint is
 *  restated here because this helper is reusable and its signature does not imply it.
 *
 *  Pass Playwright's `test` object. The parameter is typed structurally rather than as
 *  `Pick<TestType<…>, 'beforeEach' | 'afterEach'>` on purpose: it keeps the hook logic
 *  decoupled from Playwright's fixture generics, so the ordering/guard behaviour can be
 *  exercised against a plain stub runner. Verified to compile with
 *  `strictFunctionTypes: true` — a zero-arg callback is assignable to Playwright's
 *  richer `(args, testInfo)` signature, so this is not relying on method bivariance. */
export function useChainSnapshot(testRunner: {
	beforeEach: (_fn: () => Promise<void>) => void;
	afterEach: (_fn: () => Promise<void>) => void;
}): void {
	// `string | undefined`, not `string`: TypeScript's definite-assignment analysis does
	// not cross the async-callback boundary, so a bare `let snapshotId: string` type-checks
	// while still being undefined at runtime. If takeSnapshot() throws in beforeEach,
	// Playwright STILL runs afterEach — reverting to `undefined` then raises a second,
	// confusing RPC error that buries the real one in the CI log.
	let snapshotId: string | undefined;
	testRunner.beforeEach(async () => {
		snapshotId = await takeSnapshot();
	});
	testRunner.afterEach(async () => {
		if (snapshotId === undefined) return;
		// Clear BEFORE awaiting: if the revert itself throws, the id is already spent and
		// must not be retried by a later hook.
		const id = snapshotId;
		snapshotId = undefined;
		await revertToSnapshot(id);
	});
}

export async function isHardhatRunning(): Promise<boolean> {
	try {
		await getBlockNumber();
		return true;
	} catch {
		return false;
	}
}

export async function getCurrentBlock(): Promise<number> {
	return getBlockNumber();
}

// ERC-20 ABI function selectors
const BALANCE_OF_SELECTOR = '0x70a08231';
const ALLOWANCE_SELECTOR = '0xdd62ed3e';

function padAddress(address: string): string {
	return `0x${address.replace('0x', '').toLowerCase().padStart(64, '0')}`;
}

async function callContract(contractAddress: string, data: string): Promise<string> {
	return (await rpc('eth_call', [{ to: contractAddress, data }, 'latest'])) as string;
}

export async function getFeeTokenBalance(
	tokenAddress: string,
	accountAddress: string,
): Promise<bigint> {
	const data = BALANCE_OF_SELECTOR + padAddress(accountAddress).slice(2);
	const result = await callContract(tokenAddress, data);
	return BigInt(result);
}

export async function getEscrowBalance(
	tokenAddress: string,
	escrowAddress: string,
): Promise<bigint> {
	const data = BALANCE_OF_SELECTOR + padAddress(escrowAddress).slice(2);
	const result = await callContract(tokenAddress, data);
	return BigInt(result);
}

export async function getAllowance(
	tokenAddress: string,
	ownerAddress: string,
	spenderAddress: string,
): Promise<bigint> {
	const data =
		ALLOWANCE_SELECTOR + padAddress(ownerAddress).slice(2) + padAddress(spenderAddress).slice(2);
	const result = await callContract(tokenAddress, data);
	return BigInt(result);
}

// ── Funding (the localnet "treasury": there is no faucet on localnet) ─────────
const TRANSFER_SELECTOR = '0xa9059cbb'; // transfer(address,uint256)
// Hardhat account 0 — deployer/treasury; holds the fee token's supply and is
// unlocked on the node, so eth_sendTransaction needs no signing key.
export const DEPLOYER_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

function padUint(value: bigint): string {
	return value.toString(16).padStart(64, '0');
}

/** The account that hands out fee tokens: Hardhat's deployer (unlocked, holds the supply) on
 *  localnet; the funded test treasury on testnet. */
function fundingSource(): string {
	const cfg = getChainConfig();
	return cfg.chain === 'testnet' ? cfg.treasuryAddress : DEPLOYER_ADDRESS;
}

/**
 * Fund a user with fee tokens from the chain's funding source — the deployer/treasury
 * (account 0) on localnet, where the full supply is minted to it at deploy time
 * so users start with none; the test treasury on testnet. On a token that moves only to or
 * from listed addresses the source must be listed; the deployer owns the token on localnet.
 * @param amount Amount in base units (wei-scale, 18 decimals).
 */
export async function fundFeeToken(
	tokenAddress: string,
	toAddress: string,
	amount: bigint,
): Promise<void> {
	// The source's tokens are finite PER CHAIN: every fresh-account claim transfers
	// some away, and heavy live-chain rerunning can drain it to zero. When that
	// happens plan activation fails silently and specs die with an opaque
	// "composer not found" — fail loudly at the source instead.
	const from = fundingSource();
	const balData = `0x70a08231${padAddress(from).slice(2)}`;
	const balHex = (await rpc('eth_call', [{ to: tokenAddress, data: balData }, 'latest'])) as string;
	if (BigInt(balHex) < amount) {
		const remedy =
			CHAIN === 'testnet'
				? 'Top up the test treasury (sense-ai-e2e docs/TESTNET_RUN.md).'
				: 'The chain has been reused past its token supply — restart the stack ' +
				  '(sense-ai-e2e: stop-e2e.sh + start-e2e.sh) for a fresh chain.';
		throw new Error(
			`fundFeeToken: funding source has too few tokens (${BigInt(balHex)} < ${amount}). ${remedy}`,
		);
	}
	const data = `${TRANSFER_SELECTOR}${padAddress(toAddress).slice(2)}${padUint(
		amount,
	)}` as `0x${string}`;
	await chainSendFrom({ from, to: tokenAddress, data });
}

// ── Plan activation + fee control (programmatic, no UI) ───────────────────────
// The test user (Hardhat account 1) and the deployer/owner (account 0) are both
// unlocked on the local node, so eth_sendTransaction is authorized without a
// signature. Calldata is viem-encoded so selectors are exact (these calls take
// address/bytes args that are fiddly to hand-roll). Mirrors the on-chain writes
// the dApp makes via ManagePlanModal (approve → setSpendingLimit) and the
// owner-only setPromptFee used to change the per-prompt cost.
const ESCROW_ABI = parseAbi([
	'function setSpendingLimit(uint256 _allowance, uint256 _expiresAt)',
	'function setPromptFee(uint256 _newFee)',
	'function setBranchFee(uint256 _newFee)',
	'function setCancellationFee(uint256 _newFee)',
	'function setMetadataUpdateFee(uint256 _newFee)',
	'function setTreasury(address _newTreasury)',
	'function transferOwnership(address newOwner)',
	'function acceptOwnership()',
	'function pendingOwner() view returns (address)',
	'function promptFee() view returns (uint256)',
	'function cancellationFee() view returns (uint256)',
	'function treasury() view returns (address)',
	'function owner() view returns (address)',
	'function spendingLimits(address) view returns (uint256 allowance, uint256 spentAmount, uint256 expiresAt)',
	'function processRefund(uint256 _answerMessageId)',
]);
const ERC20_APPROVE_ABI = parseAbi(['function approve(address spender, uint256 amount)']);
// EVMAIAgent authorizes oracles through a role several addresses can hold at once
// (addOracle / removeOracle → RoleGranted / RoleRevoked → the subgraph's Oracle set).
const AGENT_ABI = parseAbi([
	'function isOracle(address _account) view returns (bool)',
	'function addOracle(address _oracle)',
	'function removeOracle(address _oracle)',
]);

export async function getLatestBlockTimestamp(): Promise<number> {
	const block = (await rpc('eth_getBlockByNumber', ['latest', false])) as { timestamp: string };
	return parseInt(block.timestamp, 16);
}

// Localnet: eth_sendTransaction from an unlocked/impersonated account. Testnet: signed in Node
// by the keyring (treasury or a seed-derived account); an owner-only call from the deployer
// fails there with "no key for 0x0DEC…", which is the intended answer on a public chain.
async function sendFrom(from: string, to: string, data: string): Promise<void> {
	await chainSendFrom({ from, to, data: data as `0x${string}` });
}

/** ERC-20 approve(spender, amount) sent by `ownerAddress` (an unlocked account). */
export async function approveFeeToken(
	tokenAddress: string,
	ownerAddress: string,
	spenderAddress: string,
	amount: bigint,
): Promise<void> {
	const data = encodeFunctionData({
		abi: ERC20_APPROVE_ABI,
		functionName: 'approve',
		args: [spenderAddress as `0x${string}`, amount],
	});
	await sendFrom(ownerAddress, tokenAddress, data);
}

/**
 * Activate a spending plan for `userAddress` exactly as the dApp does, but
 * programmatically: ERC-20 approve(escrow, allowance) → setSpendingLimit(
 * allowance, now + durationSec). The allowance model escrows tokens per-prompt
 * (no upfront move), so this is the precondition for sending a real prompt.
 * @param allowance Spending limit in base units (wei-scale, 18 decimals).
 */
export async function activatePlan(
	tokenAddress: string,
	escrowAddress: string,
	userAddress: string,
	allowance: bigint,
	durationSec = 30 * 24 * 60 * 60,
): Promise<void> {
	await approveFeeToken(tokenAddress, userAddress, escrowAddress, allowance);
	const expiresAt = (await getLatestBlockTimestamp()) + durationSec;
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'setSpendingLimit',
		args: [allowance, BigInt(expiresAt)],
	});
	await sendFrom(userAddress, escrowAddress, data);
}

/**
 * Claim a refund for a stuck (never-answered) prompt, signed by the user. The contract
 * requires `block.timestamp >= escrow.createdAt + REFUND_TIMEOUT` (1h) and the job to be
 * unfinalized, so advance EVM time with `increaseTime` first. The dApp's in-app refund
 * affordance is wall-clock-gated (Date.now), which `increaseTime` can't move, so a cross-layer
 * refund test drives the on-chain claim here and verifies the subgraph/dApp reflect it.
 * @param answerMessageId The PromptRequest id (= answerMessageId) of the stuck prompt.
 */
export async function processRefund(
	escrowAddress: string,
	userAddress: string,
	answerMessageId: bigint | string,
): Promise<void> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'processRefund',
		args: [BigInt(answerMessageId)],
	});
	await sendFrom(userAddress, escrowAddress, data);
}

/** Read the current per-prompt fee (wei-scale) from the escrow. */
export async function getPromptFee(escrowAddress: string): Promise<bigint> {
	const data = encodeFunctionData({ abi: ESCROW_ABI, functionName: 'promptFee', args: [] });
	const result = await callContract(escrowAddress, data);
	return BigInt(result);
}

/** Read the current cancellation fee (wei-scale) from the escrow. */
export async function getCancellationFee(escrowAddress: string): Promise<bigint> {
	const data = encodeFunctionData({ abi: ESCROW_ABI, functionName: 'cancellationFee', args: [] });
	const result = await callContract(escrowAddress, data);
	return BigInt(result);
}

export interface EscrowFees {
	promptFee: bigint;
	cancellationFee: bigint;
	branchFee: bigint;
	metadataUpdateFee: bigint;
}

async function readEscrowFee(
	escrowAddress: string,
	functionName: 'promptFee' | 'cancellationFee' | 'branchFee' | 'metadataUpdateFee',
): Promise<bigint> {
	const data = encodeFunctionData({ abi: ESCROW_FEE_READS_ABI, functionName });
	const result = await callContract(escrowAddress, data);
	return decodeFunctionResult({
		abi: ESCROW_FEE_READS_ABI,
		functionName,
		data: result as `0x${string}`,
	});
}

/**
 * The four fees the escrow charges now (base units). A spec reads them just before the action
 * it measures and derives every expected amount from them, so no fee is written into a test.
 */
export async function getEscrowFees(escrowAddress: string): Promise<EscrowFees> {
	// One at a time: a public node is not sent a burst for four constant reads.
	const promptFee = await readEscrowFee(escrowAddress, 'promptFee');
	const cancellationFee = await readEscrowFee(escrowAddress, 'cancellationFee');
	const branchFee = await readEscrowFee(escrowAddress, 'branchFee');
	const metadataUpdateFee = await readEscrowFee(escrowAddress, 'metadataUpdateFee');
	return { promptFee, cancellationFee, branchFee, metadataUpdateFee };
}

export interface EscrowEntry {
	user: string;
	amount: bigint;
	createdAt: bigint;
	status: EscrowStatusName;
}

/**
 * The escrow's record of one payment, `escrows(id)`; the id is the answer's message id. It is
 * kept per id, so on a shared chain it is the user's own figure, as the spending limit is.
 */
export async function getEscrowEntry(
	escrowAddress: string,
	escrowId: bigint | string,
): Promise<EscrowEntry> {
	const data = encodeFunctionData({
		abi: ESCROW_FEE_READS_ABI,
		functionName: 'escrows',
		args: [BigInt(escrowId)],
	});
	const result = await callContract(escrowAddress, data);
	const [user, amount, createdAt, status] = decodeFunctionResult({
		abi: ESCROW_FEE_READS_ABI,
		functionName: 'escrows',
		data: result as `0x${string}`,
	});
	return { user, amount, createdAt, status: escrowStatusName(status) };
}

const DECIMALS_ABI = parseAbi(['function decimals() view returns (uint8)']);

/** The fee token's decimals as the token reports them, for comparing amounts a page shows. */
export async function getFeeTokenDecimals(tokenAddress: string): Promise<number> {
	const data = encodeFunctionData({ abi: DECIMALS_ABI, functionName: 'decimals' });
	const result = await callContract(tokenAddress, data);
	return decodeFunctionResult({
		abi: DECIMALS_ABI,
		functionName: 'decimals',
		data: result as `0x${string}`,
	});
}

/**
 * Set the per-prompt fee (owner-only). Sent by the deployer (account 0), which
 * is the contract owner on localnet. @param newFee in base units (wei-scale).
 */
export async function setPromptFee(escrowAddress: string, newFee: bigint): Promise<void> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'setPromptFee',
		args: [newFee],
	});
	await sendFrom(DEPLOYER_ADDRESS, escrowAddress, data);
}

/** Set the per-branch fee (owner-only). @param newFee wei-scale. */
export async function setBranchFee(escrowAddress: string, newFee: bigint): Promise<void> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'setBranchFee',
		args: [newFee],
	});
	await sendFrom(DEPLOYER_ADDRESS, escrowAddress, data);
}

/** Set the cancellation fee (owner-only). @param newFee wei-scale. */
export async function setCancellationFee(escrowAddress: string, newFee: bigint): Promise<void> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'setCancellationFee',
		args: [newFee],
	});
	await sendFrom(DEPLOYER_ADDRESS, escrowAddress, data);
}

/** Set the metadata-update fee (owner-only). @param newFee wei-scale. */
export async function setMetadataUpdateFee(escrowAddress: string, newFee: bigint): Promise<void> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'setMetadataUpdateFee',
		args: [newFee],
	});
	await sendFrom(DEPLOYER_ADDRESS, escrowAddress, data);
}

/** Set the treasury payout address (owner-only). Sent by the deployer/owner (account 0). */
export async function setTreasury(escrowAddress: string, newTreasury: string): Promise<void> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'setTreasury',
		args: [newTreasury as `0x${string}`],
	});
	await sendFrom(DEPLOYER_ADDRESS, escrowAddress, data);
}

/** Read the current treasury payout address from the escrow. */
export async function getTreasury(escrowAddress: string): Promise<string> {
	const data = encodeFunctionData({ abi: ESCROW_ABI, functionName: 'treasury', args: [] });
	const result = await callContract(escrowAddress, data);
	// eth_call returns a 32-byte word; the address is the low 20 bytes.
	return `0x${result.slice(-40)}`;
}

/** Read the current owner of an Ownable contract (escrow or agent). */
export async function getOwner(contractAddress: string): Promise<string> {
	const data = encodeFunctionData({ abi: ESCROW_ABI, functionName: 'owner', args: [] });
	const result = await callContract(contractAddress, data);
	return `0x${result.slice(-40)}`;
}

/** Read the address ownership has been offered to and not yet accepted by (zero when none). */
export async function getPendingOwner(contractAddress: string): Promise<string> {
	const data = encodeFunctionData({ abi: ESCROW_ABI, functionName: 'pendingOwner', args: [] });
	const result = await callContract(contractAddress, data);
	return `0x${result.slice(-40)}`;
}

/**
 * Offer ownership of the escrow to `newOwner`. (The agent takes the same two calls, and the
 * calldata is the same whichever ABI encodes it.) Ownership moves in two steps: the offer
 * changes nothing until `newOwner` accepts it, so the sender is still the owner afterwards.
 * @param fromAddress the CURRENT owner sending the tx (defaults to the deployer/owner, account 0).
 */
export async function offerOwnership(
	contractAddress: string,
	newOwner: string,
	fromAddress: string = DEPLOYER_ADDRESS,
): Promise<void> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'transferOwnership',
		args: [newOwner as `0x${string}`],
	});
	await sendFrom(fromAddress, contractAddress, data);
}

/** Accept an ownership offer as `newOwner` (an unlocked account), which makes it the owner. */
export async function acceptOwnership(contractAddress: string, newOwner: string): Promise<void> {
	const data = encodeFunctionData({ abi: ESCROW_ABI, functionName: 'acceptOwnership', args: [] });
	await sendFrom(newOwner, contractAddress, data);
}

/**
 * Move ownership to `newOwner` completely: the current owner offers it and `newOwner` accepts.
 * @param fromAddress the CURRENT owner sending the offer (defaults to the deployer, account 0).
 */
export async function transferOwnership(
	contractAddress: string,
	newOwner: string,
	fromAddress: string = DEPLOYER_ADDRESS,
): Promise<void> {
	await offerOwnership(contractAddress, newOwner, fromAddress);
	await acceptOwnership(contractAddress, newOwner);
}

/**
 * Set the per-prompt fee as a SPECIFIC sender (not the default deployer) — used to assert that the
 * new owner can set fees and the old owner can no longer (the call reverts and this promise rejects).
 */
/** Capture the escrow's global promptFee before each test and restore it after — the
 *  forward-only equivalent of a chain revert for a value that fresh accounts cannot isolate.
 *
 *  Extracted because the guard below was duplicated in FOUR describe blocks of
 *  contract-cost.spec.ts, which is the same drift surface useChainSnapshot was extracted to
 *  remove: a fix applied to one copy would not reach the other three, and this guard is
 *  safety-critical (an unrestored fee leaks into every later spec that assumes the default).
 *
 *  Call ONCE at the top of the describe, BEFORE any beforeEach that changes the fee — hooks
 *  run in registration order, so the capture must be registered first. Same ordering contract
 *  as useChainSnapshot, and unenforceable by types for the same reason.
 *
 *  LIMITATION, inherent to forward-only restoration: if the restoring setPromptFee itself
 *  throws (RPC down, ownership lost), the escrow keeps the test-modified fee and every later
 *  describe inherits it. Those specs then assert against the wrong fee, which can read as a
 *  silent wrong value rather than a loud failure pointing here. A chain revert would not have
 *  this hole — but a revert wedges graph-node, which is why this exists (ADR-0002). The
 *  mitigation is the failure being loud at the source: the throw propagates out of afterEach
 *  and fails that test, so the run does not continue silently. If this ever bites in practice,
 *  the fix is a run-level assertion that the fee matches its expected default between shards. */
export function usePromptFeeRestore(
	testRunner: {
		beforeEach: (_fn: () => Promise<void>) => void;
		afterEach: (_fn: () => Promise<void>) => void;
	},
	escrowAddress: string,
): void {
	// `bigint | undefined`, not `bigint`: definite-assignment analysis does not cross the
	// async-hook boundary, so this is undefined at runtime until the capture completes.
	// Playwright runs afterEach even when beforeEach THROWS, so an unguarded restore would
	// call setPromptFee(escrow, undefined) and bury the real failure under a second error.
	let originalFee: bigint | undefined;

	testRunner.beforeEach(async () => {
		originalFee = await getPromptFee(escrowAddress);
	});

	testRunner.afterEach(async () => {
		if (originalFee === undefined) return;
		// Clear BEFORE awaiting: the value is spent once we commit to restoring it, so a
		// throwing restore cannot leave a stale fee for a later hook to re-apply.
		const fee = originalFee;
		originalFee = undefined;
		await setPromptFee(escrowAddress, fee);
	});
}

export async function setPromptFeeFrom(
	escrowAddress: string,
	fromAddress: string,
	newFee: bigint,
): Promise<void> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'setPromptFee',
		args: [newFee],
	});
	await sendFrom(fromAddress, escrowAddress, data);
}

/**
 * Upgrade the localnet EVMAIAgentEscrow UUPS proxy to its V2 implementation by shelling out to the
 * tokenized-ai-agent repo's hardhat-upgrades script. The upgrade MUST run inside that Hardhat project
 * (the upgrades plugin + the OZ manifest written by `deploy:base-localnet` live there) — it can't be
 * driven raw from here. The proxy address + storage are unchanged; only the implementation swaps.
 */
export async function upgradeEscrowToV2(escrowAddress: string): Promise<void> {
	try {
		await execFileAsync('bun', ['run', 'upgrade:base-localnet-v2'], {
			cwd: AGENT_REPO_DIR,
			env: { ...process.env, PROXY_ADDRESS: escrowAddress, UPGRADE_TARGET: 'escrow' },
			timeout: 120_000,
		});
	} catch (err: unknown) {
		// execFile's error message is a generic "Command failed"; the real Hardhat output lives on
		// stderr/stdout — surface it so the Playwright reporter shows why the upgrade failed.
		const e = err as { stderr?: string; stdout?: string };
		throw new Error(`upgradeEscrowToV2 failed:\n${e.stderr || e.stdout || ''}`, { cause: err });
	}
}

/** Whether `account` holds the oracle role on the EVMAIAgent. */
export async function isOracle(agentAddress: string, account: string): Promise<boolean> {
	const data = encodeFunctionData({
		abi: AGENT_ABI,
		functionName: 'isOracle',
		args: [account as `0x${string}`],
	});
	const result = await callContract(agentAddress, data);
	return BigInt(result) === 1n;
}

/**
 * Give `oracle` the oracle role (owner-only on EVMAIAgent; sent by the deployer, account 0).
 * Several addresses can hold it at once. Adding a holder again changes nothing.
 */
export async function addOracle(
	agentAddress: string,
	oracle: string,
	fromAddress: string = DEPLOYER_ADDRESS,
): Promise<void> {
	const data = encodeFunctionData({
		abi: AGENT_ABI,
		functionName: 'addOracle',
		args: [oracle as `0x${string}`],
	});
	await sendFrom(fromAddress, agentAddress, data);
}

/**
 * Take the oracle role from `oracle` (owner-only). The running localnet oracle keeps decrypting
 * with its own key, but a submission without the role is refused: it then holds the prompt and
 * waits for the role (T-GOV-ORACLE-03). Removing an address that is not an oracle changes nothing.
 */
export async function removeOracle(
	agentAddress: string,
	oracle: string,
	fromAddress: string = DEPLOYER_ADDRESS,
): Promise<void> {
	const data = encodeFunctionData({
		abi: AGENT_ABI,
		functionName: 'removeOracle',
		args: [oracle as `0x${string}`],
	});
	await sendFrom(fromAddress, agentAddress, data);
}

/**
 * Read a user's on-chain spending limit: { allowance, spentAmount, expiresAt }
 * (wei-scale). `spentAmount` is exactly what the dApp surfaces as "Spent" in the
 * usage dashboard (via useUsagePlan), so it's the cross-check for cost changes.
 */
export async function getSpendingLimit(
	escrowAddress: string,
	userAddress: string,
): Promise<{ allowance: bigint; spentAmount: bigint; expiresAt: bigint }> {
	const data = encodeFunctionData({
		abi: ESCROW_ABI,
		functionName: 'spendingLimits',
		args: [userAddress as `0x${string}`],
	});
	const result = await callContract(escrowAddress, data);
	// No cast: decodeFunctionResult infers the tuple from the parseAbi types, so a
	// future change to the spendingLimits struct surfaces as a type error here
	// rather than being silently truncated.
	const [allowance, spentAmount, expiresAt] = decodeFunctionResult({
		abi: ESCROW_ABI,
		functionName: 'spendingLimits',
		data: result as `0x${string}`,
	});
	return { allowance, spentAmount, expiresAt };
}
