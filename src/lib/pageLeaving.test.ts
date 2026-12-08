import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import isPageLeaving, {
	cancelPendingReports,
	LEAVE_REPORT_DELAY_MS,
	reportOnceUnlessLeaving,
} from './pageLeaving';

const show = () => window.dispatchEvent(new Event('pageshow'));
const hide = () => window.dispatchEvent(new Event('pagehide'));

function setVisibility(state: 'visible' | 'hidden') {
	Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
	document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
	show();
});

describe('isPageLeaving', () => {
	it('is false while the page is shown', () => {
		expect(isPageLeaving()).toBe(false);
	});

	it('is true once the page is being hidden for good (reload, close, navigation)', () => {
		hide();

		expect(isPageLeaving()).toBe(true);
	});

	it('is false again once the page is shown again, as from the back/forward cache', () => {
		hide();

		show();

		expect(isPageLeaving()).toBe(false);
	});

	// A page that is visible again is not being left, whatever happened before.
	it('is false again once the page becomes visible', () => {
		hide();

		setVisibility('visible');

		expect(isPageLeaving()).toBe(false);
	});

	it('stays true when the page only becomes hidden', () => {
		hide();

		setVisibility('hidden');

		expect(isPageLeaving()).toBe(true);
		setVisibility('visible');
	});

	// beforeunload also fires for a navigation that is then cancelled (a download, a mailto:
	// link), after which the page stays and nothing would ever clear the flag.
	it('is not set by beforeunload alone', () => {
		window.dispatchEvent(new Event('beforeunload'));

		expect(isPageLeaving()).toBe(false);
	});
});

describe('reportOnceUnlessLeaving', () => {
	let reported: Set<string>;
	let send: ReturnType<typeof vi.fn<() => void>>;

	beforeEach(() => {
		vi.useFakeTimers();
		reported = new Set();
		send = vi.fn<() => void>();
	});

	afterEach(() => {
		cancelPendingReports(reported);
		vi.useRealTimers();
	});

	it('sends once the delay has passed, and not before', () => {
		reportOnceUnlessLeaving(reported, 'k', send);

		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS - 1);
		expect(send).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(send).toHaveBeenCalledTimes(1);
	});

	// The case the delay exists for: a browser may hand the page a cut request's rejection
	// before it fires pagehide.
	it('does not send when pagehide comes after the failure but within the delay', () => {
		reportOnceUnlessLeaving(reported, 'k', send);

		hide();
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		expect(send).not.toHaveBeenCalled();
	});

	it('does not even wait when the page is already being left', () => {
		hide();

		reportOnceUnlessLeaving(reported, 'k', send);
		show();
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		expect(send).not.toHaveBeenCalled();
	});

	// A page put in the back/forward cache and restored within the delay: the read was cut by
	// leaving, and pageshow has already cleared the flag when the frozen timer runs.
	it('does not send when the page was hidden and shown again within the delay', () => {
		reportOnceUnlessLeaving(reported, 'k', send);

		hide();
		show();
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		expect(send).not.toHaveBeenCalled();
	});

	it('does not use up the once-per-page-load slot when it does not send', () => {
		reportOnceUnlessLeaving(reported, 'k', send);
		hide();
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);
		show();

		reportOnceUnlessLeaving(reported, 'k', send);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		expect(send).toHaveBeenCalledTimes(1);
		expect(reported.has('k')).toBe(true);
	});

	it('schedules one report for failures that come while one is waiting', () => {
		const second = vi.fn();
		reportOnceUnlessLeaving(reported, 'k', send);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS / 2);

		reportOnceUnlessLeaving(reported, 'k', second);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS * 2);

		expect(send).toHaveBeenCalledTimes(1);
		expect(second).not.toHaveBeenCalled();
	});

	// A failure folded into a waiting report is not lost when that report is skipped: it
	// came no later than the leave that skipped it, and a failure after the page is shown
	// again schedules a report of its own.
	it('reports a later failure after a waiting report with folded failures was skipped', () => {
		reportOnceUnlessLeaving(reported, 'k', send);
		reportOnceUnlessLeaving(reported, 'k', send);
		hide();
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);
		show();

		reportOnceUnlessLeaving(reported, 'k', send);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		expect(send).toHaveBeenCalledTimes(1);
	});

	it('sends each key once per page load', () => {
		reportOnceUnlessLeaving(reported, 'k', send);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		reportOnceUnlessLeaving(reported, 'k', send);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		expect(send).toHaveBeenCalledTimes(1);
	});

	it('keeps keys, and the sets of different reporters, apart', () => {
		const other = new Set<string>();
		reportOnceUnlessLeaving(reported, 'a', send);
		reportOnceUnlessLeaving(reported, 'b', send);
		reportOnceUnlessLeaving(other, 'a', send);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		expect(send).toHaveBeenCalledTimes(3);
		cancelPendingReports(other);
	});

	it('never throws out of the timer, even when the send does', () => {
		reportOnceUnlessLeaving(reported, 'k', () => {
			throw new Error('sentry down');
		});

		expect(() => vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS)).not.toThrow();
	});

	it('sends nothing for a report cancelled while it waits, as a new page load would', () => {
		reportOnceUnlessLeaving(reported, 'k', send);

		cancelPendingReports(reported);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

		expect(send).not.toHaveBeenCalled();
		reportOnceUnlessLeaving(reported, 'k', send);
		vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);
		expect(send).toHaveBeenCalledTimes(1);
	});
});
