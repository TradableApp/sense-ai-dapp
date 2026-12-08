/**
 * Reports to Sentry, once per page load, that a sync pass found payloads no storage source
 * could serve. Breadcrumbs only surface attached to a later error, so this makes the outage an
 * issue of its own that can alert; one fingerprint so every page load groups together. Every
 * pass still writes its console line and holds the cursor; only this report is once per load,
 * since a held cursor finds the same payloads missing on every pass.
 *
 * "Once per page load" is once for this load of the scripts, as for the other reports: a page
 * restored from the back/forward cache keeps what it has already reported.
 *
 * It carries the count only: never a CID or the wallet. A report never throws.
 */
import * as Sentry from '@sentry/react';

let hasReported = false;

export function reportStorageDegraded(unavailablePayloads: number): void {
	if (hasReported) return;
	hasReported = true;
	try {
		Sentry.captureMessage('payload storage degraded: sync cursor held', {
			level: 'warning',
			fingerprint: ['payload-storage-degraded'],
			extra: { unavailablePayloads },
		});
	} catch {
		// Nothing else to do: the cursor is already held and the user already told.
	}
}

/** Starts reporting afresh, as a page load does. For tests, which share this module. */
export function forgetStorageDegradedReport(): void {
	hasReported = false;
}
