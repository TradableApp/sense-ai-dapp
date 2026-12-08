/**
 * For tests of the failure reports that wait `LEAVE_REPORT_DELAY_MS` before sending
 * (`reportOnceUnlessLeaving` in `src/lib/pageLeaving.ts`), with real timers.
 */
import { LEAVE_REPORT_DELAY_MS } from '@/lib/pageLeaving';

/** Options for a `waitFor` on a report: long enough for the delay and the read before it. */
export const REPORT_WAIT = { timeout: LEAVE_REPORT_DELAY_MS + 2_000 };

/** Lets the delay pass, so a test can show that nothing was sent after it. */
export function pastReportDelay(): Promise<void> {
	return new Promise(resolve => {
		setTimeout(resolve, LEAVE_REPORT_DELAY_MS + 100);
	});
}
