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
