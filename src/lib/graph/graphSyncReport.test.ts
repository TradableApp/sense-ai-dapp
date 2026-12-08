import * as Sentry from '@sentry/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LEAVE_REPORT_DELAY_MS } from '@/lib/pageLeaving';

import GraphFetchFailed from './GraphFetchFailed';
import {
	forgetGraphSyncReports,
	reportGraphFetchFailed,
	reportGraphTimeAhead,
} from './graphSyncReport';

vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

const passDelay = () => vi.advanceTimersByTime(LEAVE_REPORT_DELAY_MS);

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	forgetGraphSyncReports();
	vi.useRealTimers();
	vi.clearAllMocks();
	window.dispatchEvent(new Event('pageshow'));
});

describe('reportGraphFetchFailed', () => {
	it('reports each list and reason once per page load', () => {
		reportGraphFetchFailed(new GraphFetchFailed('messages', 'no-progress'));
		reportGraphFetchFailed(new GraphFetchFailed('messages', 'no-progress'));
		reportGraphFetchFailed(new GraphFetchFailed('messages', 'malformed'));
		reportGraphFetchFailed(new GraphFetchFailed('prompt-requests', 'malformed'));
		passDelay();
		reportGraphFetchFailed(new GraphFetchFailed('messages', 'no-progress'));
		passDelay();

		expect(Sentry.captureException).toHaveBeenCalledTimes(3);
	});

	it('carries the list, the reason and the error name, and no error text', () => {
		const cause = new TypeError('fetch https://graph.example/key-123 failed for 0xabc');

		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request', cause));
		passDelay();

		const [error, context] = vi.mocked(Sentry.captureException).mock.calls[0];
		expect(context).toEqual({
			tags: { check: 'graph-sync', list: 'conversations', reason: 'request' },
			extra: { errorName: 'TypeError' },
			fingerprint: ['graph-sync-failed', 'conversations', 'request'],
		});
		expect(JSON.stringify([String(error), context])).not.toMatch(/key-123|0xabc|graph\.example/);
	});

	it('never throws, even when Sentry does', () => {
		vi.mocked(Sentry.captureException).mockImplementationOnce(() => {
			throw new Error('sentry down');
		});

		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'malformed'));

		expect(passDelay).not.toThrow();
	});

	it('starts afresh after a new page load, with nothing left waiting from the old one', () => {
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));
		forgetGraphSyncReports();
		passDelay();
		expect(Sentry.captureException).not.toHaveBeenCalled();

		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));
		passDelay();
		expect(Sentry.captureException).toHaveBeenCalledTimes(1);
	});
});

// A reload, a close or a navigation made just after the page loaded rejects every request in
// flight: that is the page going, not The Graph failing.
describe('reportGraphFetchFailed while the page is being left', () => {
	it('is sent while the page stays', () => {
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));
		passDelay();

		expect(Sentry.captureException).toHaveBeenCalledTimes(1);
	});

	it('is not sent after pagehide', () => {
		window.dispatchEvent(new Event('pagehide'));

		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));
		passDelay();

		expect(Sentry.captureException).not.toHaveBeenCalled();
	});

	// A browser may deliver the cut request's rejection first and fire pagehide after it.
	it('is not sent when pagehide comes just after the failure', () => {
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));

		window.dispatchEvent(new Event('pagehide'));
		passDelay();

		expect(Sentry.captureException).not.toHaveBeenCalled();
	});

	// Every kind, not only a failed request: a fault that persists is reported on the next load.
	it.each(['malformed', 'no-progress', 'too-many-pages', 'not-configured'] as const)(
		'is not sent for a %s failure either',
		reason => {
			window.dispatchEvent(new Event('pagehide'));

			reportGraphFetchFailed(new GraphFetchFailed('conversations', reason));
			passDelay();

			expect(Sentry.captureException).not.toHaveBeenCalled();
		},
	);

	it('is sent once after the page is shown again, the skipped report not using up the slot', () => {
		window.dispatchEvent(new Event('pagehide'));
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));
		passDelay();

		window.dispatchEvent(new Event('pageshow'));
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));
		passDelay();
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));
		passDelay();

		expect(Sentry.captureException).toHaveBeenCalledTimes(1);
		expect(vi.mocked(Sentry.captureException).mock.calls[0][1]).toMatchObject({
			tags: { check: 'graph-sync', list: 'conversations', reason: 'request' },
		});
	});

	// A time ahead is what The Graph answered, not a cut request: sent at once, as before.
	it('leaves the time-ahead report as it was', () => {
		window.dispatchEvent(new Event('pagehide'));

		reportGraphTimeAhead('time-ahead');

		expect(Sentry.captureException).toHaveBeenCalledTimes(1);
	});
});
