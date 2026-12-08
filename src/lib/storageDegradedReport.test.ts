import * as Sentry from '@sentry/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { forgetStorageDegradedReport, reportStorageDegraded } from './storageDegradedReport';

vi.mock('@sentry/react', () => ({ captureMessage: vi.fn() }));

afterEach(() => {
	forgetStorageDegradedReport();
	vi.clearAllMocks();
});

describe('reportStorageDegraded', () => {
	it('sends the outage once per page load, however many passes find it', () => {
		reportStorageDegraded(3);
		reportStorageDegraded(3);
		reportStorageDegraded(5);

		expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
		// Exactly these options: a tag or context added later would carry more than the count.
		expect(Sentry.captureMessage).toHaveBeenCalledWith(
			'payload storage degraded: sync cursor held',
			{
				level: 'warning',
				fingerprint: ['payload-storage-degraded'],
				extra: { unavailablePayloads: 3 },
			},
		);
	});

	it('sends it again after a new page load', () => {
		reportStorageDegraded(1);
		forgetStorageDegradedReport();
		reportStorageDegraded(2);

		expect(Sentry.captureMessage).toHaveBeenCalledTimes(2);
	});

	it('never throws, even when Sentry does', () => {
		vi.mocked(Sentry.captureMessage).mockImplementationOnce(() => {
			throw new Error('sentry down');
		});

		expect(() => reportStorageDegraded(1)).not.toThrow();
	});
});
