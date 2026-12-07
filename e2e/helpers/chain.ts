/**
 * Chain adapter — the one place the e2e suite decides WHICH chain it is on and what that chain
 * allows.
 *
 * Localnet (default) is the Hardhat stack brought up by sense-ai-e2e: accounts are unlocked or
 * impersonated on the node, so `eth_sendTransaction` works and the dev-node namespaces
 * (`hardhat_*`, `evm_*`) are available. Testnet is Base Sepolia reached through a provider:
 * nothing is unlocked, every transaction is signed in Node, and a dev-node method is a bug.
 *
 * This module holds the PURE decisions (tested in chain.test.ts) plus the two network primitives
 * the rest of the helpers build on: `rpc()` and `sendFrom()`. Chain-specific signing lives in
 * `../testnet/keyring.ts`; funding and sweeping in `../testnet/treasury.ts`.
 */
import { isAddress } from 'viem';

export type ChainName = 'localnet' | 'testnet';

const CHAIN_NAMES: readonly ChainName[] = ['localnet', 'testnet'];
const LOCALNET_CHAIN_ID = 31337;
const LOCALNET_RPC_URL = 'http://127.0.0.1:8545';
const LOCALNET_BASE_URL = 'http://localhost:3002';
const DEFAULT_PREFUNDED_COUNT = 4;
/** Per-request deadline. A provider endpoint that neither answers nor refuses must fail here,
 *  not hold `waitForReceipt` (and the fund/sweep stages on it) for the OS TCP timeout. */
const RPC_TIMEOUT_MS = 15_000;
/** The hosted testnet build (sense-ai-e2e TESTNET_DAPP_URL default). The runner exports
 *  E2E_BASE_URL for the Playwright stage; the fund/key/sweep scripts never open a browser. */
const TESTNET_DEFAULT_BASE_URL = 'https://sense-ai-app-garrick.web.app';

/** Environment subset the adapter reads. `NodeJS.ProcessEnv`-shaped so `process.env` passes. */
export type Env = Readonly<Record<string, string | undefined>>;

/**
 * `E2E_CHAIN` names the chain outright; the run-day runner sets `E2E_TESTNET=1` instead. An
 * explicit name wins so a developer can force localnet inside a testnet shell.
 */
export function resolveChain(env: Env): ChainName {
	const explicit = env.E2E_CHAIN;
	if (explicit !== undefined && explicit !== '') {
		if ((CHAIN_NAMES as readonly string[]).includes(explicit)) return explicit as ChainName;
		throw new Error(
			`E2E_CHAIN="${explicit}" is not a chain this suite knows — use one of ${CHAIN_NAMES.join(
				', ',
			)}.`,
		);
	}
	return env.E2E_TESTNET === '1' ? 'testnet' : 'localnet';
}

/**
 * Whether a real stack is behind the dApp. On localnet that is opt-in (`E2E_LOCAL_SERVICES=1`,
 * the Hardhat + graph-node + oracle stack); on testnet it is always true because the stack is
 * real infrastructure. Specs gate on this rather than on the localnet flag directly.
 */
export function isLiveStack(env: Env): boolean {
	return resolveChain(env) === 'testnet' || env.E2E_LOCAL_SERVICES === '1';
}

/** Dev-node namespaces that do not exist on a public chain. */
const DEV_NODE_METHOD = /^(hardhat_|evm_|anvil_|debug_|miner_)/;
/** Needs an unlocked account on the node; nothing is unlocked on a public chain. */
const UNLOCKED_ACCOUNT_METHODS = new Set(['eth_sendTransaction', 'eth_sign']);

/**
 * Throws on testnet for any method that only a dev node can answer. Called on every request the
 * suite makes, Node-side and from the mock wallet's binding, so "no Hardhat RPC method in any
 * request" is enforced at runtime rather than hoped for.
 */
