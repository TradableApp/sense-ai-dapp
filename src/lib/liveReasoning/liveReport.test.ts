import * as Sentry from '@sentry/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { forgetLiveReports, reportStall } from './liveReport';

vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

beforeEach(() => {
	vi.mocked(Sentry.captureException).mockClear();
	forgetLiveReports();
});

describe('reportStall', () => {
	it('reports once per answer, whatever the kind, and never the answer id', () => {
		reportStall('42', 'stalled');
		reportStall('42', 'idle');
		reportStall('43', 'unavailable');

		const calls = vi.mocked(Sentry.captureException).mock.calls;
		expect(calls.map(([, context]) => context)).toEqual([
			{
				tags: { check: 'live-reasoning', stall: 'stalled' },
				fingerprint: ['live-reasoning', 'stall', 'stalled'],
			},
			{
				tags: { check: 'live-reasoning', stall: 'unavailable' },
				fingerprint: ['live-reasoning', 'stall', 'unavailable'],
			},
		]);
		expect(JSON.stringify(calls.map(([error, c]) => [String(error), c]))).not.toMatch(/42|43/);
	});

	it('never throws when the report fails', () => {
		vi.mocked(Sentry.captureException).mockImplementationOnce(() => {
			throw new Error('down');
		});

		expect(() => reportStall('42', 'idle')).not.toThrow();
	});
});
