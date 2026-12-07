/**
 * Reports to Sentry why a failed chunk was not answered with a reload, once per page load for
 * each kind. The decision itself is only a breadcrumb, and it is made after the request to the
 * host: a crash event sent when the import failed is sent before it, and a failed import inside
 * an action (a send) sends no event at all. Without this nothing would say how often a chunk
 * fails on a current build, or that the build could not be checked.
 *
 * It carries the kind only: never the chunk's URL or the error's text. A report never throws.
 */
import * as Sentry from '@sentry/react';

export type StaleChunkOutcome =
	/** The host serves this build: the chunk failed for another reason (the connection). */
	| 'current-build'
	/** The host could not be asked which build it serves. */
	| 'check-failed'
	/** The page was reloaded for a stale build moments ago and a chunk failed again. */
	| 'reload-did-not-help'
	/** No sessionStorage to bound a reload loop with, so no reload. */
	| 'no-storage';

const reported = new Set<StaleChunkOutcome>();

export function reportStaleChunkOutcome(outcome: StaleChunkOutcome): void {
	if (reported.has(outcome)) return;
	reported.add(outcome);
	try {
		const error = new Error(
			`A lazy chunk failed to load and the page was not reloaded (${outcome}).`,
		);
		error.name = 'ChunkLoadNotRecovered';
		Sentry.captureException(error, {
			level: 'warning',
			tags: { check: 'stale-chunk', outcome },
			fingerprint: ['stale-chunk', outcome],
		});
	} catch {
		// Nothing else to do: the decision is made already.
	}
}
