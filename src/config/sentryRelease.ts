/**
 * The release a build reports to Sentry under.
 *
 * Sentry sends a page load's session only for a build that names a release, and groups errors by
 * it, so every build names one from the commit it was built from, also a build made with no
 * Sentry upload settings (a laptop build for the testnet site). The build tool's upload plugin
 * is given the same name, so uploaded source maps belong to the release the page reports.
 */
export const SENTRY_RELEASE_PREFIX = 'sense-ai-dapp@';

const FULL_COMMIT = /^[0-9a-f]{40}$/;

/** The release for a commit, or none for anything that is not a full commit id. */
export function sentryReleaseFor(commit: string | undefined): string | undefined {
	const id = commit?.trim();
	return id !== undefined && FULL_COMMIT.test(id) ? `${SENTRY_RELEASE_PREFIX}${id}` : undefined;
}

/** A mainnet build that cannot name the release it reports to Sentry under. */
export class SentryReleaseConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'SentryReleaseConfigError';
	}
}

/** The modes that must name a release: the build users load. Others warn and build. */
const MODES_NEEDING_RELEASE = ['mainnet'];

/**
 * Stops a mainnet build or dev server that names no release. Called from `vite.config.ts`. Its
 * page loads would send no session and its errors would be grouped under no release. What
 * `GITHUB_SHA` held is never printed: it is not a commit id, and it could be anything.
 */
export function assertSentryReleaseConfig(mode: string, release: string | undefined): void {
	if (release !== undefined || !MODES_NEEDING_RELEASE.includes(mode)) return;
	throw new SentryReleaseConfigError(
		`A ${mode} build or dev server must name its Sentry release: set GITHUB_SHA to the full 40-character commit id it is made from, or run it from a git checkout with a commit.`,
	);
}
