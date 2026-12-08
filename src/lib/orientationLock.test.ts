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

function control(overrides: Partial<OrientationControl> = {}): OrientationControl {
	return {
		lock: vi.fn(async () => undefined),
		unlock: vi.fn(),
		...overrides,
	};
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

describe('a lock the browser refuses', () => {
	// Chrome refuses outside fullscreen or an installed app (NotSupportedError), and aborts a
	// lock a newer request replaced (AbortError): neither is a fault of the app.
	it('leaves no unhandled rejection and reports nothing when lock() rejects', async () => {
		const orientation = control({
			lock: vi.fn(() => Promise.reject(new DOMException('not now', 'NotSupportedError'))),
		});
		const apply = createOrientationLocker(() => orientation);

		apply(PHONE.width, PHONE.height);
		await settle();

		expect(orientation.lock).toHaveBeenCalledWith('portrait');
		expect(unhandled).not.toHaveBeenCalled();
		expect(Sentry.captureException).not.toHaveBeenCalled();
		expect(Sentry.captureMessage).not.toHaveBeenCalled();
		expect(console.warn).not.toHaveBeenCalled();
		expect(console.error).not.toHaveBeenCalled();
	});

	it('does not throw when lock() throws at once', () => {
		const orientation = control({
			lock: vi.fn(() => {
				throw new DOMException('no', 'SecurityError');
			}),
		});
		const apply = createOrientationLocker(() => orientation);

		expect(() => apply(PHONE.width, PHONE.height)).not.toThrow();
		expect(Sentry.captureException).not.toHaveBeenCalled();
	});

	it('does not throw when unlock() throws', () => {
		const orientation = control({
			unlock: vi.fn(() => {
				throw new DOMException('no', 'InvalidStateError');
			}),
		});
		const apply = createOrientationLocker(() => orientation);

		expect(() => apply(DESKTOP.width, DESKTOP.height)).not.toThrow();
		expect(orientation.unlock).toHaveBeenCalledTimes(1);
		expect(Sentry.captureException).not.toHaveBeenCalled();
	});
});

describe('when the lock is asked for', () => {
	it('asks once per change of screen class, not on every resize', () => {
		const orientation = control();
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
		const orientation = control();
		const apply = createOrientationLocker(() => orientation);

		apply(DESKTOP.width, DESKTOP.height);

		expect(orientation.unlock).toHaveBeenCalledTimes(1);
		expect(orientation.lock).not.toHaveBeenCalled();
	});

	it('takes a short side under 640 px as a phone and 640 px as wider', () => {
		const orientation = control();
		const apply = createOrientationLocker(() => orientation);

		apply(639, 1000);
		apply(640, 1000);

		expect(orientation.lock).toHaveBeenCalledTimes(1);
		expect(orientation.unlock).toHaveBeenCalledTimes(1);
	});

	it('keeps lock() bound to its orientation object', () => {
		// A browser method called without its object throws; this one does the same.
		class FakeOrientation implements OrientationControl {
			locks = 0;

			lock() {
				this.locks += 1;
				return Promise.resolve();
			}

			unlock = vi.fn();
		}
		const orientation = new FakeOrientation();
		const apply = createOrientationLocker(() => orientation);

		apply(PHONE.width, PHONE.height);

		expect(orientation.locks).toBe(1);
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
	it('reads window.screen.orientation, and does not throw where it is missing', () => {
		const apply = createOrientationLocker();

		expect(() => apply(PHONE.width, PHONE.height)).not.toThrow();
	});
});
