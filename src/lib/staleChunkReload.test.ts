import * as Sentry from '@sentry/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	BUILD_CHECK_PATH,
	handlePreloadError,
	installStaleChunkReload,
	isAnotherBuild,
	PRELOAD_ERROR_EVENT,
	STALE_CHUNK_RELOAD_KEY,
	STALE_CHUNK_RELOAD_WINDOW_MS,
} from '@/lib/staleChunkReload';
import { setWalletFlowBusy } from '@/lib/walletFlowBusy';

vi.mock('@sentry/react', () => ({ addBreadcrumb: vi.fn(), captureException: vi.fn() }));

// User journeys:
// - With a tab opened on the previous build, when a deploy removes the hashed chunk my next
//   lazy route needs, I want the page to refresh itself once so I land on the new build, and
//   never get stuck in a reload loop if the refresh does not cure it.
// - When a chunk fails only because my connection dropped for a moment, I want the page left
//   as it is: what I typed stays, and the action that needed the chunk says it failed.
// - While my wallet is signing or a transaction is being sent, I never want the page reloaded
//   under it.

function makeEvent() {
	const event = new Event(PRELOAD_ERROR_EVENT, { cancelable: true }) as Event & {
		payload?: unknown;
	};
	event.payload = new TypeError('Failed to fetch dynamically imported module');
	return event;
}

function makeStorage(initial: Record<string, string> = {}) {
	const map = new Map(Object.entries(initial));
	return {
		getItem: vi.fn((k: string) => map.get(k) ?? null),
		setItem: vi.fn((k: string, v: string) => {
			map.set(k, v);
		}),
	};
}

function makeDeps(overrides: Partial<Parameters<typeof handlePreloadError>[1]> = {}) {
	return {
		reload: vi.fn(),
		storage: makeStorage(),
		now: () => 1_000_000,
		report: vi.fn(),
		isOnline: vi.fn(() => true),
		isWalletFlowBusy: vi.fn(() => false),
		isBuildStale: vi.fn(() => Promise.resolve(true)),
		whenOnline: vi.fn(() => Promise.resolve()),
		whenWalletFlowIdle: vi.fn(() => Promise.resolve()),
		reportOutcome: vi.fn(),
		...overrides,
	};
}

