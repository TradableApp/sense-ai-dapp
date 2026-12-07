import { test as base, expect, type Page } from '@playwright/test';

import { injectMockWallet } from '../fixtures/mock-wallet';
import { waitForAppShell } from '../helpers/app-ready';
import { CHAIN, getChainConfig, isChainReachable, LIVE_STACK, redactUrl } from '../helpers/chain';
import { GRAPH_NODE_ORIGIN, isGraphRunning } from '../helpers/graph';
import { carriesSession, isSentryUrl } from '../helpers/sentryRequest';

const test = base;

test.describe('Infrastructure pre-flight', () => {
	test.skip(!LIVE_STACK, 'Skipped: requires local Hardhat node (set E2E_LOCAL_SERVICES=1)');

	test('T-INIT-SMOKE-01: the chain RPC is reachable and reports the expected chain id', async () => {
		const { chainId, rpcUrl } = getChainConfig();
		const remedy =
			CHAIN === 'testnet'
				? 'check the provider URL the runner exported (sense-ai-e2e verify-stack.sh rpc probe)'
				: 'Hardhat node must be running. Start with: bunx hardhat node';
		expect(
			await isChainReachable(),
			`${redactUrl(rpcUrl)} did not answer eth_chainId with ${chainId} — ${remedy}`,
		).toBe(true);
	});

	test('T-INIT-SMOKE-02: the Graph endpoint is reachable', async () => {
		const running = await isGraphRunning();
		const remedy =
			CHAIN === 'testnet'
				? 'The Graph Studio did not answer — check the subgraph deployment'
				: 'Graph node must be running. Start with: docker-compose up in sense-ai-subgraph';
		expect(running, `${GRAPH_NODE_ORIGIN}: ${remedy}`).toBe(true);
	});
});

