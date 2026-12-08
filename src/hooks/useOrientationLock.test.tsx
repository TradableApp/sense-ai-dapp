import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import useOrientationLock from './useOrientationLock';

/** A fake ScreenOrientation counting what it is asked; plain methods, so no spy handles a promise. */
class FakeOrientation {
	locks = 0;

	unlocks = 0;

	lock() {
		this.locks += 1;
		return Promise.resolve();
	}

	unlock() {
		this.unlocks += 1;
	}
}

let orientation: FakeOrientation;

beforeEach(() => {
	orientation = new FakeOrientation();
	Object.defineProperty(window.screen, 'orientation', { value: orientation, configurable: true });
});

afterEach(() => {
	delete (window.screen as { orientation?: unknown }).orientation;
});

describe('useOrientationLock', () => {
	it('gives the same function on every render', () => {
		const { result, rerender } = renderHook(() => useOrientationLock());
		const first = result.current;

		rerender();
		rerender();

		expect(result.current).toBe(first);
	});

	// A locker made anew on a render forgets the class it asked for and asks again on every
	// resize: each new lock aborts the one before it (the AbortError this hook exists to stop).
	it('asks for the lock once while the screen stays a phone, however often the app renders', () => {
		const { result, rerender } = renderHook(() => useOrientationLock());

		result.current(390, 844);
		rerender();
		result.current(390, 780);
		rerender();
		result.current(844, 390);

		expect(orientation.locks).toBe(1);
		expect(orientation.unlocks).toBe(0);
	});

	it('asks again when the screen class changes', () => {
		const { result, rerender } = renderHook(() => useOrientationLock());

		result.current(390, 844);
		rerender();
		result.current(1440, 900);
		rerender();
		result.current(390, 844);

		expect([orientation.locks, orientation.unlocks]).toEqual([2, 1]);
	});

	it('starts afresh for an app mounted anew', () => {
		const first = renderHook(() => useOrientationLock());
		first.result.current(390, 844);
		first.unmount();

		const second = renderHook(() => useOrientationLock());
		second.result.current(390, 844);

		expect(orientation.locks).toBe(2);
	});
});
