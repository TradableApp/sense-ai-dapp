import { type BrowserContext } from '@playwright/test';

import { expect, test } from '../fixtures';
import { LIVE_STACK } from '../helpers/chain';
import { ESCROW_ADDRESS, fundAndActivatePlan, TOKEN_ADDRESS } from '../helpers/contracts';
import { createWalletContext, openDevice, parseTokenAmount } from '../helpers/devices';
import {
	amountBeforeSymbol,
	CHAIN_READ_SETTLE_MS,
	shownAtPrecision,
	tokensFromBaseUnits,
	zeroFees,
} from '../helpers/feeAmounts';
import { feeToken } from '../helpers/feeToken';
import { freshAccountPool } from '../helpers/fresh-account';
import {
	getConversation,
	getConversations,
	getPromptRequests,
	waitForGraph,
} from '../helpers/graph';
import {
	fundFeeToken,
	getEscrowFees,
	getFeeTokenBalance,
	getFeeTokenDecimals,
	getSpendingLimit,
} from '../helpers/hardhat';
import { AuthPage } from '../pages/AuthPage';
import { ChatPage } from '../pages/ChatPage';
import { HistoryPage } from '../pages/HistoryPage';

declare global {
	// eslint-disable-next-line no-unused-vars
	interface Window {
		// Injected by the mock wallet (e2e only) to simulate switching the active account.
		__mockWalletSwitchAccount: (_address: string) => void;
	}
}

// Whole tokens credited in T-MULTI-06, scaled by the decimals the token reports.
const FAUCET_CREDIT_TOKENS = 50;
// Places the dashboard keeps for the plan's spent amount: Intl.NumberFormat's default maximum.
const SPENT_SHOWN_PLACES = 3;
// Places the plan dialog's "You have <X>" hint writes the balance with (toFixed(2)).
const BALANCE_HINT_PLACES = 2;
const SKIP_REASON =
	'Skipped: requires Hardhat node + oracle + Graph node for the answer round-trip (set E2E_LOCAL_SERVICES=1)';

// Every context opened in a test (via openDevice or directly) is registered here and closed in
// afterEach — so a mid-test assertion failure can't leak a worker-scoped BrowserContext.
const openContexts: BrowserContext[] = [];

