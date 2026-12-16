import { describe, expect, it } from 'vitest';

import {
	assertSentryReleaseConfig,
	SENTRY_RELEASE_PREFIX,
	SentryReleaseConfigError,
	sentryReleaseFor,
} from './sentryRelease';

const COMMIT = 'c8313ed0c8313ed0c8313ed0c8313ed0c8313ed0';

describe('sentryReleaseFor', () => {
	it('names the release after the commit', () => {
		expect(sentryReleaseFor(COMMIT)).toBe(`${SENTRY_RELEASE_PREFIX}${COMMIT}`);
	});

	it('reads a commit id as git prints it, with its line end', () => {
		expect(sentryReleaseFor(`${COMMIT}\n`)).toBe(`${SENTRY_RELEASE_PREFIX}${COMMIT}`);
	});

	it.each([
		['nothing', undefined],
		['an empty value', ''],
		['a short commit id', COMMIT.slice(0, 7)],
		['upper-case hex', COMMIT.toUpperCase()],
		['a branch name', 'main'],
		['a commit id with text after it', `${COMMIT} dirty`],
	])('names no release for %s', (_label, commit) => {
		expect(sentryReleaseFor(commit)).toBeUndefined();
	});
});

describe('assertSentryReleaseConfig', () => {
	const RELEASE = `${SENTRY_RELEASE_PREFIX}${COMMIT}`;

	it('stops a mainnet build that names no release, saying where the commit comes from', () => {
		expect(() => assertSentryReleaseConfig('mainnet', undefined)).toThrow(SentryReleaseConfigError);
		expect(() => assertSentryReleaseConfig('mainnet', undefined)).toThrow(/GITHUB_SHA/);
		expect(() => assertSentryReleaseConfig('mainnet', undefined)).toThrow(/git checkout/);
	});

	it('lets a mainnet build through when it names its release', () => {
		expect(() => assertSentryReleaseConfig('mainnet', RELEASE)).not.toThrow();
	});

	it.each(['testnet', 'localnet', 'test'])('lets a %s build through with no release', mode => {
		expect(() => assertSentryReleaseConfig(mode, undefined)).not.toThrow();
	});
});
