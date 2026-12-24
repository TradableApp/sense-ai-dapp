// @vitest-environment node
//
// The build's own checks, run through the real Vite configuration. The text guards beside
// this one read `vite.config.ts` for the calls; this runs it, so a call that is still written
// but no longer reached (moved under a condition, given other arguments) fails here.
import type { ConfigEnv, UserConfigFnObject } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import viteConfig from '../../vite.config';

// The build asks git for the checkout's commit, and hands the release to the upload plugin.
// Both are replaced here, so these tests neither depend on the machine's git nor upload.
const mocks = vi.hoisted(() => ({ execFileSync: vi.fn(), sentryVitePlugin: vi.fn() }));
vi.mock('child_process', async importOriginal => ({
	...(await importOriginal<typeof import('child_process')>()),
	execFileSync: mocks.execFileSync,
}));
vi.mock('@sentry/vite-plugin', () => ({ sentryVitePlugin: mocks.sentryVitePlugin }));

const CHECKOUT_COMMIT = 'fedcba9876543210fedcba9876543210fedcba98';

beforeEach(() => {
	mocks.execFileSync.mockReset();
	mocks.execFileSync.mockReturnValue(`${CHECKOUT_COMMIT}\n`);
	mocks.sentryVitePlugin.mockReset();
});

afterEach(() => {
	vi.restoreAllMocks();
});

// A mode with no settings file of its own. The files Vite reads in every mode are still read,
// but a value in the process environment wins over a file, an empty one included, so the
// settings stubbed below are the ones the configuration sees on any machine.
const MODE = 'build-check-fixture';
const AGENT = '0x00000000000000000000000000000000000000A1';
// Made up: no real key or subgraph id.
const GRAPH_URL = 'https://gateway.thegraph.com/api/hidden-key/subgraphs/id/hidden-id';
const STUDIO_URL = 'https://api.studio.thegraph.com/query/1/hidden-id/version/latest';

// No cast: a configuration that became an object, or asynchronous, stops type-checking here
// instead of turning every `not.toThrow` below into a test of nothing.
const configure: UserConfigFnObject = viteConfig;
const build = (overrides: Partial<ConfigEnv> = {}) =>
	configure({ mode: MODE, command: 'build', isPreview: false, ...overrides });

