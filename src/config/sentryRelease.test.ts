import { describe, expect, it } from 'vitest';

import { SENTRY_RELEASE_PREFIX, sentryReleaseFor } from './sentryRelease';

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
