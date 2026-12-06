import * as Sentry from '@sentry/react';

import { reportStaleChunkOutcome, type StaleChunkOutcome } from '@/lib/staleChunkReport';
import { isWalletFlowBusy, whenWalletFlowIdle } from '@/lib/walletFlowBusy';

/**
 * Recover from a stale-chunk failure after a deploy.
 *
 * A tab opened on the previous build keeps that build's index.html, whose hashed chunk names
 * vanish from the host as soon as the next deploy lands. The next lazy import then fails, and
 * the remedy is to reload so the browser fetches the new index.html.
 *
 * Vite dispatches `vite:preloadError` on `window` for that, and for every other reason a chunk
 * fails to load: a connection that dropped for a moment raises the same event while the build
 * is still the one deployed. A reload then cures nothing and discards what the page held (the
 * text in the composer, an open edit box), so before reloading this asks the site which build
 * it serves and reloads only when it is another one. It does not reload:
 *
 * - while the browser says it is offline: it waits for the connection, then decides;
 * - while a wallet flow is under way (a transaction or the session signature), since a reload
 *   aborts the flow: it waits for the flow to end, before the check and again after it, then
 *   decides. The wait matters: a send whose own chunk is gone is itself the flow under way,
 *   and once it has failed the stale build must still be found;
 * - when the site cannot be asked, or serves this build;
 * - twice within the guard window: a reload that did not cure the failure is not repeated,
 *   and each reload is recorded in sessionStorage to know.
 *
 * Every decision is a breadcrumb, and one that ends without a reload is also reported once per
 * page load by its kind (`staleChunkReport.ts`).
 *
 * The import error is never swallowed (`preventDefault` is not called): the check takes a
 * request, and until it answers nothing says the build is stale. The action that needed the
 * chunk fails as itself, and a lazy route shows the crash screen until the reload replaces it.
 */

export const PRELOAD_ERROR_EVENT = 'vite:preloadError';
export const STALE_CHUNK_RELOAD_KEY = 'senseai:stale-chunk-reload-at';
/** Two reloads closer together than this mean the reload did not help: stop and surface. */
export const STALE_CHUNK_RELOAD_WINDOW_MS = 10_000;
/** How long the site is given to say which build it serves. */
export const BUILD_CHECK_TIMEOUT_MS = 8_000;
/**
 * The page asked for, with a query the service worker's precache does not match, so the answer
 * is the host's and not the copy cached with this build.
 */
export const BUILD_CHECK_PATH = '/?build-check';

type ReloadStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface StaleChunkReloadDeps {
	reload: () => void;
	/** `null` when storage is unavailable; the handler then fails safe (no reload). */
	storage: ReloadStorage | null;
	now: () => number;
	report: (_message: string, _data: Record<string, unknown>) => void;
	isOnline: () => boolean;
	isWalletFlowBusy: () => boolean;
	/** Whether the site now serves another build than this page's. Rejects when it cannot tell. */
	isBuildStale: () => Promise<boolean>;
	/** Resolves once the browser says it is online. */
	whenOnline: () => Promise<void>;
	/** Resolves once no wallet flow is under way. */
	whenWalletFlowIdle: () => Promise<void>;
	/** Says, by kind only, why a failed chunk was not answered with a reload. */
	reportOutcome: (_outcome: StaleChunkOutcome) => void;
}

export type PreloadErrorEvent = Event & { payload?: unknown };

const readLastReloadAt = (storage: ReloadStorage): number | null => {
	const raw = storage.getItem(STALE_CHUNK_RELOAD_KEY);
	if (raw === null) return null;
	const parsed = Number(raw);
	return Number.isFinite(parsed) ? parsed : null;
};

const describePayload = (payload: unknown): string =>
	payload instanceof Error ? payload.message : String(payload ?? 'unknown');

const errorName = (error: unknown): string => (error instanceof Error ? error.name : 'unknown');