describe('handlePreloadError', () => {
	it('reloads once when the site serves another build, and records when it did so', async () => {
		const storage = makeStorage();
		const deps = makeDeps({ storage });

		const outcome = await handlePreloadError(makeEvent(), deps);

		expect(outcome).toBe('reloaded');
		expect(deps.reload).toHaveBeenCalledTimes(1);
		expect(storage.setItem).toHaveBeenCalledWith(STALE_CHUNK_RELOAD_KEY, '1000000');
		expect(deps.report).toHaveBeenCalledTimes(1);
	});

	it('leaves the page as it is when the build is still the one deployed', async () => {
		const storage = makeStorage();
		const deps = makeDeps({ storage, isBuildStale: vi.fn(() => Promise.resolve(false)) });

		const outcome = await handlePreloadError(makeEvent(), deps);

		expect(outcome).toBe('suppressed');
		expect(deps.reload).not.toHaveBeenCalled();
		expect(storage.setItem).not.toHaveBeenCalled();
	});

	it('never swallows the import error, so the action that needed the chunk fails as itself', async () => {
		const stale = makeEvent();
		const current = makeEvent();

		await handlePreloadError(stale, makeDeps());
		await handlePreloadError(
			current,
			makeDeps({ isBuildStale: vi.fn(() => Promise.resolve(false)) }),
		);

		expect(stale.defaultPrevented).toBe(false);
		expect(current.defaultPrevented).toBe(false);
	});

	it('waits for the connection when the browser is offline, then decides', async () => {
		let isOnline = false;
		let comeBack: () => void = () => {};
		const deps = makeDeps({
			isOnline: vi.fn(() => isOnline),
			whenOnline: vi.fn(
				() =>
					new Promise<void>(resolve => {
						comeBack = () => {
							isOnline = true;
							resolve();
						};
					}),
			),
		});

		const handled = handlePreloadError(makeEvent(), deps);
		await Promise.resolve();
		expect(deps.isBuildStale).not.toHaveBeenCalled();
		expect(deps.reload).not.toHaveBeenCalled();

		comeBack();
		expect(await handled).toBe('reloaded');
		expect(deps.isBuildStale).toHaveBeenCalledTimes(1);
	});

	it('waits for a wallet flow to end before it asks the site, then decides', async () => {
		// The send whose own chunk is gone is itself the flow under way: once it has failed, the
		// stale build must still be found.
		let isBusy = true;
		let end: () => void = () => {};
		const deps = makeDeps({
			isWalletFlowBusy: vi.fn(() => isBusy),
			whenWalletFlowIdle: vi.fn(
				() =>
					new Promise<void>(resolve => {
						end = () => {
							isBusy = false;
							resolve();
						};
					}),
			),
		});

		const handled = handlePreloadError(makeEvent(), deps);
		await Promise.resolve();
		expect(deps.isBuildStale).not.toHaveBeenCalled();
		expect(deps.reload).not.toHaveBeenCalled();

		end();
		expect(await handled).toBe('reloaded');
		expect(deps.reload).toHaveBeenCalledTimes(1);
	});

	it('holds the reload while a wallet flow that started during the check is under way', async () => {
		let isBusy = false;
		let end: () => void = () => {};
		const storage = makeStorage();
		const deps = makeDeps({
			storage,
			isWalletFlowBusy: vi.fn(() => isBusy),
			isBuildStale: vi.fn(() => {
				isBusy = true;
				return Promise.resolve(true);
			}),
			whenWalletFlowIdle: vi.fn(
				() =>
					new Promise<void>(resolve => {
						end = () => {
							isBusy = false;
							resolve();
						};
					}),
			),
		});

		const handled = handlePreloadError(makeEvent(), deps);
		await vi.waitFor(() => expect(deps.whenWalletFlowIdle).toHaveBeenCalledTimes(1));
		expect(deps.reload).not.toHaveBeenCalled();
		expect(storage.setItem).not.toHaveBeenCalled();

		end();
		expect(await handled).toBe('reloaded');
		expect(deps.reload).toHaveBeenCalledTimes(1);
	});

	it('keeps waiting when another wallet flow has started by the time the first ended', async () => {
		const busyAnswers = [true, true, true, false];
		const deps = makeDeps({
			isWalletFlowBusy: vi.fn(() => busyAnswers.shift() ?? false),
		});

		expect(await handlePreloadError(makeEvent(), deps)).toBe('reloaded');
		expect(deps.whenWalletFlowIdle).toHaveBeenCalledTimes(2);
	});

	it('says, by kind only, why a failed chunk was not answered with a reload', async () => {
		const current = makeDeps({ isBuildStale: vi.fn(() => Promise.resolve(false)) });
		const unchecked = makeDeps({
			isBuildStale: vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
		});
		const again = makeDeps({
			storage: makeStorage({ [STALE_CHUNK_RELOAD_KEY]: String(1_000_000 - 2_000) }),
		});
		const noStorage = makeDeps({ storage: null });
		const reloaded = makeDeps();

		await handlePreloadError(makeEvent(), current);
		await handlePreloadError(makeEvent(), unchecked);
		await handlePreloadError(makeEvent(), again);
		await handlePreloadError(makeEvent(), noStorage);
		await handlePreloadError(makeEvent(), reloaded);

		expect(current.reportOutcome).toHaveBeenCalledWith('current-build');
		expect(unchecked.reportOutcome).toHaveBeenCalledWith('check-failed');
		expect(again.reportOutcome).toHaveBeenCalledWith('reload-did-not-help');
		expect(noStorage.reportOutcome).toHaveBeenCalledWith('no-storage');
		expect(reloaded.reportOutcome).not.toHaveBeenCalled();
	});

	it('does not reload when the build cannot be checked', async () => {
		const deps = makeDeps({
			isBuildStale: vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
		});

		expect(await handlePreloadError(makeEvent(), deps)).toBe('suppressed');
		expect(deps.reload).not.toHaveBeenCalled();
		expect(deps.report).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ check: 'TypeError' }),
		);
	});

	it('does not reload again inside the guard window, letting the error surface instead', async () => {
		const deps = makeDeps({
			storage: makeStorage({ [STALE_CHUNK_RELOAD_KEY]: String(1_000_000 - 2_000) }),
		});

		expect(await handlePreloadError(makeEvent(), deps)).toBe('suppressed');
		expect(deps.reload).not.toHaveBeenCalled();
		expect(deps.isBuildStale).not.toHaveBeenCalled();
		expect(deps.report).toHaveBeenCalledTimes(1);
	});

	it('reloads again once the guard window has elapsed', async () => {
		const deps = makeDeps({
			storage: makeStorage({
				[STALE_CHUNK_RELOAD_KEY]: String(1_000_000 - STALE_CHUNK_RELOAD_WINDOW_MS - 1),
			}),
		});

		expect(await handlePreloadError(makeEvent(), deps)).toBe('reloaded');
		expect(deps.reload).toHaveBeenCalledTimes(1);
	});

	it('fails safe when storage is unavailable: no reload, error surfaces', async () => {
		const throwing = {
			getItem: vi.fn(() => {
				throw new DOMException('denied', 'SecurityError');
			}),
			setItem: vi.fn(),
		};
		const deps = makeDeps({ storage: throwing });

		expect(await handlePreloadError(makeEvent(), deps)).toBe('suppressed');
		expect(deps.reload).not.toHaveBeenCalled();
	});

	it('fails safe when storage is null: no reload, error surfaces', async () => {
		const deps = makeDeps({ storage: null });

		expect(await handlePreloadError(makeEvent(), deps)).toBe('suppressed');
		expect(deps.reload).not.toHaveBeenCalled();
	});

	it('fails safe when the reload cannot be recorded: no reload', async () => {
		const storage = {
			getItem: vi.fn(() => null),
			setItem: vi.fn(() => {
				throw new DOMException('full', 'QuotaExceededError');
			}),
		};
		const deps = makeDeps({ storage });

		expect(await handlePreloadError(makeEvent(), deps)).toBe('suppressed');
		expect(deps.reload).not.toHaveBeenCalled();
	});

	it('treats a corrupt stored timestamp as no prior reload', async () => {
		const deps = makeDeps({ storage: makeStorage({ [STALE_CHUNK_RELOAD_KEY]: 'garbage' }) });

		expect(await handlePreloadError(makeEvent(), deps)).toBe('reloaded');
	});
});

