import { REFUND_TIMEOUT_MS } from '@/lib/constants';

/**
 * How long after the hour, on this device's clock, the dApp offers a refund. The contract
 * refuses one while the time of the block that takes it is short of the prompt's time plus the
 * hour, and that block's time can trail this clock:
 * - the including block's time trails real time by at most the time between two blocks, which
 *   on Base Sepolia was measured at about 200 ms;
 * - a device clock kept by NTP is usually within a second, but one left to drift can run some
 *   seconds, sometimes tens of seconds, ahead; the rest of the margin (about 28 s) is for that;
 * - the 15 s clock that checks the hour (`REFUND_CLOCK_MS`) only ever unlocks later than this
 *   rule, never earlier, so it needs nothing here.
 * An honest clock then never offers a refund the next block would refuse.
 */
export const REFUND_UNLOCK_MARGIN_MS = 30_000;

/** When the refund of a prompt sent at `createdAt` is offered (both in milliseconds). */
export const refundOpensAt = (createdAt: number): number =>
	createdAt + REFUND_TIMEOUT_MS + REFUND_UNLOCK_MARGIN_MS;

/** Whether a payment made at `createdAt` can be refunded at `now` (both in milliseconds). */
export const isPastRefundWindow = (createdAt: number, now: number): boolean =>
	now > refundOpensAt(createdAt);

/** Whole seconds until the refund is offered, rounded up; zero once it is. */
export const secondsUntilRefund = (createdAt: number, now: number): number =>
	Math.max(0, Math.ceil((refundOpensAt(createdAt) - now) / 1000));

/**
 * How long an answer is awaited before the chat says anything about the wait. Answers measured
 * on Base Sepolia on 2026-12-23 took about 15 s from the send to the stored answer, so twice
 * that is unusual.
 */
export const SLOW_ANSWER_MS = 30_000;

const MINUTE_S = 60;

/** What the chat says about the refund of an awaited answer, and when that next changes. */
export type RefundNotice =
	| { stage: 'none'; changesAt: number }
	| { stage: 'waiting'; timeLeft: string; changesAt: number }
	| { stage: 'refundable'; changesAt: null };

/**
 * The notice at `now` for a prompt sent at `createdAt` (both in milliseconds): nothing while
 * the wait is usual, then the time left in minutes, rounded up, and in seconds in the last
 * minute, then the refund itself from the moment it opens.
 */
export function refundNotice(createdAt: number, now: number): RefundNotice {
	const slowAt = createdAt + SLOW_ANSWER_MS;
	if (now < slowAt) return { stage: 'none', changesAt: slowAt };

	const seconds = secondsUntilRefund(createdAt, now);
	if (seconds === 0) return { stage: 'refundable', changesAt: null };

	// The number shown goes down by one when only the seconds of the next lower one are left.
	const changesAtSecondsLeft = (left: number) => refundOpensAt(createdAt) - left * 1000;
	if (seconds <= MINUTE_S) {
		return {
			stage: 'waiting',
			timeLeft: `${seconds} s`,
			changesAt: changesAtSecondsLeft(seconds - 1),
		};
	}
	const minutes = Math.ceil(seconds / MINUTE_S);
	return {
		stage: 'waiting',
		timeLeft: `about ${minutes} min`,
		changesAt: changesAtSecondsLeft((minutes - 1) * MINUTE_S),
	};
}

export default function isRefundEligible(
	submittedAt: number,
	isAnswered: boolean,
	isCancelled: boolean,
): boolean {
	if (isAnswered || isCancelled) return false;
	return isPastRefundWindow(submittedAt, Date.now());
}
