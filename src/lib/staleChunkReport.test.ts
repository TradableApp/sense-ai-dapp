import * as Sentry from '@sentry/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

describe('reportStaleChunkOutcome', () => {
	beforeEach(() => {
		vi.resetModules();
		vi.mocked(Sentry.captureException).mockReset();
	});

	it('reports a kind once per page load, by the kind only', async () => {
		const { reportStaleChunkOutcome } = await import('@/lib/staleChunkReport');

		reportStaleChunkOutcome('current-build');
		reportStaleChunkOutcome('current-build');
		reportStaleChunkOutcome('check-failed');

		expect(Sentry.captureException).toHaveBeenCalledTimes(2);
		const [error, hint] = vi.mocked(Sentry.captureException).mock.calls[0] ?? [];
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).name).toBe('ChunkLoadNotRecovered');
		expect((error as Error).message).not.toMatch(/https?:|\/assets\//);
		expect(hint).toEqual({
			level: 'warning',
			tags: { check: 'stale-chunk', outcome: 'current-build' },
			fingerprint: ['stale-chunk', 'current-build'],
		});
	});

	it('never throws when the report itself fails', async () => {
		const { reportStaleChunkOutcome } = await import('@/lib/staleChunkReport');
		vi.mocked(Sentry.captureException).mockImplementation(() => {
			throw new Error('transport down');
		});

		expect(() => reportStaleChunkOutcome('no-storage')).not.toThrow();
	});
});
