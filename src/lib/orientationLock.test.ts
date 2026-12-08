import * as Sentry from '@sentry/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOrientationLocker, type OrientationControl } from './orientationLock';

vi.mock('@sentry/react', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));

const PHONE = { width: 390, height: 844 };
const PHONE_TURNED = { width: 844, height: 390 };
const DESKTOP = { width: 1440, height: 900 };

/** Lets every pending rejection reach Node's unhandled-rejection check. */
const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve, 0);
	});

/**
 * An orientation whose lock() is refused the way a browser refuses it: a rejected promise.
 *
 * Plain functions with closure counters, never vi.fn: a spy attaches handlers to the promise
 * it returns (to record how it settled), which handles the rejection itself, so a test with a
 * spy stays green with the code's own handler removed.
 */
function refusingOrientation(reason: string) {
	const calls = { lock: 0, unlock: 0 };
	const orientation: OrientationControl = {
		lock: () => {
			calls.lock += 1;
			return Promise.reject(new DOMException('refused', reason));
		},
		unlock: () => {
			calls.unlock += 1;
		},
	};
	return { orientation, calls };
}

/** A fake ScreenOrientation whose methods, like the browser's, work only on their object. */
class FakeOrientation {
	locks = 0;

	unlocks = 0;

	lock() {
		this.locks += 1;
		return Promise.reject(new DOMException('not now', 'NotSupportedError'));
	}

	unlock() {
		this.unlocks += 1;
	}
}

const unhandled = vi.fn();

beforeEach(() => {
	process.on('unhandledRejection', unhandled);
	vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
	process.off('unhandledRejection', unhandled);
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

function expectNothingReported() {
	expect(unhandled).not.toHaveBeenCalled();
	expect(Sentry.captureException).not.toHaveBeenCalled();
	expect(Sentry.captureMessage).not.toHaveBeenCalled();
	expect(console.warn).not.toHaveBeenCalled();
	expect(console.error).not.toHaveBeenCalled();
}

describe('a lock the browser refuses', () => {
	// Chrome refuses outside fullscreen or an installed app (NotSupportedError), and aborts a
	// lock a newer request replaced (AbortError): neither is a fault of the app.
	it.each(['NotSupportedError', 'AbortError'])(
		'leaves no unhandled rejection and reports nothing when lock() rejects with %s',
		async reason => {
			const { orientation, calls } = refusingOrientation(reason);
			const apply = createOrientationLocker(() => orientation);

			apply(PHONE.width, PHONE.height);
			await settle();

			expect(calls.lock).toBe(1);
			expectNothingReported();
		},
	);

	it('leaves no unhandled rejection when two refused locks are in flight at once', async () => {
		const { orientation, calls } = refusingOrientation('AbortError');
		const apply = createOrientationLocker(() => orientation);

		apply(PHONE.width, PHONE.height);
		apply(DESKTOP.width, DESKTOP.height);
		apply(PHONE.width, PHONE.height);
		await settle();

		expect(calls).toEqual({ lock: 2, unlock: 1 });
		expectNothingReported();
	});

	it('does not throw when lock() throws at once', () => {
		const orientation: OrientationControl = {
			lock: () => {
				throw new DOMException('no', 'SecurityError');
			},
		};
		const apply = createOrientationLocker(() => orientation);

		expect(() => apply(PHONE.width, PHONE.height)).not.toThrow();
		expect(Sentry.captureException).not.toHaveBeenCalled();
	});

	it('does not throw when unlock() throws', () => {
		let unlocks = 0;
		const orientation: OrientationControl = {
			unlock: () => {
				unlocks += 1;
				throw new DOMException('no', 'InvalidStateError');
			},
		};
		const apply = createOrientationLocker(() => orientation);

		expect(() => apply(DESKTOP.width, DESKTOP.height)).not.toThrow();
		expect(unlocks).toBe(1);
		expect(Sentry.captureException).not.toHaveBeenCalled();
	});
});

describe('when the lock is asked for', () => {
	it('asks once per change of screen class, not on every resize', () => {
		const orientation = { lock: vi.fn(async () => undefined), unlock: vi.fn() };
		const apply = createOrientationLocker(() => orientation);

		apply(PHONE.width, PHONE.height);
		apply(PHONE.width, PHONE.height - 60); // the address bar slides away
		apply(PHONE_TURNED.width, PHONE_TURNED.height); // turned: the short side is still a phone's

		expect(orientation.lock).toHaveBeenCalledTimes(1);
		expect(orientation.unlock).not.toHaveBeenCalled();

		apply(DESKTOP.width, DESKTOP.height);
		apply(DESKTOP.width - 100, DESKTOP.height);

		expect(orientation.unlock).toHaveBeenCalledTimes(1);

		apply(PHONE.width, PHONE.height);

		expect(orientation.lock).toHaveBeenCalledTimes(2);
	});

	it('asks for the first screen class seen, whichever it is', () => {
		const orientation = { lock: vi.fn(async () => undefined), unlock: vi.fn() };
		const apply = createOrientationLocker(() => orientation);

		apply(DESKTOP.width, DESKTOP.height);

		expect(orientation.unlock).toHaveBeenCalledTimes(1);
		expect(orientation.lock).not.toHaveBeenCalled();
	});

	it('takes a short side under 640 px as a phone and 640 px as wider', () => {
		const orientation = { lock: vi.fn(async () => undefined), unlock: vi.fn() };
		const apply = createOrientationLocker(() => orientation);

		apply(639, 1000);
		apply(640, 1000);

		expect(orientation.lock).toHaveBeenCalledTimes(1);
		expect(orientation.unlock).toHaveBeenCalledTimes(1);
	});

	it('keeps lock() and unlock() bound to their orientation object', async () => {
		const orientation = new FakeOrientation();
		const apply = createOrientationLocker(() => orientation);

		apply(PHONE.width, PHONE.height);
		apply(DESKTOP.width, DESKTOP.height);
		await settle();

		expect([orientation.locks, orientation.unlocks]).toEqual([1, 1]);
		expect(unhandled).not.toHaveBeenCalled();
	});
});

describe('a browser without the orientation lock (Safari)', () => {
	it('does nothing when there is no screen.orientation', () => {
		const apply = createOrientationLocker(() => undefined);

		expect(() => {
			apply(PHONE.width, PHONE.height);
			apply(DESKTOP.width, DESKTOP.height);
		}).not.toThrow();
	});

	it('does nothing when screen.orientation has no lock or unlock', () => {
		const apply = createOrientationLocker(() => ({}));

		expect(() => {
			apply(PHONE.width, PHONE.height);
			apply(DESKTOP.width, DESKTOP.height);
		}).not.toThrow();
	});
});

describe('the default orientation source', () => {
	afterEach(() => {
		// happy-dom's Screen has no orientation of its own: take the fake away again.
		delete (window.screen as { orientation?: unknown }).orientation;
	});

	it('does not throw where window.screen.orientation is missing', () => {
		const apply = createOrientationLocker();

		expect(() => apply(PHONE.width, PHONE.height)).not.toThrow();
	});

	it('asks window.screen.orientation on its own object, and handles its refusal', async () => {
		const orientation = new FakeOrientation();
		Object.defineProperty(window.screen, 'orientation', {
			value: orientation,
			configurable: true,
		});
		const apply = createOrientationLocker();

		apply(PHONE.width, PHONE.height);
		apply(DESKTOP.width, DESKTOP.height);
		await settle();

		expect([orientation.locks, orientation.unlocks]).toEqual([1, 1]);
		expectNothingReported();
	});
});