describe('isAnotherBuild', () => {
	const entry = '/assets/index-AbC123.js';

	it('is false when the served page names the entry script this page runs', () => {
		const html = `<html><head><script type="module" crossorigin src="${entry}"></script></head></html>`;

		expect(isAnotherBuild(entry, html)).toBe(false);
	});

	it('is true when the served page names another entry script', () => {
		const html =
			'<html><head><script type="module" crossorigin src="/assets/index-XyZ789.js"></script></head></html>';

		expect(isAnotherBuild(entry, html)).toBe(true);
	});

	it('is true when the served entry only starts or ends with this one', () => {
		const longer = `<html><head><script type="module" src="${entry}.map"></script></head></html>`;

		expect(isAnotherBuild(entry, longer)).toBe(true);
	});

	it('reads the entry whatever the order of its attributes or the quotes around them', () => {
		const html = `<html><head><script src='${entry}' crossorigin type=module></script></head></html>`;

		expect(isAnotherBuild(entry, html)).toBe(false);
		expect(isAnotherBuild('/assets/index-XyZ789.js', html)).toBe(true);
	});

	it('compares the module script, not a classic script that comes before it', () => {
		const html = `<html><head><script src="/gtm.js"></script><script type="module" src="${entry}"></script></head></html>`;

		expect(isAnotherBuild(entry, html)).toBe(false);
	});

	it('is false when this page has no entry script to compare (nothing to conclude)', () => {
		expect(isAnotherBuild(null, '<html></html>')).toBe(false);
		expect(isAnotherBuild('', '<html></html>')).toBe(false);
	});

	it('is false for an answer that is not the app page at all', () => {
		expect(isAnotherBuild(entry, '')).toBe(false);
		expect(isAnotherBuild(entry, 'Service Unavailable')).toBe(false);
	});
});

