import path from 'path';
import { fileURLToPath } from 'url';

import { defineConfig, devices, type Project } from '@playwright/test';

import { BUDGET, RESILIENCE_BUDGET } from './e2e/helpers/budgets';
import { CHAIN, getChainConfig, LIVE_STACK } from './e2e/helpers/chain';
import { loadChainEnv } from './e2e/helpers/env';
import { E2E_LOCALE } from './e2e/helpers/locale';
import { offStackHostArgs } from './e2e/helpers/off-stack-hosts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load the per-mode env (.env.localnet, or .env.testnet in testnet mode) so Node-side
// specs/helpers see the same contract addresses (VITE_*_CONTRACT_ADDRESS) and Graph URL the
// dApp uses. Without this the stateful specs that gate on those addresses silently skip (see
// #26). Variables the caller already exported (the run-day runner's) are never overridden.
loadChainEnv();

// localhost:3002 on localnet (Playwright starts the dev server below); the hosted build's URL
// on testnet (E2E_BASE_URL from the runner — nothing is started).
const BASE_URL = getChainConfig().baseUrl;

/**
 * Testnet mode runs ONE project, `testnet`, which the sense-ai-e2e runner selects by name
 * (`--project=testnet`). It is the localnet answer-flow projects' spec list minus what a public
 * chain cannot do — EVM time travel, owner-key operations, the mock oracle's dropped prompt,
 * the localnet-only Postgres/Sentry intercepts. Each exclusion has its reason in
 * e2e/CAPABILITIES.md. Serial (one treasury, one nonce stream) with the largest headroom in the
 * suite, because every answer is a REAL model call.
 */
const TESTNET_SPECS = [
	'smoke',
	'ui',
	'auth',
	'chat',
	'history',
	'branching',
	'cancel',
	'metadata',
	'search',
	'versions',
	'multi-device',
	'live-sync',
	'activity',
	'graph',
	'reasoning',
	// T-STREAM-01 and T-STREAM-06 only; the others skip themselves on testnet (they need the mock
	// oracle's sentinels). Needs a hosted build with VITE_REASONING_STREAM_URL set.
	'live-reasoning',
	'remaining-features',
	'plan',
	'transfer-rule',
];

/**
 * The run-day resilience checks: a real spending-limit expiry (R-EXPIRY-01) and the real 1 h
 * refund through the dApp's button with the oracle DOWN (R-REFUND-01). Their own project, run by
 * `test:e2e:testnet:resilience`, so the regular testnet run never waits an hour. Never in CI.
 */
const RESILIENCE_SPECS = ['resilience-expiry', 'resilience-refund'];

/**
 * On the localnet, the browser refuses the font and analytics hosts, so a navigation never waits
 * on a service the run does not start (see e2e/helpers/off-stack-hosts.ts). Empty on testnet.
 */
const OFF_STACK_ARGS = offStackHostArgs(CHAIN);

/**
 * Software compositor, for every project. A page can stop scheduling animation frames while its
 * JavaScript keeps running, so Playwright's actionability check waits its full 15 s on a page
 * that is alive but not painting: once per Base Sepolia run in a fresh context (T-HIST-10
 * 2026-11-09, T-PLAN-01 2026-11-10), and on the localnet under host load (T-HIST-11 2026-11-21).
 * The GPU process is the usual culprit for that headless stall on macOS; the fixture's
 * renderer-health probe is the second line of defence.
 */
const DESKTOP_CHROME = {
	...devices['Desktop Chrome'],
	launchOptions: { args: ['--disable-gpu', ...OFF_STACK_ARGS] },
};

const TESTNET_PROJECTS: Project[] = [
	{
		name: 'testnet',
		testMatch: TESTNET_SPECS.map(spec => `**/${spec}.spec.ts`),
		fullyParallel: false,
		timeout: 300_000,
		use: {
			...DESKTOP_CHROME,
		},
	},
];

const RESILIENCE_PROJECTS: Project[] = [
	{
		name: 'testnet-resilience',
		testMatch: RESILIENCE_SPECS.map(spec => `**/${spec}.spec.ts`),
		fullyParallel: false,
		// The refund check spans the escrow's full 1 h window; each test sets its own timeout from
		// the budget, and the project ceiling is the largest of them.
		timeout: RESILIENCE_BUDGET.refundTestTimeoutMs,
		// One attempt: a retry of the refund check is a second real hour, and the run-day verdict
		// counts a pass on retry as a failure anyway.
		retries: 0,
		use: {
			...DESKTOP_CHROME,
		},
	},
];

