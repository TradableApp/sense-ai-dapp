/**
 * A paid send that is neither a success nor a failure. Either the transaction was sent and its
 * receipt did not come within thirdweb's wait (`waitForReceipt`, a bounded number of blocks), so
 * it may still be mined (`receipt-not-found`); or it was mined and succeeded but its receipt
 * holds no request event to read the ids from (`request-not-found`), so its fee may have been
 * paid and what it asked for may still show in the history. The words say which, and what may
 * still happen; neither is told as "Not Sent".
 */
import { CANCEL_ACTION, REFUND_ACTION } from '@/lib/feeTokenRefusal';
import {
	BRANCH_ACTION,
	METADATA_ACTION,
	REGENERATE_ACTION,
	SEND_MESSAGE_ACTION,
} from '@/lib/revertedTransaction';

/** thirdweb's rejection when no receipt has come within its wait. */
const RECEIPT_NOT_FOUND = /^Transaction receipt for \S+ not found after \d+ blocks/;

/** Whether `error` is thirdweb giving up on a receipt, not the transaction failing. */
export function isReceiptNotFound(error: unknown): boolean {
	return error instanceof Error && RECEIPT_NOT_FOUND.test(error.message);
}

export type NotConfirmedReason = 'receipt-not-found' | 'request-not-found';

export class TransactionNotConfirmedError extends Error {
	readonly action: string;

	readonly reason: NotConfirmedReason;

	constructor(action: string, cause: unknown, reason: NotConfirmedReason = 'receipt-not-found') {
		super(
			reason === 'request-not-found'
				? `The transaction to ${action} was confirmed, but its receipt holds no request.`
				: `The transaction to ${action} was sent, but its receipt has not come yet.`,
		);
		this.name = 'TransactionNotConfirmedError';
		this.action = action;
		this.reason = reason;
		this.cause = cause;
	}
}

/**
 * For a rejected send: rethrows a receipt that did not come as `TransactionNotConfirmedError`
 * for `action`, and any other error as it was.
 */
export function rethrowUnconfirmed(action: string): (_error: unknown) => never {
	return error => {
		throw isReceiptNotFound(error) ? new TransactionNotConfirmedError(action, error) : error;
	};
}

const PAID_SEND_AGAIN =
	'Sending it again would pay again. If it goes through, it will appear in your history.';

const NOT_CONFIRMED_WORDS: Record<string, { title: string; description: string }> = {
	[SEND_MESSAGE_ACTION]: {
		title: 'Send Not Confirmed',
		description: `The prompt was sent but is not confirmed yet and may still go through. ${PAID_SEND_AGAIN}`,
	},
	[REGENERATE_ACTION]: {
		title: 'Send Not Confirmed',
		description: `The request for a new answer was sent but is not confirmed yet and may still go through. ${PAID_SEND_AGAIN}`,
	},
	[BRANCH_ACTION]: {
		title: 'Send Not Confirmed',
		description: `The branch was sent but is not confirmed yet and may still go through. ${PAID_SEND_AGAIN}`,
	},
	[METADATA_ACTION]: {
		title: 'Change Not Confirmed',
		description:
			'The change was sent but is not confirmed yet and may still be applied. Check your wallet; the history shows the change once it syncs.',
	},
	[CANCEL_ACTION]: {
		title: 'Cancel Not Confirmed',
		description:
			'The cancellation was sent but is not confirmed yet, and the prompt may still be cancelled. Check your wallet before cancelling again.',
	},
	[REFUND_ACTION]: {
		title: 'Refund Not Confirmed',
		description:
			'The refund was sent but is not confirmed yet and may still be paid. Check your wallet before claiming it again.',
	},
};

const REQUEST_NOT_FOUND_TITLE = 'Sent, Request Not Found';

/**
 * A prompt's or regeneration's fee is held by the escrow until the answer comes, so it can be
 * refunded when nothing comes (the Dashboard lists a pending request and offers its refund once
 * it is an hour old). A branch's fee is paid, not held, and has no such words.
 */
const HELD_FEE_REFUND =
	'If it never appears, its fee is held by the escrow and you can claim a refund on the Dashboard an hour after it was sent.';

/**
 * A mined send whose receipt names no request. Only the paid sends read ids from a receipt, so
 * only they have words of their own here.
 */
const REQUEST_NOT_FOUND_WORDS: Record<string, { title: string; description: string }> = {
	[SEND_MESSAGE_ACTION]: {
		title: REQUEST_NOT_FOUND_TITLE,
		description:
			`The prompt was sent and its transaction was confirmed, but the prompt was not found in it. It may still appear in your history once it syncs. Sending it again would pay again. ${HELD_FEE_REFUND}`,
	},
	[REGENERATE_ACTION]: {
		title: REQUEST_NOT_FOUND_TITLE,
		description:
			`The request for a new answer was sent and its transaction was confirmed, but the request was not found in it. The answer may still appear in your history. Sending it again would pay again. ${HELD_FEE_REFUND}`,
	},
	[BRANCH_ACTION]: {
		title: REQUEST_NOT_FOUND_TITLE,
		description:
			'The branch was sent and its transaction was confirmed, but the branch was not found in it. It may still appear in your history once it is listed. Sending it again would pay again.',
	},
};

const REQUEST_NOT_FOUND_FALLBACK = {
	title: REQUEST_NOT_FOUND_TITLE,
	description:
		'The transaction was confirmed, but what it asked for was not found in it. It may still appear in your history.',
};

const NOT_CONFIRMED_FALLBACK = {
	title: 'Not Confirmed',
	description: 'The transaction was sent but is not confirmed yet and may still go through.',
};

/**
 * What the user is told when the transaction for `action` was sent and not yet confirmed, or
 * (`request-not-found`) was confirmed with no request in its receipt.
 */
export function notConfirmedMessage(
	action: string,
	reason: NotConfirmedReason = 'receipt-not-found',
): { title: string; description: string } {
	if (reason === 'request-not-found') {
		return REQUEST_NOT_FOUND_WORDS[action] ?? REQUEST_NOT_FOUND_FALLBACK;
	}
	return NOT_CONFIRMED_WORDS[action] ?? NOT_CONFIRMED_FALLBACK;
}
