import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REFUND_TIMEOUT_MS } from './constants';
import isRefundEligible, {
	isPastRefundWindow,
	REFUND_UNLOCK_MARGIN_MS,
	refundNotice,
	refundOpensAt,
	secondsUntilRefund,
	SLOW_ANSWER_MS,
} from './refund';

// The contract refuses a refund while the refunding block's time is short of the prompt's time
// plus the hour, and that block's time can trail this device's clock: the dApp offers the
// refund only a margin after the hour.
describe('when a refund is offered', () => {
	const sentAt = 1_700_000_000_000;

	it('waits thirty seconds past the hour', () => {
		expect(REFUND_UNLOCK_MARGIN_MS).toBe(30_000);
		expect(refundOpensAt(sentAt)).toBe(sentAt + REFUND_TIMEOUT_MS + REFUND_UNLOCK_MARGIN_MS);
	});

	it('is not offered just after the hour', () => {
		expect(isPastRefundWindow(sentAt, sentAt + REFUND_TIMEOUT_MS + 1)).toBe(false);
		expect(isPastRefundWindow(sentAt, sentAt + REFUND_TIMEOUT_MS + REFUND_UNLOCK_MARGIN_MS)).toBe(
			false,
		);
	});

	it('is offered once the margin has passed too', () => {
		expect(
			isPastRefundWindow(sentAt, sentAt + REFUND_TIMEOUT_MS + REFUND_UNLOCK_MARGIN_MS + 1),
		).toBe(true);
	});

	it('counts its seconds down to that time, rounded up, and never below zero', () => {
		const opens = refundOpensAt(sentAt);
		expect(secondsUntilRefund(sentAt, sentAt)).toBe(
			(REFUND_TIMEOUT_MS + REFUND_UNLOCK_MARGIN_MS) / 1000,
		);
		expect(secondsUntilRefund(sentAt, opens - 1_500)).toBe(2);
		expect(secondsUntilRefund(sentAt, sentAt + REFUND_TIMEOUT_MS)).toBe(
			REFUND_UNLOCK_MARGIN_MS / 1000,
		);
		expect(secondsUntilRefund(sentAt, opens)).toBe(0);
		expect(secondsUntilRefund(sentAt, opens + 60_000)).toBe(0);
	});
});

// What the chat says under an awaited answer, and when that next changes.
describe('refundNotice', () => {
	const sentAt = 1_700_000_000_000;
	const opens = refundOpensAt(sentAt);

	it('says nothing until twice the usual wait, about 15 s, has passed', () => {
		expect(SLOW_ANSWER_MS).toBe(30_000);
		const quiet = { stage: 'none', changesAt: sentAt + 30_000 };
		expect(refundNotice(sentAt, sentAt)).toEqual(quiet);
		expect(refundNotice(sentAt, sentAt + 29_900)).toEqual(quiet);
	});

	it('counts whole minutes, rounded up, from then', () => {
		// 3,630 s less 30 s is 60 minutes; it reads 59 once 59 are left.
		expect(refundNotice(sentAt, sentAt + 30_000)).toEqual({
			stage: 'waiting',
			timeLeft: 'about 60 min',
			changesAt: opens - 59 * 60_000,
		});
		expect(refundNotice(sentAt, opens - 59 * 60_000)).toMatchObject({ timeLeft: 'about 59 min' });
		expect(refundNotice(sentAt, opens - 60_001)).toEqual({
			stage: 'waiting',
			timeLeft: 'about 2 min',
			changesAt: opens - 60_000,
		});
	});

	it('counts seconds in the last minute', () => {
		expect(refundNotice(sentAt, opens - 60_000)).toEqual({
			stage: 'waiting',
			timeLeft: '60 s',
			changesAt: opens - 59_000,
		});
		expect(refundNotice(sentAt, opens - 45_000)).toMatchObject({ timeLeft: '45 s' });
		expect(refundNotice(sentAt, opens - 1)).toEqual({
			stage: 'waiting',
			timeLeft: '1 s',
			changesAt: opens,
		});
	});

	it('offers the refund from the moment it opens, and changes no more', () => {
		expect(refundNotice(sentAt, opens)).toEqual({ stage: 'refundable', changesAt: null });
		expect(refundNotice(sentAt, opens + 60_000)).toEqual({ stage: 'refundable', changesAt: null });
	});
});

describe('isRefundEligible', () => {
	const now = 1_700_000_000_000;
	const PAST = REFUND_TIMEOUT_MS + REFUND_UNLOCK_MARGIN_MS + 1;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('returns false when answered', () => {
		expect(isRefundEligible(now - PAST, true, false)).toBe(false);
	});

	it('returns false when cancelled', () => {
		expect(isRefundEligible(now - PAST, false, true)).toBe(false);
	});

	it('returns false when both answered and cancelled', () => {
		expect(isRefundEligible(now - PAST, true, true)).toBe(false);
	});

	it('returns false before 1 hour has elapsed', () => {
		const submittedAt = now - REFUND_TIMEOUT_MS + 1000;
		expect(isRefundEligible(submittedAt, false, false)).toBe(false);
	});

	it('returns false just after the hour, inside the margin', () => {
		const submittedAt = now - REFUND_TIMEOUT_MS - 1;
		expect(isRefundEligible(submittedAt, false, false)).toBe(false);
	});

	it('returns true after the hour and the margin, when not answered or cancelled', () => {
		expect(isRefundEligible(now - PAST, false, false)).toBe(true);
	});

	it('returns true well past 1 hour', () => {
		const submittedAt = now - REFUND_TIMEOUT_MS * 2;
		expect(isRefundEligible(submittedAt, false, false)).toBe(true);
	});
});
