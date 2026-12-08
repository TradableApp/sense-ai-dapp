/**
 * Keeps a phone-sized screen in portrait where the browser allows it.
 *
 * `screen.orientation.lock()` returns a promise, and most browsers refuse it outside
 * fullscreen or an installed app (`NotSupportedError`) or abort a lock a newer request
 * replaced (`AbortError`). Neither is a fault of the app, so a refusal, rejected or thrown, is
 * dropped quietly: no report and no console line. `unlock()` returns nothing and can throw.
 * Safari has no lock at all, and then nothing is asked.
 *
 * The lock or unlock is asked for only when the screen class changes from the last one asked
 * for, not on every resize (a phone's address bar sliding away is a resize).
 */

/** A screen whose short side is under this many CSS pixels is a phone's. */
export const MOBILE_SHORT_SIDE_PX = 640;

type ScreenClass = 'mobile' | 'wide';

/** The part of `ScreenOrientation` used here; either method may be missing (Safari). */
export interface OrientationControl {
	lock?: (_orientation: 'portrait') => Promise<void> | void;
	unlock?: () => void;
}

function screenOrientation(): OrientationControl | undefined {
	if (typeof window === 'undefined') return undefined;
	return window.screen?.orientation as OrientationControl | undefined;
}

function ask(orientation: OrientationControl | undefined, screenClass: ScreenClass): void {
	if (screenClass === 'mobile') {
		if (typeof orientation?.lock !== 'function') return;
		// Called on the object, so the browser's method keeps its receiver.
		Promise.resolve(orientation.lock('portrait')).catch(() => undefined);
		return;
	}
	if (typeof orientation?.unlock === 'function') orientation.unlock();
}

/** Gives a function to call with the viewport's size on load and on every resize. */
export function createOrientationLocker(
	getOrientation: () => OrientationControl | undefined = screenOrientation,
): (_width: number, _height: number) => void {
	let lastAsked: ScreenClass | undefined;
	return (width, height) => {
		const screenClass: ScreenClass =
			Math.min(width, height) < MOBILE_SHORT_SIDE_PX ? 'mobile' : 'wide';
		if (screenClass === lastAsked) return;
		lastAsked = screenClass;
		try {
			ask(getOrientation(), screenClass);
		} catch {
			// Refused at once: the same as a rejected lock, nothing to report.
		}
	};
}