// Multi-device / multi-wallet (audit Area 7). Two BrowserContexts (separate IndexedDB stores) prove
// that the dApp's subgraph→IndexedDB sync is the real source of truth: a second device with the
// same wallet hydrates the first device's conversations from chain (and decrypts them with the
// shared session key), while a different wallet sees nothing. Serial; fresh stack per run.
test.describe('Multi-device sync & wallet isolation (T-MULTI)', () => {
	test.skip(!LIVE_STACK, SKIP_REASON);
	test.skip(!TOKEN_ADDRESS || !ESCROW_ADDRESS, 'Skipped: contract addresses not set');

	// Close every context opened during the test — even if it failed mid-body — so worker-scoped
	// contexts never accumulate.
	// Fresh accounts claimed in the body go back to the treasury here, after the contexts are
	// closed — an unreleased account is real ETH and fee tokens on testnet.
	const accounts = freshAccountPool();
	test.afterEach(async () => {
		await Promise.all(openContexts.splice(0).map(c => c.close().catch(() => {})));
		await accounts.releaseAll();
	});

	test("T-MULTI-01: a second device with the same wallet syncs the first device's conversation", async ({
		browser,
	}) => {
		const account = await accounts.claim();
		await fundAndActivatePlan(account.address);

		// Device A creates a conversation (a unique marker so we can identify it on device B).
		const marker = 'Quokkawump cross-device marker';
		const deviceA = await openDevice(browser, account, openContexts);
		await deviceA.chat.goto();
		await deviceA.chat.sendPromptAndWaitForResponse(marker);

		// It indexed on-chain (the subgraph is the source device B will sync from).
		await waitForGraph(
			() => getConversations(account.address),
			convs => convs.length === 1,
			{ label: 'conversation indexed' },
		);

		// Device B — a pristine context (empty IndexedDB) on the SAME wallet — never saw this
		// conversation locally. Opening /history triggers the subgraph→IndexedDB sync.
		const deviceB = await openDevice(browser, account, openContexts);
		await deviceB.history.goto();

		// B surfaces A's conversation (sync from chain) AND its title carries the marker — proving
		// B decrypted it with the session key it independently re-derived from the same wallet.
		await deviceB.history.assertConversationCount(1, { timeout: 30_000 });
		await expect(deviceB.history.conversationItems.first()).toContainText(marker, {
			timeout: 15_000,
		});

		// Opening it renders the decrypted prompt content on device B.
		await deviceB.history.clickConversation(0);
		await expect(deviceB.chat.userMessages.first()).toContainText(marker, { timeout: 15_000 });
	});

	test("T-MULTI-02 / T-SEC-07: a different wallet sees none of the first wallet's history", async ({
		browser,
	}) => {
		// Wallet A creates a conversation.
		const accountA = await accounts.claim();
		await fundAndActivatePlan(accountA.address);
		const deviceA = await openDevice(browser, accountA, openContexts);
		await deviceA.chat.goto();
		await deviceA.chat.sendPromptAndWaitForResponse('Wallet A exclusive message');
		await waitForGraph(
			() => getConversations(accountA.address),
			convs => convs.length === 1,
			{ label: "wallet A's conversation indexed" },
		);

		// Wallet B (a different account, no plan needed to view history) connects fresh.
		const accountB = await accounts.claim();
		const deviceB = await openDevice(browser, accountB, openContexts);
		await deviceB.history.goto();

		// B's history is empty — the owner-scoped sync never surfaces wallet A's data, and B's
		// distinct session key could not decrypt it anyway. Confirm at the subgraph layer too.
		await deviceB.history.assertEmpty();
		expect(await getConversations(accountB.address)).toHaveLength(0);
	});

	// NOTE: an already-open device only re-syncs on its 5-min poll (useConversations
	// refetchInterval/staleTime), so cross-device CONVERGENCE is verified deterministically by
	// opening a FRESH device after the change is indexed — a fresh mount runs the sync (the
	// useConversations queryFn calls syncWithRemote before reading IndexedDB).

	test('T-MULTI-03: a freshly-opened device syncs multiple conversations and a remote rename', async ({
		browser,
	}) => {
		const account = await accounts.claim();
		await fundAndActivatePlan(account.address);

		// Device A creates two conversations.
		const deviceA = await openDevice(browser, account, openContexts);
		await deviceA.chat.goto();
		await deviceA.chat.sendPromptAndWaitForResponse('Alpha conversation on device A');
		await deviceA.chat.startNewConversation();
		await deviceA.chat.sendPromptAndWaitForResponse('Beta conversation on device A');
		const convs = await waitForGraph(
			() => getConversations(account.address),
			c => c.length === 2,
			{ label: 'two conversations indexed' },
		);

		// A renames the most recent (index 0, newest-first); wait for the new metadata CID to index
		// so device B only syncs once the renamed title is actually retrievable.
		const renamedConvId = convs[0].id;
		const before = await getConversation(renamedConvId);
		await deviceA.history.goto();
		await deviceA.history.renameConversation(0, 'Renamed on device A');
		await waitForGraph(
			() => getConversation(renamedConvId),
			c => c !== null && c.conversationMetadataCID !== before?.conversationMetadataCID,
			{ label: 'rename metadata indexed' },
		);

		// A fresh device B (empty cache → syncs on first mount) sees BOTH conversations + the rename.
		const deviceB = await openDevice(browser, account, openContexts);
		await deviceB.history.goto();
		await deviceB.history.assertConversationCount(2, { timeout: 30_000 });
		await expect(deviceB.history.conversationItems.first()).toContainText('Renamed on device A', {
			timeout: 15_000,
		});
	});

	test('T-MULTI-04: a freshly-opened device reflects a conversation deleted on another device', async ({
		browser,
	}) => {
		const account = await accounts.claim();
		await fundAndActivatePlan(account.address);

		const deviceA = await openDevice(browser, account, openContexts);
		await deviceA.chat.goto();
		await deviceA.chat.sendPromptAndWaitForResponse('Gamma conversation to delete');
		const convs = await waitForGraph(
			() => getConversations(account.address),
			c => c.length === 1,
			{ label: 'conversation indexed' },
		);
		const convId = convs[0].id;
		const before = await getConversation(convId);

		// A deletes it — an on-chain metadata update carrying the deletion flag (the subgraph keeps
		// the Conversation entity; the deletion lives in the encrypted metadata — see Area 4).
		await deviceA.history.goto();
		await deviceA.history.deleteConversation(0);
		await waitForGraph(
			() => getConversation(convId),
			c => c !== null && c.conversationMetadataCID !== before?.conversationMetadataCID,
			{ label: 'delete metadata indexed' },
		);

		// A fresh device B syncs and HIDES the deleted conversation (it decrypts the deletion flag).
		const deviceB = await openDevice(browser, account, openContexts);
		await deviceB.history.goto();
		await expect(deviceB.history.searchInput).toBeVisible({ timeout: 30_000 });
		await deviceB.history.assertEmpty();
	});

	test('T-MULTI-05: two different wallets each see only their own conversations', async ({
		browser,
	}) => {
		const accountA = await accounts.claim();
		await fundAndActivatePlan(accountA.address);
		const accountB = await accounts.claim();
		await fundAndActivatePlan(accountB.address);

		const deviceA = await openDevice(browser, accountA, openContexts);
		await deviceA.chat.goto();
		await deviceA.chat.sendPromptAndWaitForResponse('Wallet A only alpha');
		await waitForGraph(
			() => getConversations(accountA.address),
			c => c.length === 1,
			{
				label: "wallet A's conversation indexed",
			},
		);

		const deviceB = await openDevice(browser, accountB, openContexts);
		await deviceB.chat.goto();
		await deviceB.chat.sendPromptAndWaitForResponse('Wallet B only bravo');
		await waitForGraph(
			() => getConversations(accountB.address),
			c => c.length === 1,
			{
				label: "wallet B's conversation indexed",
			},
		);

		// Each device sees exactly ITS OWN conversation and never the other wallet's.
		await deviceA.history.goto();
		await deviceA.history.assertConversationCount(1);
		await expect(deviceA.history.conversationItems.first()).toContainText('alpha');
		await expect(deviceA.page.getByText('bravo')).toHaveCount(0);

		await deviceB.history.goto();
		await deviceB.history.assertConversationCount(1);
		await expect(deviceB.history.conversationItems.first()).toContainText('bravo');
		await expect(deviceB.page.getByText('alpha')).toHaveCount(0);
	});

	test("T-MULTI-06: a shared wallet's balance and spent allowance are consistent on another device", async ({
		browser,
	}) => {
		const account = await accounts.claim();
		await fundAndActivatePlan(account.address); // funds + authorises PLAN_ALLOWANCE (100 tokens)
		const { promptFee } = await getEscrowFees(ESCROW_ADDRESS);
		// With a fee of zero, charged and not charged give the same balance.
		expect(zeroFees({ promptFee }), 'fees this check derives from, at zero').toEqual([]);
		const decimals = await getFeeTokenDecimals(TOKEN_ADDRESS);
		// +FAUCET_CREDIT_TOKENS whole tokens, at the decimals the token reports.
		const faucetCredit = BigInt(FAUCET_CREDIT_TOKENS) * 10n ** BigInt(decimals);
		const balanceBefore = await getFeeTokenBalance(TOKEN_ADDRESS, account.address);
		const spentBefore = (await getSpendingLimit(ESCROW_ADDRESS, account.address)).spentAmount;

		// Device A spends from the shared on-chain balance/allowance by sending a prompt.
		const deviceA = await openDevice(browser, account, openContexts);
		await deviceA.chat.goto();
		await deviceA.chat.sendPromptAndWaitForResponse('Device A spends from the shared wallet');
		await waitForGraph(
			() => getConversations(account.address),
			c => c.length === 1,
			{
				label: "device A's spend indexed",
			},
		);

		// The wallet is then credited more tokens (e.g. via the faucet/treasury).
		await fundFeeToken(TOKEN_ADDRESS, account.address, faucetCredit);

		// The single on-chain balance now reflects BOTH the spend and the credit: one answered prompt
		// (promptFee out, escrowed then paid on from the escrow) and one credit in, so
		// balanceBefore - promptFee + faucetCredit. Polled for that exact value: a public node can
		// answer from a block behind the credit it just confirmed.
		const onChainBalance = balanceBefore - promptFee + faucetCredit;
		await expect
			.poll(() => getFeeTokenBalance(TOKEN_ADDRESS, account.address), {
				timeout: CHAIN_READ_SETTLE_MS,
			})
			.toBe(onChainBalance);
		const onChainTokens = tokensFromBaseUnits(onChainBalance, decimals);
		// The plan was charged that one prompt: spentBefore + promptFee.
		const spentAfter = spentBefore + promptFee;
		await expect
			.poll(async () => (await getSpendingLimit(ESCROW_ADDRESS, account.address)).spentAmount, {
				timeout: CHAIN_READ_SETTLE_MS,
			})
			.toBe(spentAfter);

		// A fresh device B reads the SAME shared state.
		const deviceB = await openDevice(browser, account, openContexts);

		// The spent allowance is visible on B's dashboard (non-zero after A's prompt) — so B cannot
		// re-spend what A already spent against the single on-chain spending limit.
		await expect(deviceB.dashboard.spentValue).toBeVisible({ timeout: 30_000 });
		expect(
			parseTokenAmount((await deviceB.dashboard.spentValue.textContent()) ?? ''),
		).toBeGreaterThan(0);
		// The card shows spentAmount through Intl.NumberFormat, which keeps at most
		// SPENT_SHOWN_PLACES places: the amount shown is the chain's spentAfter at that precision.
		// Polled, as T-PLAN-04 does, so a refetch that lands after the first render is waited for.
		await expect
			.poll(
				async () =>
					shownAtPrecision(
						amountBeforeSymbol(
							(await deviceB.dashboard.spentValue.textContent()) ?? '',
							feeToken().symbol,
						),
						tokensFromBaseUnits(spentAfter, decimals),
						SPENT_SHOWN_PLACES,
					),
				{ timeout: CHAIN_READ_SETTLE_MS },
			)
			.toBe(true);

		// And B sees the credited wallet balance. The balance is surfaced in the plan modal's
		// insufficient-balance hint ("You have <X> <symbol> …"), which appears once the requested limit
		// exceeds the balance — so enter a deliberately huge limit to reveal it, then assert <X>
		// matches the on-chain truth (within the displayed 2-dp rounding).
		await deviceB.dashboard.managePlanButton.click();
		await expect(deviceB.planModal.modal).toBeVisible({ timeout: 10_000 });
		await deviceB.planModal.limitInput.fill('100000');
		const balanceHint = deviceB.planModal.modal.getByText(
			new RegExp(`you have [\\d.]+ ${feeToken().symbol}`, 'i'),
		);
		await expect(balanceHint).toBeVisible({ timeout: 15_000 });
		expect(
			Math.abs(parseTokenAmount((await balanceHint.textContent()) ?? '') - onChainTokens),
		).toBeLessThan(1);
		// The hint writes the balance with toFixed(BALANCE_HINT_PLACES): it is the chain's balance
		// at that precision, not merely within a token of it. Polled, as T-PLAN-04 does.
		await expect
			.poll(
				async () =>
					shownAtPrecision(
						amountBeforeSymbol((await balanceHint.textContent()) ?? '', feeToken().symbol),
						onChainTokens,
						BALANCE_HINT_PLACES,
					),
				{ timeout: CHAIN_READ_SETTLE_MS },
			)
			.toBe(true);
	});

	test('T-MULTI-07: switching wallets on the same device shows no data from the previous wallet', async ({
		browser,
	}) => {
		// The DApp fix for this isolation bug (SessionProvider re-derives the session when the
		// connected account changes) is in place and its decision logic is unit-tested in
		// src/features/auth/sessionDerivation.test.ts. The LIVE flow can't be driven here: ThirdWeb
		// v5's useActiveAccount does not adopt the mock wallet's `accountsChanged`, so the harness
		// can't simulate an in-wallet account switch while connected (a disconnect+reconnect would
		// exercise a different, already-working path). Un-fixme once the mock can drive a ThirdWeb
		// account switch (multi-account injected mock ThirdWeb adopts) — ClickUp 86d3ckacw.
		test.fixme(true, 'Harness: ThirdWeb v5 does not adopt the mock wallet accountsChanged');
		const accountA = await accounts.claim();
		await fundAndActivatePlan(accountA.address);
		const accountB = await accounts.claim();

		// Connect as wallet A on a SINGLE context, create a conversation, confirm it shows.
		const context = await createWalletContext(browser, accountA);
		openContexts.push(context); // closed in afterEach (even on failure)
		const page = await context.newPage();
		await page.goto('/');
		await new AuthPage(page).connectAndSign();
		const chat = new ChatPage(page);
		const history = new HistoryPage(page);
		await chat.goto();
		await chat.sendPromptAndWaitForResponse('Wallet A private message');
		await history.goto();
		await history.assertConversationCount(1);

		// The user switches to wallet B in the same wallet/device (accountsChanged). SessionProvider
		// re-derives the session for B automatically (the mock signs via Hardhat) and re-scopes the
		// owner-keyed queries, so B's history shows ONLY B's (empty) data — never wallet A's.
		await page.evaluate(addr => window.__mockWalletSwitchAccount(addr), accountB.address);

		await history.goto();
		await expect(history.searchInput).toBeVisible({ timeout: 30_000 });
		await history.assertEmpty();
		await expect(page.getByText('Wallet A private message')).toHaveCount(0);
	});

	// Area 13 — cross-device recovery of an IN-FLIGHT (unanswered) prompt. When a prompt is submitted
	// but not yet answered, the subgraph holds a PromptRequest (isAnswered:false) but no answer Message
	// and (for a follow-up) no new Conversation. syncService reconstructs that unanswered request as a
	// status:'pending' user message from its decrypted on-chain payload (syncService.ts ~446) — so a
	// fresh device of the same wallet recovers the in-flight prompt rather than losing it.
	//
	// SCOPE NOTE: this asserts the prompt itself is recovered + visible. It deliberately does NOT assert
	// a pending-answer "Thinking…" indicator on the fresh device — that placeholder is an optimistic
	// artifact of the SENDING device only (isAiThinking needs an assistant message with content===null,
	// Chat.tsx:572), so a fresh device shows the recovered prompt with no "awaiting answer" cue. That
	// missing cross-device pending indicator is a minor by-design UX gap (tracked alongside the
	// realtime/multi-device freshness work, CU-86d3dvxdy / ADR-0005), not a data-loss bug.
	test('T-RECOVER-01: a fresh device recovers an in-flight (unanswered) prompt from the subgraph', async ({
		browser,
	}) => {
		const account = await accounts.claim();
		await fundAndActivatePlan(account.address);

		// Device A: first an ANSWERED prompt so the Conversation entity exists (ConversationAdded fires
		// only on the first answer — a never-answered first prompt would have no Conversation to sync),
		// then a follow-up the oracle never answers (__E2E_DROP__) → a PENDING PromptRequest.
		const answeredMarker = 'Quokkawump answered base prompt';
		const pendingMarker = 'Zephyrium in-flight follow-up prompt';
		const deviceA = await openDevice(browser, account, openContexts);
		await deviceA.chat.goto();
		await deviceA.chat.sendPromptAndWaitForResponse(answeredMarker);
		await deviceA.chat.sendDroppedPrompt(pendingMarker);

		// Both must be indexed before device B syncs, and they're independent (the conversation comes
		// from the answered first prompt; the unanswered request from the dropped follow-up), so wait in
		// parallel — worst case stays ~60s instead of 120s, well inside the 180s project timeout. The
		// pending wait keys on the SAME entity the recovery itself reads: an unanswered, non-cancelled/
		// refunded PromptRequest (syncService rebuilds exactly these into pending user messages), so the
		// precondition matches the mechanism under test rather than a proxy `payments` row.
		await Promise.all([
			waitForGraph(
				() => getConversations(account.address),
				convs => convs.length === 1,
				{ label: 'conversation indexed' },
			),
			waitForGraph(
				() => getPromptRequests(account.address),
				reqs => reqs.some(r => !r.isAnswered && !r.isCancelled && !r.isRefunded),
				{ label: 'in-flight (unanswered) prompt request indexed' },
			),
		]);

		// Fresh device B (empty IndexedDB, same wallet) syncs from chain and opens the conversation.
		const deviceB = await openDevice(browser, account, openContexts);
		await deviceB.history.goto();
		await deviceB.history.assertConversationCount(1, { timeout: 30_000 });
		await deviceB.history.clickConversation(0);

		// B recovered BOTH the answered exchange AND the in-flight follow-up prompt — the latter rebuilt
		// from the unanswered PromptRequest (decrypted with the shared session key), so an in-flight
		// prompt is never lost when the user moves to another device.
		await expect(deviceB.chat.userMessages.filter({ hasText: answeredMarker })).toHaveCount(1, {
			timeout: 15_000,
		});
		await expect(deviceB.chat.userMessages.filter({ hasText: pendingMarker })).toHaveCount(1, {
			timeout: 15_000,
		});
	});
});