/** The entry script of a built page: the one module script its index.html carries. */
const ENTRY_SCRIPT = 'script[type="module"][src]';

/** A tag's attribute value, whatever quotes it has: one fixed pattern per attribute read. */
const ATTRIBUTE_VALUE = String.raw`\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`;
const TYPE_ATTRIBUTE = new RegExp(String.raw`(?:^|\s)type${ATTRIBUTE_VALUE}`, 'i');
const SRC_ATTRIBUTE = new RegExp(String.raw`(?:^|\s)src${ATTRIBUTE_VALUE}`, 'i');

function attributeOf(tagText: string, attribute: RegExp): string | null {
	const match = attribute.exec(tagText);
	return match ? match[1] ?? match[2] ?? match[3] ?? null : null;
}

/**
 * The `src` of the first module script `html` writes, read from the text. The page is never
 * parsed into a document: nothing in `src/` builds HTML from a string (the
 * `conversation-text-inert` guard), and a script tag's attributes are all this needs.
 */
function writtenEntrySrc(html: string): string | null {
	const tags = Array.from(html.matchAll(/<script\b([^>]*)>/gi), match => match[1] ?? '');
	const entry = tags.find(
		tag =>
			attributeOf(tag, TYPE_ATTRIBUTE)?.toLowerCase() === 'module' &&
			attributeOf(tag, SRC_ATTRIBUTE),
	);
	return entry === undefined ? null : attributeOf(entry, SRC_ATTRIBUTE);
}

/**
 * Whether `servedHtml`, the app's page as the host serves it now, belongs to another build
 * than the one whose entry script is `entrySrc`: the served page's first module script is
 * compared with this page's. False when there is nothing to conclude: no entry script to
 * compare, or an answer that writes none (an error page, a captive portal).
 */
export function isAnotherBuild(entrySrc: string | null, servedHtml: string): boolean {
	if (!entrySrc) return false;
	const servedSrc = writtenEntrySrc(servedHtml);
	if (!servedSrc) return false;
	return servedSrc !== entrySrc;
}

/** Waits until no wallet flow is under way, saying so once if one is. */
async function waitOutWalletFlow(
	deps: StaleChunkReloadDeps,
	message: string,
	reason: string,
): Promise<void> {
	if (!deps.isWalletFlowBusy()) return;
	deps.report(message, { reason });
	while (deps.isWalletFlowBusy()) {
		// One flow can follow another before this runs again, so ask each time.
		// eslint-disable-next-line no-await-in-loop
		await deps.whenWalletFlowIdle();
	}
}

/**
 * Decides, with side effects behind injected deps so the policy is unit-testable. Returns what
 * it did: `'reloaded'` (the page is reloading) or `'suppressed'` (nothing done). Either way the
 * import error propagates as it always did.
 */