export function assertRpcMethodAllowed(chain: ChainName, method: string): void {
	if (chain === 'localnet') return;
	if (DEV_NODE_METHOD.test(method) || UNLOCKED_ACCOUNT_METHODS.has(method)) {
		throw new Error(
			`${method} is a dev-node method and cannot be used on testnet — the suite must sign in ` +
				'Node and send raw transactions. Route the call through the chain adapter.',
		);
	}
}

interface BaseChainConfig {
	chainId: number;
	rpcUrl: string;
	tokenAddress: string;
	escrowAddress: string;
	agentAddress: string;
	/** Where Playwright points the browser. */
	baseUrl: string;
}

export interface LocalnetConfig extends BaseChainConfig {
	chain: 'localnet';
}

export interface TestnetConfig extends BaseChainConfig {
	chain: 'testnet';
	treasuryAddress: string;
	treasuryPrivateKey: `0x${string}`;
	/** 32 bytes of hex (no 0x) — the per-run seed every ephemeral account derives from. */
	seed: string;
	/** JSON `[{index, address}]` the runner reads back to verify the sweep. */
	accountsFile: string;
	/** Accounts the runner's `fund` stage pre-funds (indices 0..n-1). */
	prefundedCount: number;
}

export type ChainConfig = LocalnetConfig | TestnetConfig;

const HEX_32_BYTES = /^(0x)?[0-9a-fA-F]{64}$/;
const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/;

/**
 * The testnet contract, as the runner (sense-ai-e2e `run-e2e-testnet.sh`) exports it. Every
 * problem is collected and reported ONCE, by variable NAME only — never by value, because three
 * of these are secrets and the message ends up in a log.
 */
function readTestnetConfig(env: Env): TestnetConfig {
	const problems: string[] = [];
	const need = (name: string): string => {
		const value = env[name];
		if (value === undefined || value === '') problems.push(`${name} is not set`);
		return value ?? '';
	};
	const chainIdRaw = need('E2E_TESTNET_CHAIN_ID');
	const rpcUrl = need('E2E_TESTNET_RPC_URL');
	const tokenAddress = need('E2E_TESTNET_TOKEN_ADDRESS');
	const treasuryAddress = need('E2E_TESTNET_TREASURY_ADDRESS');
	const treasuryPrivateKey = need('E2E_TESTNET_TREASURY_PRIVATE_KEY');
	const seed = need('E2E_TESTNET_SEED');
	const accountsFile = need('E2E_TESTNET_ACCOUNTS_FILE');
	const baseUrl = env.E2E_BASE_URL || TESTNET_DEFAULT_BASE_URL;
	const escrowAddress = need('VITE_ESCROW_CONTRACT_ADDRESS');
	const agentAddress = need('VITE_AGENT_CONTRACT_ADDRESS');
	const countRaw = env.E2E_TESTNET_ACCOUNT_COUNT ?? String(DEFAULT_PREFUNDED_COUNT);

	const chainId = Number(chainIdRaw);
	if (chainIdRaw !== '' && (!Number.isInteger(chainId) || chainId <= 0)) {
		problems.push('E2E_TESTNET_CHAIN_ID is not a positive integer');
	}
	const prefundedCount = Number(countRaw);
	if (!Number.isInteger(prefundedCount) || prefundedCount <= 0) {
		problems.push('E2E_TESTNET_ACCOUNT_COUNT is not a positive integer');
	}
	if (treasuryPrivateKey !== '' && !PRIVATE_KEY.test(treasuryPrivateKey)) {
		problems.push('E2E_TESTNET_TREASURY_PRIVATE_KEY is not a 0x-prefixed 32-byte hex key');
	}
	if (seed !== '' && !HEX_32_BYTES.test(seed)) {
		problems.push('E2E_TESTNET_SEED is not 32 bytes of hex');
	}
	for (const [name, value] of [
		['E2E_TESTNET_TOKEN_ADDRESS', tokenAddress],
		['E2E_TESTNET_TREASURY_ADDRESS', treasuryAddress],
		['VITE_ESCROW_CONTRACT_ADDRESS', escrowAddress],
		['VITE_AGENT_CONTRACT_ADDRESS', agentAddress],
	] as const) {
		if (value !== '' && !isAddress(value)) problems.push(`${name} is not a valid address`);
	}
	if (rpcUrl !== '' && !/^https?:\/\//.test(rpcUrl)) {
		problems.push('E2E_TESTNET_RPC_URL is not an http(s) URL');
	}

	if (problems.length > 0) {
		throw new Error(
			`Testnet mode is missing or malformed configuration:\n  - ${problems.join('\n  - ')}\n` +
				'These come from sense-ai-e2e run-e2e-testnet.sh (after sync-config.sh) plus the dApp .env.testnet.',
		);
	}

	return {
		chain: 'testnet',
		chainId,
		rpcUrl,
		tokenAddress,
		escrowAddress,
		agentAddress,
		baseUrl,
		treasuryAddress,
		treasuryPrivateKey: treasuryPrivateKey as `0x${string}`,
		seed: seed.replace(/^0x/, ''),
		accountsFile,
		prefundedCount,
	};
}

