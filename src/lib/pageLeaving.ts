/**
 * Whether the page is being left (reloaded, closed or navigated away from), and a way for a
 * failure report to wait until that is known.
 *
 * Leaving a page rejects the requests still in flight, and a check that reports a failed read
 * would send Sentry a network failure that is only the page going. In Chromium the rejections
 * reach the page just after `pagehide`; Firefox and Safari were not measured, and a browser that
 * delivers them first would get past a flag read at the moment of failure. So a failure report
 * waits `LEAVE_REPORT_DELAY_MS` and is sent only if the page was not hidden in the meantime: a
 * page that unloads never runs the timer. Only the report changes: the read still fails, is
 * thrown and retried as before.
 *
 * The flag is set on `pagehide` and cleared on `pageshow` (a page restored from the
 * back/forward cache reports again) and when the page becomes visible. Not `beforeunload`: it
 * also fires for a navigation that is then cancelled (a download, a `mailto:` link), after
 * which the page stays and nothing would clear the flag.
 */

/**
 * How long a failure report waits before it is sent. Long enough for a leave that is under way
 * to fire `pagehide`, short enough that a real failure still reaches Sentry while the page is
 * open.
 */
export const LEAVE_REPORT_DELAY_MS = 1_000;

let isLeaving = false;
/** How many times the page has been hidden: a report waiting across a hide is dropped. */
let hides = 0;

if (typeof window !== 'undefined') {
	window.addEventListener('pagehide', () => {
		isLeaving = true;
		hides += 1;
	});
	window.addEventListener('pageshow', () => {
		isLeaving = false;
	});
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') isLeaving = false;
	});
}

export default function isPageLeaving(): boolean {
	return isLeaving;
}

/** The reports waiting to be sent, per reporter (its once-per-page-load set) and key. */
const waiting = new WeakMap<Set<string>, Map<string, ReturnType<typeof setTimeout>>>();

function waitingFor(reported: Set<string>): Map<string, ReturnType<typeof setTimeout>> {
	let timers = waiting.get(reported);
	if (!timers) {
		timers = new Map();
		waiting.set(reported, timers);
	}
	return timers;
}

/**
 * Sends a failure report once per page load for `key`, `LEAVE_REPORT_DELAY_MS` after the
 * failure, unless the page is being left by then (or was hidden meanwhile, or already was).
 * A report that is not sent leaves `key` free, so a failure after the page is shown again is
 * reported. A failure that comes while one for the same key waits is folded into it: it came
 * no later than whatever decides that one. The send never throws out of the timer.
 */
export function reportOnceUnlessLeaving(
	reported: Set<string>,
	key: string,
	send: () => void,
): void {
	if (reported.has(key) || isLeaving) return;
	const timers = waitingFor(reported);
	if (timers.has(key)) return;
	const hidesAtFailure = hides;
	timers.set(
		key,
		setTimeout(() => {
			timers.delete(key);
			if (isLeaving || hides !== hidesAtFailure || reported.has(key)) return;
			reported.add(key);
			try {
				send();
			} catch {
				// A report never throws: the check's own result is decided already.
			}
		}, LEAVE_REPORT_DELAY_MS),
	);
}

/** Drops the reports still waiting for a reporter, as a new page load does. For its `forget…`. */
export function cancelPendingReports(reported: Set<string>): void {
	const timers = waiting.get(reported);
	if (!timers) return;
	timers.forEach(timer => clearTimeout(timer));
	timers.clear();
}
