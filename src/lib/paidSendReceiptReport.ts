/**
 * A paid send whose transaction was mined and succeeded, but whose receipt holds no request
 * event to read the ids from. It is told to the user as sent (`TransactionNotConfirmedError`
 * with `request-not-found`), and reported to Sentry once per page load for each kind of send,
 * by kind only: never a transaction hash, an id, an address or any text of the prompt.
 */
import * as Sentry from '@sentry/react';

import { TransactionNotConfirmedError } from '@/lib/unconfirmedTransaction';

/** The paid sends that read ids from their receipt. */
export type PaidSendKind = 'prompt' | 'regenerate' | 'branch';

const reported = new Set<PaidSendKind>();

function report(kind: PaidSendKind): void {
	if (reported.has(kind)) return;
	reported.add(kind);
	try {
		const error = new Error('A paid send was mined, but its receipt holds no request event.');
		error.name = 'PaidSendRequestNotFound';
		Sentry.captureException(error, {
			tags: { check: 'paid-send-receipt', send: kind },
			fingerprint: ['paid-send-receipt', kind],
		});
	} catch {
		// Nothing else to do: what the user is told does not depend on the report.
	}
}

/**
 * The error for a mined `kind` send whose receipt names no request, for `action`; reported
 * once per page load for that kind.
 */
export function requestNotFound(action: string, kind: PaidSendKind): TransactionNotConfirmedError {
	report(kind);
	return new TransactionNotConfirmedError(action, undefined, 'request-not-found');
}

/** Starts reporting afresh, as a page load does. For tests, which share this module. */
export function forgetPaidSendReceiptReports(): void {
	reported.clear();
}