function readLocalnetConfig(env: Env): LocalnetConfig {
	return {
		chain: 'localnet',
		chainId: LOCALNET_CHAIN_ID,
		rpcUrl: env.VITE_CHAIN_RPC_URL || LOCALNET_RPC_URL,
		tokenAddress: env.VITE_TOKEN_CONTRACT_ADDRESS ?? '',
		escrowAddress: env.VITE_ESCROW_CONTRACT_ADDRESS ?? '',
		agentAddress: env.VITE_AGENT_CONTRACT_ADDRESS ?? '',
		baseUrl: env.E2E_BASE_URL || LOCALNET_BASE_URL,
	};
}

/** Validates once and fails fast; on localnet it is lenient because the mocked (no-stack) run
 *  has no addresses at all and must still load. */
export function readChainConfig(env: Env): ChainConfig {
	return resolveChain(env) === 'testnet' ? readTestnetConfig(env) : readLocalnetConfig(env);
}

/** EIP-155 id as an injected wallet reports it (`eth_chainId`). */
export function chainIdHex(chainId: number): string {
	return `0x${chainId.toString(16)}`;
}

/** Provider URLs embed the API key in the path; keep the host, drop the rest. Never throws. */
export function redactUrl(url: string): string {
	try {
		return `${new URL(url).origin}/…`;
	} catch {
		return '<unparseable url>';
	}
}

/**
 * Replace every occurrence of the private RPC URL in an error with redactUrl(url): every own
 * string (or string-array) property — message, shortMessage, details, stack, metaMessages, and
 * viem's raw `url` — then the same down `cause` and across AggregateError's `errors`. viem's
 * RpcRequestError prints "URL: <rpc url>" into message and details, keeps the URL as a property,
 * and nests itself as the cause of the action error; left alone, Playwright writes the provider
 * key into the stage log (the 2026-11-02 run day's hygiene scan found it 247 times). Mutates and
 * returns the same error so stack traces and `instanceof` checks are untouched; non-Error values
 * pass through.
 */
export function redactError<T>(err: T, url: string): T {
	if (!url || !(err instanceof Error)) return err;
	const safe = redactUrl(url);
	const scrub = (v: unknown): unknown => {
		if (typeof v === 'string') return v.split(url).join(safe);
		if (Array.isArray(v)) return v.map(scrub);
		return v;
	};
	const seen = new Set<unknown>();
	const walk = (cur: unknown) => {
		if (!(cur instanceof Error) || seen.has(cur)) return;
		seen.add(cur);
		// Indexed view: viem adds shortMessage/details/metaMessages/url beyond the Error type.
		const e = cur as unknown as Record<string, unknown>;
		for (const field of Object.getOwnPropertyNames(e)) {
			const v = e[field];
			const next = scrub(v);
			if (next !== v) {
				try {
					e[field] = next;
				} catch {
					/* read-only field — leave it */
				}
			}
		}
		walk(e.cause);
		if (Array.isArray(e.errors)) e.errors.forEach(walk);
	};
	walk(err);
	return err;
}