describe('installStaleChunkReload', () => {
	let uninstall: () => void = () => {};

	afterEach(() => {
		uninstall();
		uninstall = () => {};
		vi.restoreAllMocks();
	});

	it('listens for the Vite preload-error event on window and can be uninstalled', async () => {
		const deps = makeDeps({ isBuildStale: vi.fn(() => Promise.resolve(false)) });

		uninstall = installStaleChunkReload(deps);
		window.dispatchEvent(makeEvent());
		await vi.waitFor(() => expect(deps.report).toHaveBeenCalledTimes(1));
		window.dispatchEvent(makeEvent());
		await vi.waitFor(() => expect(deps.isBuildStale).toHaveBeenCalledTimes(2));

		uninstall();
		window.dispatchEvent(makeEvent());
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});
		expect(deps.isBuildStale).toHaveBeenCalledTimes(2);
	});

	it('leaves the import error to propagate from the installed listener too', async () => {
		const deps = makeDeps();
		const event = makeEvent();

		uninstall = installStaleChunkReload(deps);
		window.dispatchEvent(event);
		await vi.waitFor(() => expect(deps.reload).toHaveBeenCalledTimes(1));

		expect(event.defaultPrevented).toBe(false);
	});

	it('checks the build once for chunks that fail together', async () => {
		let settle: (_stale: boolean) => void = () => {};
		const deps = makeDeps({
			isBuildStale: vi.fn(
				() =>
					new Promise<boolean>(resolve => {
						settle = resolve;
					}),
			),
		});

		uninstall = installStaleChunkReload(deps);
		window.dispatchEvent(makeEvent());
		window.dispatchEvent(makeEvent());
		window.dispatchEvent(makeEvent());
		await vi.waitFor(() => expect(deps.isBuildStale).toHaveBeenCalledTimes(1));
		settle(true);
		await vi.waitFor(() => expect(deps.reload).toHaveBeenCalledTimes(1));

		expect(deps.isBuildStale).toHaveBeenCalledTimes(1);
	});

	it('handles the next failure after one whose handling threw', async () => {
		const report = vi
			.fn()
			.mockImplementationOnce(() => {
				throw new Error('report failed');
			})
			.mockImplementation(() => {});
		const deps = makeDeps({ report, isBuildStale: vi.fn(() => Promise.resolve(false)) });

		uninstall = installStaleChunkReload(deps);
		window.dispatchEvent(makeEvent());
		await vi.waitFor(() => expect(deps.isBuildStale).toHaveBeenCalledTimes(1));
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});
		window.dispatchEvent(makeEvent());
		await vi.waitFor(() => expect(deps.isBuildStale).toHaveBeenCalledTimes(2));
	});
});