describe('build configuration checks', () => {
	beforeEach(() => {
		vi.stubEnv('VITE_CHAIN_ID', '84532');
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', AGENT);
		vi.stubEnv('VITE_FEE_TOKEN', 'SENSE');
		vi.stubEnv('VITE_REASONING_STREAM_URL', '');
		vi.stubEnv('VITE_REASONING_STREAM_MODE', '');
		vi.stubEnv('VITE_THE_GRAPH_API_URL', GRAPH_URL);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('lets a build through when every setting it checks is in order', () => {
		expect(() => build()).not.toThrow();
	});

	it('stops a build with no agent address', () => {
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', '');

		expect(() => build()).toThrow(/agent contract address/);
	});

	it('stops a build with no chain id', () => {
		vi.stubEnv('VITE_CHAIN_ID', '');

		expect(() => build()).toThrow(/chain id/);
	});

	it('stops a build that does not name its fee token', () => {
		vi.stubEnv('VITE_FEE_TOKEN', '');

		expect(() => build()).toThrow(/VITE_FEE_TOKEN/);
	});

	it('stops a dev server the same way', () => {
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', '');

		expect(() => build({ command: 'serve' })).toThrow(/agent contract address/);
	});

	it('stops a localnet build whose agent address is set but is not an address', () => {
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', '0x1234');

		expect(() => build({ mode: 'localnet' })).toThrow(/agent contract address/);
	});

	it('lets a localnet run through with no agent address when the fee token is set', () => {
		vi.stubEnv('VITE_CHAIN_ID', '31337');
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', '');

		expect(() => build({ mode: 'localnet' })).not.toThrow();
		expect(() => build({ mode: 'localnet', command: 'serve' })).not.toThrow();
	});

	// The e2e harness's sync always writes the fee token on localnet.
	it('stops a localnet build or dev server with no fee token, with the reason', () => {
		vi.stubEnv('VITE_CHAIN_ID', '31337');
		vi.stubEnv('VITE_FEE_TOKEN', '');

		expect(() => build({ mode: 'localnet' })).toThrow(/VITE_FEE_TOKEN/);
		expect(() => build({ mode: 'localnet', command: 'serve' })).toThrow(/VITE_FEE_TOKEN/);
	});

	it('lets a unit-test run through with no agent address and no fee token', () => {
		vi.stubEnv('VITE_CHAIN_ID', '31337');
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', '');
		vi.stubEnv('VITE_FEE_TOKEN', '');

		expect(() => build({ mode: 'test' })).not.toThrow();
		expect(() => build({ mode: 'test', command: 'serve' })).not.toThrow();
	});

	// Unset means the live reasoning stream is off and the chat works as it always has.
	it('lets a build through with no reasoning stream URL', () => {
		expect(() => build()).not.toThrow();
	});

	it('lets a build through with an https reasoning stream URL', () => {
		vi.stubEnv('VITE_REASONING_STREAM_URL', 'https://stream.example/live');
		vi.stubEnv('VITE_REASONING_STREAM_MODE', 'poll');

		expect(() => build()).not.toThrow();
	});

	it('stops a build whose reasoning stream URL is malformed, without printing it', () => {
		const value = 'https://stream.example/?key=hidden-value';
		vi.stubEnv('VITE_REASONING_STREAM_URL', value);

		expect(() => build()).toThrow(/VITE_REASONING_STREAM_URL/);
		expect(() => build()).not.toThrow(/hidden-value/);
	});

	it('stops a build whose reasoning stream mode is neither sse nor poll', () => {
		vi.stubEnv('VITE_REASONING_STREAM_URL', 'https://stream.example');
		vi.stubEnv('VITE_REASONING_STREAM_MODE', 'socket');

		expect(() => build({ command: 'serve' })).toThrow(/VITE_REASONING_STREAM_MODE/);
	});

	it('takes a loopback http reasoning stream URL on localnet only', () => {
		vi.stubEnv('VITE_CHAIN_ID', '31337');
		vi.stubEnv('VITE_REASONING_STREAM_URL', 'http://127.0.0.1:8787');

		expect(() => build({ mode: 'localnet' })).not.toThrow();
		expect(() => build()).toThrow(/VITE_REASONING_STREAM_URL/);
	});

	it.each(['testnet', 'mainnet'])(
		'stops a %s build or dev server with no subgraph address, with the reason',
		mode => {
			vi.stubEnv('VITE_THE_GRAPH_API_URL', '');

			expect(() => build({ mode })).toThrow(/VITE_THE_GRAPH_API_URL/);
			expect(() => build({ mode, command: 'serve' })).toThrow(/VITE_THE_GRAPH_API_URL/);
		},
	);

	it('stops a build whose subgraph address is malformed, without printing it', () => {
		vi.stubEnv('VITE_THE_GRAPH_API_URL', `${GRAPH_URL}#a`);

		expect(() => build({ mode: 'testnet' })).toThrow(/VITE_THE_GRAPH_API_URL/);
		expect(() => build({ mode: 'testnet' })).not.toThrow(/hidden/);
	});

	it('stops a mainnet build that reads a Subgraph Studio address, and no testnet one', () => {
		vi.stubEnv('VITE_THE_GRAPH_API_URL', STUDIO_URL);

		expect(() => build({ mode: 'mainnet' })).toThrow(/Subgraph Studio/);
		expect(() => build({ mode: 'testnet' })).not.toThrow();
	});

	it('lets a localnet run through with no subgraph address or the local graph-node', () => {
		vi.stubEnv('VITE_CHAIN_ID', '31337');
		vi.stubEnv('VITE_THE_GRAPH_API_URL', '');
		expect(() => build({ mode: 'localnet' })).not.toThrow();

		vi.stubEnv('VITE_THE_GRAPH_API_URL', 'http://localhost:8000/subgraphs/name/sense-ai');
		expect(() => build({ mode: 'localnet', command: 'serve' })).not.toThrow();
	});

	it('checks when Vite does not say whether this is a preview', () => {
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', '');

		expect(() => configure({ mode: MODE, command: 'build' })).toThrow(/agent contract address/);
	});

	it('does not check a preview, which only serves a bundle that already passed', () => {
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', '');
		vi.stubEnv('VITE_FEE_TOKEN', '');
		vi.stubEnv('VITE_THE_GRAPH_API_URL', '');

		expect(() => build({ isPreview: true })).not.toThrow();
	});
});

// The release the page reports to Sentry under comes from the build, so a build made with no
// Sentry upload settings still names one and its page loads send their sessions.
describe('the release a build names', () => {
	const COMMIT = '0123456789abcdef0123456789abcdef01234567';

	beforeEach(() => {
		vi.stubEnv('VITE_CHAIN_ID', '84532');
		vi.stubEnv('VITE_AGENT_CONTRACT_ADDRESS', AGENT);
		vi.stubEnv('VITE_FEE_TOKEN', 'SENSE');
		vi.stubEnv('VITE_REASONING_STREAM_URL', '');
		vi.stubEnv('VITE_REASONING_STREAM_MODE', '');
		vi.stubEnv('VITE_THE_GRAPH_API_URL', GRAPH_URL);
		vi.stubEnv('SENTRY_AUTH_TOKEN', '');
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	const definedRelease = (overrides: Partial<ConfigEnv> = {}) =>
		build(overrides).define?.__SENTRY_RELEASE__;
	const gitFails = () =>
		mocks.execFileSync.mockImplementation(() => {
			throw new Error('not a git repository');
		});

	it('is named after the commit CI builds, with no upload settings', () => {
		vi.stubEnv('GITHUB_SHA', COMMIT);

		expect(definedRelease()).toBe(JSON.stringify(`sense-ai-dapp@${COMMIT}`));
	});

	it("is named after the checkout's own commit when CI names none", () => {
		vi.stubEnv('GITHUB_SHA', '');
		mocks.execFileSync.mockReturnValue(`${CHECKOUT_COMMIT}\n`);

		expect(definedRelease()).toBe(JSON.stringify(`sense-ai-dapp@${CHECKOUT_COMMIT}`));
	});

	it("is named after the checkout's own commit when what CI names is not a commit id", () => {
		vi.stubEnv('GITHUB_SHA', 'refs/heads/main');
		mocks.execFileSync.mockReturnValue(`${CHECKOUT_COMMIT}\n`);

		expect(definedRelease()).toBe(JSON.stringify(`sense-ai-dapp@${CHECKOUT_COMMIT}`));
	});

	it('is none, and the build says so, when no commit can be read', () => {
		vi.stubEnv('GITHUB_SHA', '');
		gitFails();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		expect(definedRelease()).toBe('null');
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('Sentry release'));
	});

	it('says nothing when the release is named', () => {
		vi.stubEnv('GITHUB_SHA', COMMIT);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		build();

		expect(warn).not.toHaveBeenCalled();
	});

	it('is named by a dev server too', () => {
		vi.stubEnv('GITHUB_SHA', COMMIT);

		expect(definedRelease({ command: 'serve' })).toBe(JSON.stringify(`sense-ai-dapp@${COMMIT}`));
	});

	// A mainnet build is the one users load: with no release its page loads send no session and
	// its errors are grouped under none, so it stops instead of warning.
	describe('on mainnet', () => {
		it('stops a build that can read no commit, with the reason', () => {
			vi.stubEnv('GITHUB_SHA', '');
			gitFails();

			expect(() => build({ mode: 'mainnet' })).toThrow(/Sentry release/);
			expect(() => build({ mode: 'mainnet' })).toThrow(/GITHUB_SHA/);
		});

		it('stops a dev server the same way', () => {
			vi.stubEnv('GITHUB_SHA', '');
			gitFails();

			expect(() => build({ mode: 'mainnet', command: 'serve' })).toThrow(
				/build or dev server must name its Sentry release/,
			);
		});

		it('does not print what GITHUB_SHA held when it is not a commit id', () => {
			vi.stubEnv('GITHUB_SHA', 'hidden-value');
			gitFails();

			expect(() => build({ mode: 'mainnet' })).toThrow(/Sentry release/);
			expect(() => build({ mode: 'mainnet' })).not.toThrow(/hidden-value/);
		});

		it('lets a build through that names its release', () => {
			vi.stubEnv('GITHUB_SHA', COMMIT);

			expect(definedRelease({ mode: 'mainnet' })).toBe(JSON.stringify(`sense-ai-dapp@${COMMIT}`));
		});

		it('does not check a preview, which only serves a bundle that already passed', () => {
			vi.stubEnv('GITHUB_SHA', '');
			gitFails();
			vi.spyOn(console, 'warn').mockImplementation(() => {});

			expect(() => build({ mode: 'mainnet', isPreview: true })).not.toThrow();
		});
	});

	it.each(['testnet', 'localnet'])(
		'still lets a %s build through with a warning when no commit can be read',
		mode => {
			vi.stubEnv('VITE_CHAIN_ID', mode === 'localnet' ? '31337' : '84532');
			vi.stubEnv('GITHUB_SHA', '');
			gitFails();
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

			expect(definedRelease({ mode })).toBe('null');
			expect(warn).toHaveBeenCalledWith(expect.stringContaining('Sentry release'));
		},
	);

	describe('given to the upload plugin', () => {
		beforeEach(() => {
			vi.stubEnv('SENTRY_AUTH_TOKEN', 'token-for-the-test');
			vi.stubEnv('SENTRY_ORG', 'org');
			vi.stubEnv('SENTRY_PROJECT', 'project');
		});

		it('is the name the page reports', () => {
			vi.stubEnv('GITHUB_SHA', COMMIT);

			build({ mode: 'testnet' });

			expect(mocks.sentryVitePlugin).toHaveBeenCalledTimes(1);
			expect(mocks.sentryVitePlugin).toHaveBeenCalledWith(
				expect.objectContaining({ release: { name: `sense-ai-dapp@${COMMIT}` } }),
			);
		});

		it('is left to the plugin when no commit can be read', () => {
			vi.stubEnv('GITHUB_SHA', '');
			gitFails();
			vi.spyOn(console, 'warn').mockImplementation(() => {});

			build({ mode: 'testnet' });

			const [options] = mocks.sentryVitePlugin.mock.calls[0] ?? [];
			expect(options).toBeDefined();
			expect(options).not.toHaveProperty('release');
		});
	});
});