// ── Process-wide selection ────────────────────────────────────────────────────────────────────

/** The chain this process is testing. Fixed at import; set by the runner or the developer. */
export const CHAIN: ChainName = resolveChain(process.env);
/** Whether specs that need a real stack should run. Replaces the raw localnet flag reads. */
export const LIVE_STACK: boolean = isLiveStack(process.env);
/** Skip message for specs that need a live stack, worded for whichever stack is absent. */
export const LIVE_STACK_SKIP_REASON =
	CHAIN === 'testnet'
		? 'Skipped: testnet mode expects the Base Sepolia stack (runner env missing?)'
		: 'Skipped: requires the local Hardhat + oracle + Graph stack (set E2E_LOCAL_SERVICES=1)';

let cachedConfig: ChainConfig | undefined;
/** Memoised so a malformed testnet env fails on first use with ONE message, not on import. */
export function getChainConfig(): ChainConfig {
	if (cachedConfig === undefined) cachedConfig = readChainConfig(process.env);
	return cachedConfig;
}

// ── Network primitives ────────────────────────────────────────────────────────────────────────

interface JsonRpcResponse {
	result?: unknown;
	error?: { message?: string; code?: number; data?: unknown };
}

/**
 * The node answered with a JSON-RPC error. `data` is what the node put beside the message: for
 * a reverted `eth_call` it holds the revert data (a public node gives only that, a local node
 * also names the error in the message), so a caller can decode which error the contract raised.
 */
export interface RpcResponseError extends Error {
	name: 'RpcResponseError';
	code: number | undefined;
	data: unknown;
}

function rpcResponseError(message: string, code: number | undefined, data: unknown): Error {
	return Object.assign(new Error(message), { name: 'RpcResponseError', code, data });
}

export function isRpcResponseError(err: unknown): err is RpcResponseError {
	return err instanceof Error && err.name === 'RpcResponseError';
}

let reqId = 1;

/**
 * One JSON-RPC call to the current chain. Every Node-side helper and the testnet mock wallet's
 * binding go through here, so the method allow-list is enforced for all of them.
 */
/** Reads that can be repeated without side effects; everything else is sent exactly once. */
const IDEMPOTENT_RPC = new Set([
	'eth_chainId',
	'eth_blockNumber',
	'eth_getBalance',
	'eth_call',
	'eth_getTransactionCount',
	'eth_getTransactionReceipt',
	'eth_getTransactionByHash',
	'eth_getBlockByNumber',
	'eth_getLogs',
	'eth_gasPrice',
	'eth_estimateGas',
	'eth_maxPriorityFeePerGas',
	'eth_feeHistory',
]);
/** Waits between attempts at an idempotent read on the local chain: a node that is down stays down. */
export const SHORT_RETRY_DELAYS_MS: readonly number[] = [500, 1_000];
/**
 * The same on testnet, where the connection between this machine and the provider drops and
 * comes back: 0.5, 1, 2, 4 and 8 s, then seven waits of 15 s, 120.5 s in all. Three runs on
 * 2026-12-07 lost a check to an outage; two lasted seconds and the third between 1.5 and 3
 * minutes. Each attempt also has its own deadline (`RPC_TIMEOUT_MS`), so an endpoint that is
 * gone for good fails a read after a few minutes, not at once.
 */
const TESTNET_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, ...Array<number>(7).fill(15_000)];

/** The waits between attempts at an idempotent read; one more attempt than waits is made. */
export function rpcRetryDelaysMs(chain: ChainName): readonly number[] {
	return chain === 'testnet' ? TESTNET_RETRY_DELAYS_MS : SHORT_RETRY_DELAYS_MS;
}

