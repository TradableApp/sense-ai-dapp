/**
 * Whether the page is being left: reloaded, closed or navigated away from. The browser then
 * rejects every request still in flight, and a check that reports a failed read would send
 * Sentry a network failure that is only the page going. The failure reports skip their report
 * while this is true; nothing else changes (the read still fails, is still thrown, retried
 * and kept as before).
 *
 * Set on `pagehide` and cleared on `pageshow`, so a page restored from the back/forward cache
 * reports again. Not `beforeunload`: it also fires for a navigation that is then cancelled (a
 * download, a `mailto:` link), after which the page stays and nothing would clear the flag.
 */

let isLeaving = false;

if (typeof window !== 'undefined') {
	window.addEventListener('pagehide', () => {
		isLeaving = true;
	});
	window.addEventListener('pageshow', () => {
		isLeaving = false;
	});
}

export default function isPageLeaving(): boolean {
	return isLeaving;
}