const LOCALNET_PROJECTS: Project[] = [
	{
		name: 'smoke',
		testMatch: '**/smoke.spec.ts',
		use: DESKTOP_CHROME,
	},
	{
		name: 'ui',
		testMatch: '**/ui.spec.ts',
		use: DESKTOP_CHROME,
	},
	{
		name: 'auth',
		testMatch: '**/auth.spec.ts',
		use: DESKTOP_CHROME,
	},
	{
		name: 'plan',
		testMatch: '**/plan.spec.ts',
		fullyParallel: false,
		// Each test funds its own fresh account and drives one or two wallet transactions
		// through the modal before asserting — the 30 s default is too tight for the slower
		// ones (T-PLAN-09/10 activate then revoke).
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'faucet',
		testMatch: '**/faucet.spec.ts',
		fullyParallel: false,
		// Snapshot-revert specs now wait for the subgraph to re-sync in afterEach
		// (each mini-reorg unwind takes seconds; see revertToSnapshot) — the 30s
		// default would abort the hook mid-wait.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'chat',
		testMatch: '**/chat.spec.ts',
		fullyParallel: false,
		// Answer-flow specs drive a real fresh connect + the full oracle → IPFS →
		// subgraph → dApp render round-trip (the POMs wait up to 90s). The default
		// 30s per-test timeout would abort mid-round-trip, so give them headroom.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'cost',
		testMatch: '**/contract-cost.spec.ts',
		fullyParallel: false,
		// T-COST-03 sends two prompts and waits for the first answer to render
		// (thinking → hidden, up to 90s) before the second — same headroom need.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'cancel',
		testMatch: '**/cancel.spec.ts',
		fullyParallel: false,
		// Each test holds a prompt pending (8s mock-oracle delay) and T-CANCEL-03 then
		// runs a full answer round-trip — give headroom over the 30s default.
		timeout: 180_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'versions',
		testMatch: '**/versions.spec.ts',
		fullyParallel: false,
		// Each T-REGEN/T-EDIT test does a prompt round-trip THEN a regenerate/edit
		// round-trip (two oracle → IPFS → subgraph → dApp cycles, POMs wait up to 90s
		// each), so it needs more headroom than the single-round-trip chat specs.
		timeout: 240_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'history',
		testMatch: '**/history.spec.ts',
		fullyParallel: false,
		// Data tests do a full chat round-trip (fresh connect + prompt + answer) before
		// touching history; the 30s default would abort mid-round-trip.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'refunds',
		testMatch: '**/refunds.spec.ts',
		fullyParallel: false,
		// T-REFUND-03 does a dropped-prompt round-trip + indexing, then waits for useStuckRequests'
		// 15s refetch to re-evaluate the wall-clock gate, then a refund round-trip + indexing —
		// past the 30s default, so give it the same headroom as the other round-trip specs.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'search',
		testMatch: '**/search.spec.ts',
		fullyParallel: false,
		// Creates conversations via full chat round-trips before searching; 30s default aborts.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'metadata',
		testMatch: '**/metadata.spec.ts',
		fullyParallel: false,
		// Two oracle round-trips (the answer, then the rename/delete metadata update) plus
		// indexing waits and a re-sync — worst-case well past 120s, so match the versions
		// project's headroom.
		timeout: 240_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'reasoning',
		testMatch: '**/reasoning.spec.ts',
		fullyParallel: false,
		// Each test does a full prompt → answer round-trip before asserting the reasoning/sources
		// disclosure, so it needs the same headroom as the other answer-flow specs.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'live-reasoning',
		testMatch: '**/live-reasoning.spec.ts',
		fullyParallel: false,
		// The heaviest test, T-STREAM-04, connects two devices (each a connect + session sign), does
		// one full round trip (up to the 90 s answer budget), then a second prompt whose answer the
		// mock oracle holds ~26 s while device B syncs and streams, then waits for that answer to
		// land: about 200 s at worst, so 240 s, as versions and branching.
		timeout: 240_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'multi-device',
		testMatch: '**/multi-device.spec.ts',
		fullyParallel: false,
		// Each test boots TWO fresh devices (connect + session sign each) around a full prompt →
		// answer round-trip and a cross-device sync, so it needs more headroom than the
		// single-device answer specs.
		timeout: 180_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'live-sync',
		testMatch: '**/live-sync.spec.ts',
		fullyParallel: false,
		// Two devices (connect + session sign each) plus a full prompt → answer round-trip on
		// device B, then a live-convergence window on device A — same headroom as multi-device.
		timeout: 180_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'activity',
		testMatch: '**/activity.spec.ts',
		fullyParallel: false,
		// T-ACTIVITY-02/03 do a full prompt → answer round-trip before asserting the indexed
		// Activity row + its dashboard label, plus a 60s indexing wait — same headroom as the
		// other answer-flow projects.
		timeout: 180_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'features',
		testMatch: '**/remaining-features.spec.ts',
		fullyParallel: false,
		// T-STUCK does a dropped-prompt round-trip + indexing wait before the dashboard assertion;
		// T-PENDING-01 does a full answer round-trip AND a dropped prompt + indexing wait before its
		// dashboard/history assertions (so it needs more than the single-round-trip headroom);
		// T-ONBOARD/T-THEME are quick.
		timeout: 180_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'governance',
		testMatch: '**/governance.spec.ts',
		fullyParallel: false,
		// Owner-only setters + subgraph-index waits + answer round-trips. T-GOV-ORACLE-02 is the
		// heaviest: it holds a prompt's answer (20s sentinel), rotates mid-flight, waits past the
		// delay, then waits up to 60s for the orphaned PENDING state to index — so give extra
		// headroom over the other answer-flow projects.
		timeout: 180_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'transfer-rule',
		testMatch: '**/transfer-rule.spec.ts',
		fullyParallel: false,
		// A prompt round-trip, a dropped prompt plus indexing wait and refund, and a refused
		// payment that unlists the escrow (owner-global; relisted in afterAll) — serial, with the
		// headroom of the other answer-flow projects.
		timeout: 180_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'security',
		testMatch: '**/security.spec.ts',
		// T-SEC-06/08 drive a full prompt round-trip before inspecting storage —
		// same headroom need as the other answer-flow projects.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'graph',
		testMatch: '**/graph.spec.ts',
		fullyParallel: false,
		// Snapshot-revert specs now wait for the subgraph to re-sync in afterEach
		// (each mini-reorg unwind takes seconds; see revertToSnapshot) — the 30s
		// default would abort the hook mid-wait.
		timeout: 120_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'sentry',
		testMatch: '**/sentry.spec.ts',
		use: DESKTOP_CHROME,
	},
	{
		name: 'branching',
		testMatch: '**/branching.spec.ts',
		fullyParallel: false,
		// Branch tests do multiple chat round-trips plus a branch op, then wait up to 60s for
		// graph-node to index the branch before the follow-on assertions; generous headroom.
		timeout: 240_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'brain',
		testMatch: '**/brain.spec.ts',
		fullyParallel: false,
		// Each test does a full prompt -> answer round-trip before the ledger even exists to
		// read, then polls Postgres for the write that follows escrow settlement -- same
		// headroom as the other answer-flow projects.
		timeout: 180_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'brain-real',
		testMatch: '**/brain-substance.spec.ts',
		fullyParallel: false,
		// Opt-in only (E2E_REAL_AI=1) and never part of a default run: these drive REAL model
		// calls. A real completion is slower and far more variable than the mock oracle's
		// canned answer, so the headroom is the largest in the suite.
		timeout: 300_000,
		use: DESKTOP_CHROME,
	},
	{
		name: 'mobile',
		testMatch: '**/ui.spec.ts',
		use: { ...devices['Pixel 5'], launchOptions: { args: ['--disable-gpu', ...OFF_STACK_ARGS] } },
	},
];