// The installed handler with its real dependencies: this page's entry script, the request to
// the host, the browser's online flag, the published wallet-flow flag and sessionStorage.
describe('installStaleChunkReload with its own dependencies', () => {
	const ENTRY = '/assets/index-AbC123.js';
	const pageNaming = (src: string) =>
		`<!doctype html><html><head><script type="module" crossorigin src="${src}"></script></head><body><div id="root"></div></body></html>`;
	const reload = vi.fn();
	const fetchMock = vi.fn<typeof fetch>();
	let uninstall: () => void = () => {};

	// Written as markup: a script parsed from markup is never fetched or run, one appended is.
	function addScript(attributes: Record<string, string>) {
		const written = Object.entries(attributes)
			.map(([name, value]) => `${name}="${value}"`)
			.join(' ');
		document.head.insertAdjacentHTML('beforeend', `<script ${written}></script>`);
	}

	const settled = () =>
		new Promise(resolve => {
			setTimeout(resolve, 0);
		});

	beforeEach(() => {
		reload.mockReset();
		fetchMock.mockReset();
		sessionStorage.clear();
		setWalletFlowBusy(false);
		document.head.querySelectorAll('script').forEach(script => script.remove());
		vi.stubGlobal('fetch', fetchMock);
		Object.defineProperty(window, 'location', {
			configurable: true,
			value: { ...window.location, reload },
		});
		uninstall = installStaleChunkReload();
	});

	afterEach(() => {
		uninstall();
		setWalletFlowBusy(false);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('asks the host for the page past every cache and reloads once when it names another entry', async () => {
		addScript({ type: 'module', src: ENTRY });
		fetchMock.mockResolvedValue(new Response(pageNaming('/assets/index-XyZ789.js')));

		window.dispatchEvent(makeEvent());

		await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			BUILD_CHECK_PATH,
			expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
		);
		expect(sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY)).not.toBeNull();
	});

	it('does not reload when the host names the entry this page runs', async () => {
		addScript({ type: 'module', src: ENTRY });
		fetchMock.mockResolvedValue(new Response(pageNaming(ENTRY)));

		window.dispatchEvent(makeEvent());
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		await settled();

		expect(reload).not.toHaveBeenCalled();
		expect(sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY)).toBeNull();
	});

	it('does not take an error answer for the page, whatever it holds', async () => {
		addScript({ type: 'module', src: ENTRY });
		fetchMock.mockResolvedValue(
			new Response(pageNaming('/assets/index-XyZ789.js'), { status: 503 }),
		);

		window.dispatchEvent(makeEvent());
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		await settled();

		expect(reload).not.toHaveBeenCalled();
	});

	it('compares this page by its module script, not a classic script before it', async () => {
		addScript({ src: '/gtm.js' });
		addScript({ type: 'module', src: ENTRY });
		fetchMock.mockResolvedValue(new Response(pageNaming(ENTRY)));

		window.dispatchEvent(makeEvent());
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		await settled();

		expect(reload).not.toHaveBeenCalled();
	});

	it('asks nothing when this page has no entry script to compare', async () => {
		window.dispatchEvent(makeEvent());
		await settled();

		expect(fetchMock).not.toHaveBeenCalled();
		expect(reload).not.toHaveBeenCalled();
	});

	it('asks nothing while the published wallet-flow flag is set, and asks once it clears', async () => {
		addScript({ type: 'module', src: ENTRY });
		fetchMock.mockResolvedValue(new Response(pageNaming('/assets/index-XyZ789.js')));
		setWalletFlowBusy(true);

		window.dispatchEvent(makeEvent());
		await settled();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(reload).not.toHaveBeenCalled();

		setWalletFlowBusy(false);
		await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('asks nothing while the browser says it is offline, and asks once it is back', async () => {
		addScript({ type: 'module', src: ENTRY });
		fetchMock.mockResolvedValue(new Response(pageNaming(ENTRY)));
		const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

		window.dispatchEvent(makeEvent());
		await settled();
		expect(fetchMock).not.toHaveBeenCalled();

		onLine.mockReturnValue(true);
		window.dispatchEvent(new Event('online'));
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		await settled();
		expect(reload).not.toHaveBeenCalled();
	});

	it('leaves a trace when handling a failure itself fails', async () => {
		addScript({ type: 'module', src: ENTRY });
		fetchMock.mockResolvedValue(new Response(pageNaming('/assets/index-XyZ789.js')));
		reload.mockImplementation(() => {
			throw new Error('reload refused');
		});

		window.dispatchEvent(makeEvent());

		await vi.waitFor(() =>
			expect(Sentry.addBreadcrumb).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'stale chunk: handling the failure failed' }),
			),
		);
	});
});