export async function handlePreloadError(
	event: PreloadErrorEvent,
	deps: StaleChunkReloadDeps,
): Promise<'reloaded' | 'suppressed'> {
	const reason = describePayload(event.payload);

	if (!deps.isOnline()) {
		deps.report('chunk failed while offline, waiting for the connection', { reason });
		await deps.whenOnline();
	}
	await waitOutWalletFlow(deps, 'chunk failed during a wallet flow, waiting for it to end', reason);

	// No storage means no way to bound a reload loop: surface the error instead.
	const { storage } = deps;
	if (!storage) {
		deps.report('stale chunk: storage unavailable, not reloading', { reason });
		deps.reportOutcome('no-storage');
		return 'suppressed';
	}

	let lastReloadAt: number | null;
	try {
		lastReloadAt = readLastReloadAt(storage);
	} catch {
		// Storage denied (private mode, blocked site data): without a record we cannot bound
		// the loop, so surface the error rather than risk reloading forever.
		deps.report('stale chunk: storage unavailable, not reloading', { reason });
		deps.reportOutcome('no-storage');
		return 'suppressed';
	}

	const startedAt = deps.now();
	if (lastReloadAt !== null && startedAt - lastReloadAt < STALE_CHUNK_RELOAD_WINDOW_MS) {
		deps.report('stale chunk: reload did not help, surfacing error', {
			reason,
			msSinceReload: startedAt - lastReloadAt,
		});
		deps.reportOutcome('reload-did-not-help');
		return 'suppressed';
	}

	let isStale: boolean;
	try {
		isStale = await deps.isBuildStale();
	} catch (error) {
		deps.report('chunk failed and the build could not be checked, not reloading', {
			reason,
			check: errorName(error),
		});
		deps.reportOutcome('check-failed');
		return 'suppressed';
	}
	if (!isStale) {
		deps.report('chunk failed on the current build, not reloading', { reason });
		deps.reportOutcome('current-build');
		return 'suppressed';
	}
	// The check took a request: a flow may have started meanwhile.
	await waitOutWalletFlow(
		deps,
		'stale chunk: a wallet flow started, reloading once it ends',
		reason,
	);

	try {
		storage.setItem(STALE_CHUNK_RELOAD_KEY, String(deps.now()));
	} catch {
		deps.report('stale chunk: could not record reload, not reloading', { reason });
		return 'suppressed';
	}

	deps.report('stale chunk: reloading to pick up the new build', { reason });
	deps.reload();
	return 'reloaded';
}

/** Asks the host for the app's page, past every cache, and compares it with this page. */
async function isServedBuildAnother(): Promise<boolean> {
	const entrySrc = document.querySelector(ENTRY_SCRIPT)?.getAttribute('src') || null;
	if (!entrySrc) return false;
	// A controller and a timer, not AbortSignal.timeout: older webviews do not have it.
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), BUILD_CHECK_TIMEOUT_MS);
	try {
		const response = await fetch(BUILD_CHECK_PATH, {
			cache: 'no-store',
			credentials: 'same-origin',
			redirect: 'error',
			signal: controller.signal,
		});
		if (!response.ok) throw new Error('The build check was not answered with the page.');
		return isAnotherBuild(entrySrc, await response.text());
	} finally {
		clearTimeout(timer);
	}
}

const defaultDeps = (): StaleChunkReloadDeps => ({
	reload: () => window.location.reload(),
	storage: typeof sessionStorage === 'undefined' ? null : sessionStorage,
	now: () => Date.now(),
	report: (message, data) =>
		Sentry.addBreadcrumb({ category: 'app.update', level: 'warning', message, data }),
	isOnline: () => navigator.onLine !== false,
	isWalletFlowBusy,
	isBuildStale: isServedBuildAnother,
	whenOnline: () =>
		new Promise(resolve => {
			if (navigator.onLine !== false) resolve();
			else window.addEventListener('online', () => resolve(), { once: true });
		}),
	whenWalletFlowIdle,
	reportOutcome: reportStaleChunkOutcome,
});

/**
 * Install on `window`; call before the first render. Returns the uninstaller. Chunks that fail
 * together are one failure: while one is being handled the others are left to it.
 */
export function installStaleChunkReload(deps: StaleChunkReloadDeps = defaultDeps()): () => void {
	let isHandling = false;
	const listener = (event: Event) => {
		if (isHandling) return;
		isHandling = true;
		handlePreloadError(event as PreloadErrorEvent, deps)
			// Nothing here may become an unhandled rejection: the import error is the one to see.
			.catch((error: unknown) => {
				try {
					deps.report('stale chunk: handling the failure failed', { error: errorName(error) });
				} catch {
					// Nothing is left to report with.
				}
			})
			.finally(() => {
				isHandling = false;
			});
	};
	window.addEventListener(PRELOAD_ERROR_EVENT, listener);
	return () => window.removeEventListener(PRELOAD_ERROR_EVENT, listener);
}
