import * as Sentry from '@sentry/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import GraphFetchFailed from './GraphFetchFailed';
import { forgetGraphSyncReports, reportGraphFetchFailed } from './graphSyncReport';

vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

afterEach(() => {
	forgetGraphSyncReports();
	vi.clearAllMocks();
});

describe('reportGraphFetchFailed', () => {
	it('reports each list and reason once per page load', () => {
		reportGraphFetchFailed(new GraphFetchFailed('messages', 'no-progress'));
		reportGraphFetchFailed(new GraphFetchFailed('messages', 'no-progress'));
		reportGraphFetchFailed(new GraphFetchFailed('messages', 'malformed'));
		reportGraphFetchFailed(new GraphFetchFailed('prompt-requests', 'malformed'));

		expect(Sentry.captureException).toHaveBeenCalledTimes(3);
	});

	it('carries the list, the reason and the error name, and no error text', () => {
		const cause = new TypeError('fetch https://graph.example/key-123 failed for 0xabc');

		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request', cause));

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

		expect(() =>
			reportGraphFetchFailed(new GraphFetchFailed('conversations', 'malformed')),
		).not.toThrow();
	});
});

// A reload, a close or a navigation made just after the page loaded rejects every request in
// flight: that is the page going, not The Graph failing.
describe('reportGraphFetchFailed while the page is being left', () => {
	afterEach(() => {
		window.dispatchEvent(new Event('pageshow'));
	});

	it('is sent while the page is shown', () => {
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));

		expect(Sentry.captureException).toHaveBeenCalledTimes(1);
	});

	it('is not sent after pagehide', () => {
		window.dispatchEvent(new Event('pagehide'));

		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));

		expect(Sentry.captureException).not.toHaveBeenCalled();
	});

	it('is sent again once the page is shown again, the skipped report not counting as sent', () => {
		window.dispatchEvent(new Event('pagehide'));
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));

		window.dispatchEvent(new Event('pageshow'));
		reportGraphFetchFailed(new GraphFetchFailed('conversations', 'request'));

		expect(Sentry.captureException).toHaveBeenCalledTimes(1);
		expect(vi.mocked(Sentry.captureException).mock.calls[0][1]).toMatchObject({
			tags: { check: 'graph-sync', list: 'conversations', reason: 'request' },
		});
	});
});