test.describe('App initialisation (T-INIT)', () => {
	test('T-INIT-01: dApp loads at localhost:3002 with no errors', async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', err => errors.push(err.message));

		await injectMockWallet(page);
		await page.goto('/');

		await expect(page.locator('body')).not.toBeEmpty();
		expect(
			errors.filter(e => !e.includes('ResizeObserver') && !e.includes('screen.orientation')),
		).toHaveLength(0);
	});

	test('T-INIT-02: Splash screen renders on initial boot', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/');

		await expect(page).toHaveTitle(/SenseAI|Tradable/i, { timeout: 10_000 });
	});

	test('T-INIT-03: Splash screen CSS class is defined in stylesheets', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/');
		await page.waitForLoadState('domcontentloaded');

		const splashRuleDefined = await page.evaluate(() => {
			for (const sheet of document.styleSheets) {
				try {
					for (const rule of sheet.cssRules) {
						if ('selectorText' in rule) {
							const sr = rule as { selectorText?: string };
							if (sr.selectorText?.includes('splash-screen')) {
								return true;
							}
						}
					}
				} catch {
					// cross-origin sheets throw SecurityError — skip them
				}
			}
			return false;
		});
		expect(splashRuleDefined).toBe(true);
	});

	test('T-INIT-04: HTML document has lang attribute', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/');
		const lang = await page.locator('html').getAttribute('lang');
		expect(lang).toBeTruthy();
	});

	test('T-INIT-05: Viewport meta tag is present', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/');
		const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
		expect(viewport).toContain('width=');
	});

	test('T-INIT-06: Sentry session envelope fires within 10s of page load', async ({ page }) => {
		test.skip(!process.env.VITE_SENTRY_DSN, 'Skipped: VITE_SENTRY_DSN not configured');

		await injectMockWallet(page);
		// Warm-up: this is the first test against a just-spawned Vite dev server —
		// the initial load pays a 10-20s dep-compile that production never has and
		// that would swallow the envelope window. Assert against a warm load.
		await page.goto('/');
		await waitForAppShell(page);

		// The session, not any report: a build that names no release sends no session, and the
		// page load's transaction is only sent when it is sampled.
		const sentryRequest = page.waitForRequest(
			req => isSentryUrl(req.url()) && carriesSession(req.postData()),
			{ timeout: 10_000 },
		);
		await page.goto('/');
		await sentryRequest;
	});

	test('T-INIT-07: No unhandled JavaScript errors during page load', async ({ page }) => {
		const errors: Error[] = [];
		page.on('pageerror', err => errors.push(err));

		await injectMockWallet(page);
		await page.goto('/');
		await waitForAppShell(page);

		const meaningful = errors.filter(
			e =>
				!e.message.includes('ResizeObserver') &&
				!e.message.includes('Non-Error promise rejection') &&
				!e.message.includes('screen.orientation'),
		);
		expect(meaningful).toHaveLength(0);
	});

	test('T-INIT-08: No console errors during page load', async ({ page }) => {
		const consoleErrors: string[] = [];
		page.on('console', msg => {
			if (msg.type() === 'error') {
				consoleErrors.push(msg.text());
			}
		});

		await injectMockWallet(page);
		await page.goto('/');
		await waitForAppShell(page);

		// Browser-emitted noise, not application errors. `requestStorageAccess` is
		// Chromium's Storage Access API refusing a cross-site storage request — it comes
		// from Thirdweb's in-app-wallet iframe, is absent from our own source entirely,
		// and is denied by design in a context with no prior user gesture. It belongs in
		// the same bucket as the others here.
		const meaningful = consoleErrors.filter(
			e =>
				!e.includes('ResizeObserver') &&
				!e.includes('favicon') &&
				!e.includes('Failed to load resource') &&
				!e.includes('screen.orientation') &&
				!e.includes('requestStorageAccess'),
		);
		expect(meaningful).toHaveLength(0);
	});

	test('T-INIT-09: Offline overlay renders when network is disabled', async ({ page, context }) => {
		await injectMockWallet(page);
		await page.goto('/');
		await waitForAppShell(page);

		await context.setOffline(true);

		await expect(page.getByText(/offline|no connection|no internet/i)).toBeVisible({
			timeout: 15_000,
		});
	});

	test('T-INIT-10: Offline overlay disappears when network is restored', async ({
		page,
		context,
	}) => {
		await injectMockWallet(page);
		await page.goto('/');
		await waitForAppShell(page);

		await context.setOffline(true);
		await expect(page.getByText(/offline|no connection|no internet/i)).toBeVisible({
			timeout: 15_000,
		});

		await context.setOffline(false);
		await page.evaluate(() => window.dispatchEvent(new Event('online')));
		await expect(page.getByText(/offline|no connection|no internet/i)).not.toBeVisible({
			timeout: 15_000,
		});
	});

	test('T-INIT-11: PWA manifest is served', async ({ page }) => {
		test.skip(
			process.env.E2E_TARGET !== 'preview',
			'PWA manifest not served by Vite dev server (set E2E_TARGET=preview)',
		);

		await injectMockWallet(page);
		const response = await page.goto('/manifest.webmanifest');
		expect(response?.status()).toBe(200);

		const manifest = await response?.json();
		expect(manifest).toMatchObject({
			name: expect.stringContaining('SenseAI'),
			id: 'senseai.tradable.app',
		});
	});

	test('T-INIT-12: Favicon is served', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/');

		const faviconLink = page.locator('link[rel*="icon"]').first();
		const href = await faviconLink.getAttribute('href');
		expect(href).toBeTruthy();
	});

	test('T-INIT-13: Critical CSS loads (body has background color)', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/');
		await page.waitForLoadState('domcontentloaded');

		const bgColor = await page.evaluate(
			() => window.getComputedStyle(document.body).backgroundColor,
		);
		expect(bgColor).not.toBe('rgba(0, 0, 0, 0)');
	});
});

