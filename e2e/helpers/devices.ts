import { type Browser, type BrowserContext, type Page } from '@playwright/test';
import { privateKeyToAccount } from 'viem/accounts';

import { CHAIN } from './chain';
import { type HardhatAccount } from './hardhat';
import { E2E_LOCALE } from './locale';
import { buildMockWalletScript } from '../fixtures/mock-wallet';
import { AuthPage } from '../pages/AuthPage';
import { ChatPage } from '../pages/ChatPage';
import { DashboardPage } from '../pages/DashboardPage';
import { HistoryPage } from '../pages/HistoryPage';
import { PlanModal } from '../pages/PlanModal';
import { exposeSigningBindings } from '../testnet/bindings';

/** A connected "device": a fresh BrowserContext (its own empty IndexedDB) with every POM bound to
 *  its page. Used by the multi-device / live-sync specs to run two independent browsers concurrently. */
export interface Device {
	page: Page;
	chat: ChatPage;
	history: HistoryPage;
	dashboard: DashboardPage;
	planModal: PlanModal;
}

/** A BrowserContext whose mock wallet impersonates `account`, with personal_sign
 *  bridged to a Node-side signer. Derived fresh-pool accounts (indices ≥ 20) are
 *  unknown to the node and hardhat_impersonateAccount covers TRANSACTIONS only —
 *  without the bridge, session-key derivation dies at "Enable End-to-End
 *  Encryption". Single source of truth for wallet-context creation (used by the
 *  freshContext fixture and openDevice). */
export async function createWalletContext(
	browser: Browser,
	account: HardhatAccount,
	options: Parameters<Browser['newContext']>[0] = {},
): Promise<BrowserContext> {
	// The config's locale is given here as well, so a context opened from `browser` reads amounts
	// the same way as the fixture's page whatever the host's locale (a caller may still override).
	const context = await browser.newContext({ locale: E2E_LOCALE, ...options });
	if (CHAIN === 'testnet') {
		// Reads, signatures AND transactions cross into Node — see testnet/bindings.ts.
		await exposeSigningBindings(context, {
			address: account.address,
			privateKey: account.privateKey as `0x${string}`,
		});
	} else {
		const signer = privateKeyToAccount(account.privateKey as `0x${string}`);
		await context.exposeBinding('__mockPersonalSign', async (_source, message: string) =>
			signer.signMessage({ message: { raw: message as `0x${string}` } }),
		);
	}
	await context.addInitScript(buildMockWalletScript(account));
	return context;
}

export interface OpenDeviceOptions {
	/**
	 * Runs on the device's context before its page first loads. The device connects and starts
	 * its first sync as it opens, so anything that must be in place for that sync (a route
	 * intercept that makes storage fail, for one) is set here.
	 */
	// eslint-disable-next-line no-unused-vars -- the name documents the type's parameter
	beforeFirstLoad?: (context: BrowserContext) => Promise<unknown>;
}

/**
 * Opens a brand-new "device" — a fresh BrowserContext (its own empty IndexedDB) whose mock wallet
 * impersonates `account`, then completes the real connect + session-key signature. Two devices on
 * the SAME account derive the SAME session key (the session message from
 * src/features/auth/sessionMessage.ts is one text per account, site and chain, and Hardhat signing
 * is deterministic), so device B can decrypt device A's data; two DIFFERENT accounts derive different
 * keys and query the subgraph under a different owner, so they stay isolated.
 *
 * The context is pushed onto `openContexts` so the caller's `afterEach` can close it even if the
 * test fails mid-body (no leaked worker-scoped BrowserContext).
 */
export async function openDevice(
	browser: Browser,
	account: HardhatAccount,
	openContexts: BrowserContext[],
	{ beforeFirstLoad }: OpenDeviceOptions = {},
): Promise<Device> {
	const context = await createWalletContext(browser, account);
	openContexts.push(context);
	await beforeFirstLoad?.(context);
	const page = await context.newPage();
	await page.goto('/');
	await new AuthPage(page).connectAndSign();
	return {
		page,
		chat: new ChatPage(page),
		history: new HistoryPage(page),
		dashboard: new DashboardPage(page),
		planModal: new PlanModal(page),
	};
}

/** Extracts the leading numeric amount from a displayed "<n> <symbol>" string (e.g. "12.5 <symbol>" → 12.5). */
export function parseTokenAmount(text: string): number {
	const match = text.replace(/,/g, '').match(/\d+(\.\d+)?/);
	return match ? Number(match[0]) : NaN;
}