export interface RpcOptions {
	/** Injectable for tests. */
	sleep?: (_ms: number) => Promise<void>;
	/**
	 * The waits between attempts at an idempotent read, in place of the chain's own
	 * (`rpcRetryDelaysMs`). The page's wallet reads pass short ones: the dApp has its own
	 * handling of a read that fails, and a read held for minutes would hold its screen.
	 */
	retryDelaysMs?: readonly number[];
}

class RpcHttpError extends Error {
	constructor(readonly status: number, method: string) {
		super(`RPC HTTP ${status} (${CHAIN}, ${method})`);
		this.name = 'RpcHttpError';
	}
}

/**
 * How Bun's fetch names a connection it could not open or keep (`error.code`). The fund, key and
 * sweep scripts run under Bun, which rejects with a plain Error carrying one of these, not with
 * Node's TypeError('fetch failed'). Read from Bun 1.3.14 on 2026-12-07: a host that does not
 * resolve and a refused port both give ConnectionRefused; FailedToOpenSocket is the code of
 * "Was there a typo in the url or port?", seen in the sweep of run 20261207T125744Z. The last two
 * were not seen in those runs: they are the codes Bun gives a connection that was open and then
 * dropped, listed so a read cut off mid-answer is tried again too. A plain Error carrying one is
 * not matched by the message rule below, which holds for a TypeError only.
 */
const BUN_CONNECTION_CODES = new Set([
	'ConnectionRefused',
	'FailedToOpenSocket',
	'ConnectionClosed',
	'ECONNRESET',
]);

/** Network failures and provider-side refusals that a repeat can cure. */
export function isTransientRpcError(err: unknown): boolean {
	if (err instanceof RpcHttpError) return err.status === 429 || err.status >= 500;
	if (!(err instanceof Error)) return false;
	const { code } = err as Error & { code?: unknown };
	if (typeof code === 'string' && BUN_CONNECTION_CODES.has(code)) return true;
	// AbortSignal.timeout → TimeoutError. A dropped socket surfaces as a TypeError whose message
	// names the network ('fetch failed', 'Failed to fetch', ECONNRESET…); a programming TypeError
	// ('Cannot read properties of undefined') must NOT be retried, or the developer reads the same
	// mistake three times.
	if (err.name === 'TimeoutError') return true;
	return (
		err.name === 'TypeError' &&
		/fetch failed|failed to fetch|network|ECONN|socket/i.test(err.message)
	);
}

async function rpcOnce(method: string, params: unknown[]): Promise<unknown> {
	const { rpcUrl } = getChainConfig();
	let res: Response;
	try {
		res = await fetch(rpcUrl, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: reqId++, method, params }),
			signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
		});
	} catch (err) {
		// A network-level failure names the URL in its cause chain; it carries the provider key.
		throw redactError(err, rpcUrl);
	}
	// A provider refusal (429, 5xx) is usually text, not JSON-RPC; name the status, never the URL.
	if (!res.ok) throw new RpcHttpError(res.status, method);
	const json = (await res.json()) as JsonRpcResponse;
	if (json.error) {
		// The URL is NOT included: on testnet it carries the provider key.
		throw rpcResponseError(
			`RPC error (${CHAIN}, ${method}): ${json.error.message ?? 'unknown'}`,
			json.error.code,
			json.error.data,
		);
	}
	return json.result;
}

/**
 * The fund stage of run 20261109T233258Z died on its very first read: one 15 s timeout, nothing
 * funded, every later stage skipped. A read that times out or meets a 5xx/429 is retried after
 * the waits `rpcRetryDelaysMs` gives for the chain; a transaction broadcast never is — a resend
 * could double-spend.
 */