export default defineConfig({
	testDir: './e2e/specs',

	/**
	 * Global setup runs before any tests. When E2E_LOCAL_SERVICES=1 is set,
	 * it verifies that Hardhat, Graph node, and the subgraph endpoint are reachable.
	 * If any are down, it fails fast with a clear error instead of confusing timeouts.
	 */
	globalSetup: path.resolve(__dirname, './e2e/global-setup.ts'),

	/**
	 * Run tests in parallel within a file. Each test gets its own browser context
	 * so there is no shared state between tests.
	 */
	fullyParallel: true,

	/** Fail the build on CI if you accidentally left test.only in */
	forbidOnly: !!process.env.CI,

	/**
	 * One local retry, two on CI. Local was 0, which had a non-obvious cost: `trace` was
	 * 'on-first-retry', so with no retry a LOCAL failure produced NO trace — only a
	 * screenshot and video. That is why the first sighting of the graph-node wedge
	 * (CU-86d3uqgh7) could not be diagnosed from its artifacts and needed a live repro.
	 * (Local `trace` is now 'retain-on-failure' — see the note on it below — so a local
	 * failure is captured whether or not it is retried. The retry is still what makes
	 * non-determinism VISIBLE, which is the point below.)
	 *
	 * A retry also makes non-determinism legible: Playwright reports a test that passes on
	 * the second attempt as FLAKY rather than passed, so it is surfaced rather than hidden.
	 * Treat "green" as 0 failed AND 0 flaky — a flaky count above zero is a finding, not a
	 * pass.
	 */
	retries: process.env.CI ? 2 : 1,

	/**
	 * The localnet stateful run shares global chain state across specs — one Hardhat
	 * node, a shared Account #1 (cached-auth fixtures), owner-only setPromptFee, and
	 * global evm_snapshot/evm_revert. None of that is safe across parallel workers:
	 * nonce races on the deployer (account 0), cross-project balance/plan races on the
	 * shared Account #1 (e.g. the faucet/plan specs need it at 0 ABLE while others fund
	 * it), and snapshots are global so a concurrent revert corrupts another project.
	 * So the E2E_LOCAL_SERVICES run is SERIAL (workers=1); mocked (non-localnet) runs
	 * parallelise normally. Full per-worker parallelism would need a chain-per-worker +
	 * all-fresh-accounts + no global snapshots — tracked as a CU-86d3a04rr follow-up.
	 */
	workers: LIVE_STACK ? 1 : process.env.CI ? 2 : undefined,

	reporter: [['html', { outputFolder: 'playwright-report', open: 'never' }], ['list']],

	use: {
		baseURL: BASE_URL,
		/**
		 * One locale for every project, localnet and testnet alike (no project sets its own, so
		 * this applies to all of them): the specs read amounts the app formats with the browser's
		 * locale, and a host locale with a decimal comma would change what they read.
		 */
		locale: E2E_LOCALE,
		/** Default assertion timeout — tight enough to catch regressions */
		actionTimeout: 15_000,
		/** `page.goto` waits for `load`; on a hosted build that is the CDN's time, so it is budgeted. */
		navigationTimeout: BUDGET.pageLoadMs,
		/**
		 * 'on-first-retry' records the trace DURING the retry — so for a flaky test you keep a
		 * trace of the attempt that PASSED, and nothing from the one that failed. That is the
		 * wrong way round for the only failure mode this suite actually has left: both of the
		 * 2026-07-27 runs finished 0 failed / 1 flaky, and neither flake could be attributed,
		 * because the failing attempt left only an error-context.md with no page snapshot.
		 *
		 * 'retain-on-failure' records every attempt and discards the passing ones, so the FAILING
		 * attempt is what survives. The extra cost is small here because `video` below already
		 * pays the record-everything price on the same policy — this only makes trace consistent
		 * with it. CI keeps 'on-first-retry' (CI runs no Playwright today, so this is about not
		 * silently imposing tracing overhead if it ever does).
		 */
		trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
		screenshot: 'only-on-failure',
		video: 'retain-on-failure',
		viewport: { width: 1280, height: 800 },
	},

	/**
	 * Automatically start the dApp dev server if it isn't already running.
	 * In CI the server is always started fresh; locally an existing server is reused.
	 * The Hardhat node, oracle, and Graph node must be started manually — see
	 * docs/LOCALNET_SETUP.md.
	 */
	webServer:
		CHAIN === 'testnet'
			? undefined
			: {
					command: 'bun run dev',
					url: BASE_URL,
					reuseExistingServer: !process.env.CI,
					timeout: 60_000,
			  },

	projects: CHAIN === 'testnet' ? [...TESTNET_PROJECTS, ...RESILIENCE_PROJECTS] : LOCALNET_PROJECTS,
});