test.describe('A lazy chunk that fails to load (T-INIT)', () => {
	// A service worker would answer the chunk from its precache, past the routes set here.
	test.use({ serviceWorkers: 'block' });

	const LAZY_CHUNK = '**/assets/PrivacyPolicyPage-*.js';
	const BUILD_CHECK = (url: URL) => url.search === '?build-check';
	const ANOTHER_BUILD_PAGE =
		'<!doctype html><html lang="en"><body><div id="root"></div>' +
		'<script type="module" crossorigin src="/assets/index-anotherBuild.js"></script></body></html>';
	// How long a reload that should not happen is given to happen.
	const NO_RELOAD_SETTLE_MS = 1_500;
	// A full load of the hosted bundle, which has taken over 20 s on a run day.
	const RELOAD_BUDGET_MS = 60_000;

	/** Opens the lazy route inside the page, as a link would, with no document load. */
	const openLazyRoute = (page: Page) =>
		page.evaluate(() => {
			window.history.pushState({}, '', '/privacy-policy');
			window.dispatchEvent(new window.PopStateEvent('popstate'));
		});

	async function openBuiltApp(page: Page) {
		await injectMockWallet(page);
		await page.goto('/auth');
		await waitForAppShell(page);
		const isBuilt = await page.evaluate(
			() => document.querySelector('script[type="module"][src^="/assets/"]') !== null,
		);
		test.skip(
			!isBuilt,
			'Skipped: the dev server loads modules one by one and raises no preload error',
		);
	}

	/** A value on `window` that only a new document removes: a reload, at the moment it starts. */
	const markDocument = (page: Page) =>
		page.evaluate(() => {
			(window as unknown as { keptSinceTheChunkFailed?: boolean }).keptSinceTheChunkFailed = true;
		});
	const isSameDocument = (page: Page) =>
		page
			.evaluate(
				() =>
					(window as unknown as { keptSinceTheChunkFailed?: boolean }).keptSinceTheChunkFailed ===
					true,
			)
			// A document being replaced has no context to answer in: that is a reload too.
			.catch(() => false);

	test('T-INIT-14: a chunk that fails while the build is current does not reload the page', async ({
		page,
	}) => {
		await openBuiltApp(page);
		await markDocument(page);
		await page.route(LAZY_CHUNK, route => route.abort('connectionclosed'));
		const buildChecked = page.waitForResponse(response => BUILD_CHECK(new URL(response.url())));

		await openLazyRoute(page);

		// The decision is made once the check's body has been read, so wait for the body.
		const check = await buildChecked;
		expect(check.ok()).toBe(true);
		expect(check.fromServiceWorker()).toBe(false);
		await check.finished();
		await expect(page.getByRole('heading', { name: /something went wrong/i })).toBeVisible();
		await page.waitForTimeout(NO_RELOAD_SETTLE_MS);
		expect(await isSameDocument(page)).toBe(true);
		await expect(page).toHaveURL(/\/privacy-policy$/);
	});

	test('T-INIT-15: a chunk that is gone because the host serves another build reloads the page once', async ({
		page,
	}) => {
		await openBuiltApp(page);
		await markDocument(page);
		let documentLoads = 0;
		page.on('request', request => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
				documentLoads += 1;
			}
		});
		let chunkRequests = 0;
		await page.route(LAZY_CHUNK, route => {
			chunkRequests += 1;
			return chunkRequests === 1 ? route.abort('connectionclosed') : route.continue();
		});
		await page.route(BUILD_CHECK, route =>
			route.fulfill({ contentType: 'text/html', body: ANOTHER_BUILD_PAGE }),
		);

		await openLazyRoute(page);

		// The reload is a full load of the hosted bundle, so it gets a page load's budget.
		await expect.poll(() => isSameDocument(page), { timeout: RELOAD_BUDGET_MS }).toBe(false);
		await expect(page.getByRole('link', { name: 'Return to App' })).toBeVisible({
			timeout: RELOAD_BUDGET_MS,
		});
		await expect(page).toHaveURL(/\/privacy-policy$/);
		expect(chunkRequests).toBe(2);
		expect(documentLoads).toBe(1);
	});
});

test.describe('Routing and access control (T-AUTH)', () => {
	test('T-AUTH-01: Unauthenticated access to / redirects to /auth', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/');
		await expect(page).toHaveURL(/\/auth/, { timeout: 10_000 });
	});

	test('T-AUTH-01b: Unauthenticated access to /chat redirects to /auth', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/chat');
		await expect(page).toHaveURL(/\/auth/, { timeout: 10_000 });
	});

	test('T-AUTH-01c: Unauthenticated access to /history redirects to /auth', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/history');
		await expect(page).toHaveURL(/\/auth/, { timeout: 10_000 });
	});

	test('T-AUTH-02: Auth page renders the ThirdWeb ConnectButton', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/auth');
		await expect(page.getByRole('button').filter({ hasText: /connect wallet/i })).toBeVisible({
			timeout: 10_000,
		});
	});

	test('T-AUTH-02b: Auth page renders the SenseAI logo', async ({ page }) => {
		await injectMockWallet(page);
		await page.goto('/auth');
		await expect(page.locator('img[alt*="SenseAI"]').first()).toBeVisible({ timeout: 10_000 });
	});
});