export async function rpc(
	method: string,
	params: unknown[] = [],
	{
		sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms)),
		retryDelaysMs = rpcRetryDelaysMs(CHAIN),
	}: RpcOptions = {},
): Promise<unknown> {
	assertRpcMethodAllowed(CHAIN, method);
	const delays = IDEMPOTENT_RPC.has(method) ? retryDelaysMs : [];
	for (let attempt = 0; ; attempt++) {
		try {
			return await rpcOnce(method, params);
		} catch (err) {
			if (attempt >= delays.length || !isTransientRpcError(err)) throw err;
			await sleep(delays[attempt]);
		}
	}
}

export async function waitForReceipt(txHash: string, timeoutMs = 60_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const receipt = (await rpc('eth_getTransactionReceipt', [txHash])) as {
			status?: string;
		} | null;
		if (receipt) {
			if (receipt.status === '0x0') throw new Error(`Transaction ${txHash} reverted`);
			return;
		}
		await new Promise(resolve => {
			setTimeout(resolve, CHAIN === 'testnet' ? 1_000 : 250);
		});
	}
	throw new Error(`Transaction ${txHash} not mined within ${timeoutMs}ms`);
}

export interface SendFromRequest {
	from: string;
	to: string;
	data?: `0x${string}`;
	value?: bigint;
	/**
	 * Testnet only: sign with this nonce instead of the signer's own count. The sweep reads the
	 * node's pending count for each transfer, since the signer's count moves on after a broadcast
	 * that never reached the node.
	 */
	nonce?: number;
	/** Testnet only: explicit limits so a sweep's fee arithmetic is an upper bound. */
	gas?: bigint;
	maxFeePerGas?: bigint;
	maxPriorityFeePerGas?: bigint;
}

/**
 * Move chain time forward by `seconds`. Localnet: `evm_increaseTime` + a mined block. Testnet:
 * wall-clock wait — a public chain's `block.timestamp` advances on its own (Base Sepolia: a block
 * about every 200 ms, measured 2026-11-22 as 9,000 blocks in 1,800 s of block time), so for the
 * short protocol windows (the 3 s cancellation timeout) waiting IS advancing. Long
 * windows (the 1 h refund timeout) are not reachable this way; those specs stay localnet-only.
 */
export async function advanceTime(seconds: number): Promise<void> {
	if (CHAIN === 'localnet') {
		await rpc('evm_increaseTime', [seconds]);
		await rpc('evm_mine', []);
		return;
	}
	await new Promise(resolve => {
		setTimeout(resolve, seconds * 1_000);
	});
}

/** True when the configured RPC answers and reports the configured chain id. */
export async function isChainReachable(): Promise<boolean> {
	try {
		const id = (await rpc('eth_chainId')) as string;
		return parseInt(id, 16) === getChainConfig().chainId;
	} catch {
		return false;
	}
}

/**
 * Send a transaction AS `from` and wait for it to mine. Localnet: the node has the account
 * unlocked or impersonated, so `eth_sendTransaction`. Testnet: the keyring must hold the key
 * (treasury or a seed-derived ephemeral account); it signs in Node and sends raw.
 */
export async function sendFrom(req: SendFromRequest): Promise<string> {
	if (CHAIN === 'localnet') {
		const tx: Record<string, string> = { from: req.from, to: req.to };
		if (req.data) tx.data = req.data;
		if (req.value !== undefined) tx.value = `0x${req.value.toString(16)}`;
		const hash = (await rpc('eth_sendTransaction', [tx])) as string;
		await waitForReceipt(hash);
		return hash;
	}
	// Lazy import keeps the localnet path free of the testnet signing stack.
	const { sendSigned } = await import('../testnet/keyring');
	try {
		const hash = await sendSigned(req);
		await waitForReceipt(hash);
		return hash;
	} catch (err) {
		// viem's errors print "URL: <rpc url>" into message/details/cause — scrub before it can
		// reach a Playwright report.
		throw redactError(err, getChainConfig().rpcUrl);
	}
}
