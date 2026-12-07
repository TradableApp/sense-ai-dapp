import { REFUND_TIMEOUT_MS } from '@/lib/constants';
import { REFUND_UNLOCK_MARGIN_MS } from '@/lib/refund';

import { expect, test } from '../fixtures';
import { BUDGET, RESILIENCE_BUDGET } from '../helpers/budgets';
import {
	CHAIN,
	isTransientRpcError,
	LIVE_STACK,
	LIVE_STACK_SKIP_REASON,
	sendFrom,
} from '../helpers/chain';
import { ESCROW_ADDRESS, fundAndActivatePlan, TOKEN_ADDRESS } from '../helpers/contracts';
import {
	getActivities,
	getPromptRequests,
	type IndexedPromptRequest,
	waitForGraph,
} from '../helpers/graph';
import { getFeeTokenBalance } from '../helpers/hardhat';
import {
	claimUntilSettled,
	evidenceDirFrom,
	oracleDownSkipReason,
	processRefundCalldata,
	readThroughOutage,
	refundReadiness,
	waitForChainTime,
	writeResilienceEvidence,
} from '../helpers/resilience';
import {
	blockTimestampS,
	getPaymentRecords,
	latestChainTimeS,
	type PaymentRecord,
	pendingEscrowCount,
	receiptOf,
	refundProofFromReceipt,
	refundTimeoutSeconds,
	registeredSecrets,
	sleepMs,
	waitForNoPendingEscrow,
} from '../helpers/resilience-chain';
import { DashboardPage } from '../pages/DashboardPage';

/** How long a dropped connection is waited out on a read made after the refund hour: well
 *  inside the 15 minutes the test's timeout leaves past the hour. */
const OUTAGE_ALLOWANCE_MS = 5 * 60_000;
/** Clicks of the refund button made at most, and script claims after them. */
const REFUND_CLICKS = 3;
const REFUND_SCRIPT_CLAIMS = 2;

// R-REFUND-01 — the real 1 h timeout refund through the dApp's own button (testnet-resilience).
//
// Precondition: the oracle is DOWN, so the prompt is never answered and its escrow stays pending.
// The runner declares that with E2E_RESILIENCE_ORACLE_DOWN=1; without it the check is skipped.
//
// The dApp refund button needs two gates open: the contract's (chain time >= createdAt + 1 h) and
// the dApp's (wall clock > createdAt + REFUND_TIMEOUT_MS + REFUND_UNLOCK_MARGIN_MS). Both are
// waited out for real, gently, with the page left open so the dashboard's own clock flips the
// button on.
//
// Fallback: if the UI path fails after the hour, processRefund is sent Node-side so the window is
// not lost, and the path is recorded as `script-fallback`. The chain assertions still run, and the
// final assertion fails the test, because a fallback is a finding about the UI.
type RefundPath = 'ui' | 'script-fallback';

const SKIP_TESTNET_ONLY =
	'Skipped: resilience specs run only on testnet (testnet-resilience project)';
const isPending = (r: IndexedPromptRequest): boolean =>
	!r.isAnswered && !r.isCancelled && !r.isRefunded;

test.describe('Resilience — real 1 h refund through the dApp (R-REFUND-01)', () => {
	const oracleSkip = oracleDownSkipReason(process.env);
	test.skip(!LIVE_STACK, LIVE_STACK_SKIP_REASON);
	test.skip(CHAIN !== 'testnet', SKIP_TESTNET_ONLY);
	test.skip(!TOKEN_ADDRESS || !ESCROW_ADDRESS, 'Skipped: contract addresses not set');
	test.skip(oracleSkip !== undefined, oracleSkip ?? '');

	test.beforeEach(async ({ freshUserAccount }) => {
		await fundAndActivatePlan(freshUserAccount.address);
	});

	test('R-REFUND-01: the stuck prompt is refunded by the dApp button after the timeout', async ({
		freshChatPage,
		freshPage,
		freshUserAccount,
	}) => {
		test.setTimeout(RESILIENCE_BUDGET.refundTestTimeoutMs);
		const owner = freshUserAccount.address;
		const dashboard = new DashboardPage(freshPage);
		const evidence: Record<string, unknown> = {
			check: 'R-REFUND-01',
			chain: CHAIN,
			account: owner,
		};
		let refundPath: RefundPath | undefined;

		try {
			// 1. Record the balance before the prompt; the window is read from the contract.
			const balanceBefore = await getFeeTokenBalance(TOKEN_ADDRESS, owner);
			const refundTimeoutS = await refundTimeoutSeconds(ESCROW_ADDRESS);
			evidence.tokenBalance = { beforePrompt: balanceBefore };
			evidence.refundTimeoutS = refundTimeoutS;

			// 2. Submit a prompt the oracle will not answer, and confirm the escrow is pending.
			await freshChatPage.goto();
			await freshChatPage.sendPrompt('R-REFUND-01 prompt the oracle will not answer');
			await expect(freshChatPage.cancelButton).toBeVisible({ timeout: BUDGET.ownMessageVisibleMs });

			const payments = await waitForGraph(
				() => getPaymentRecords(owner),
				records => records.some(r => r.status === 'PENDING'),
				{ label: 'pending Payment indexed', timeoutMs: RESILIENCE_BUDGET.indexWaitMs },
			);
			const payment = payments.find((r: PaymentRecord) => r.status === 'PENDING')!;
			const escrowId = BigInt(payment.id);
			const promptReceipt = await receiptOf(payment.txHash);
			const createdAtS = await blockTimestampS(promptReceipt.blockNumber);
			evidence.prompt = {
				txHash: payment.txHash,
				blockNumber: promptReceipt.blockNumber,
				blockTimestampS: createdAtS,
				escrowId,
			};

			const stuckRequests = await waitForGraph(
				() => getPromptRequests(owner),
				requests => requests.some(isPending),
				{ label: 'pending PromptRequest', timeoutMs: RESILIENCE_BUDGET.indexWaitMs },
			);
			const stuck = stuckRequests.find(isPending)!;
			// PromptRequest.id is the answerMessageId (see IndexedPromptRequest in graph.ts); the
			// script fallback passes it to processRefund.
			const answerMessageId = BigInt(stuck.id);
			evidence.promptRequest = { answerMessageId };
			expect(
				await pendingEscrowCount(ESCROW_ADDRESS, owner),
				'escrow pending on chain',
			).toBeGreaterThan(0n);

			// 3. The dashboard raises the stuck-request panel and shows the wait, not the button.
			await dashboard.goto();
			await expect(dashboard.actionRequiredPanel).toBeVisible({
				timeout: RESILIENCE_BUDGET.indexWaitMs,
			});
			await expect(dashboard.stuckRequestRow.first()).toBeVisible();
			await expect(dashboard.refundWaitLabel.first()).toBeVisible();
			await expect(dashboard.refundButton).toHaveCount(0);

			// 4. Wait for the contract's gate (chain time), then the dApp's gate (wall clock).
			const chainTargetS = createdAtS + Number(refundTimeoutS);
			await waitForChainTime({
				targetS: chainTargetS,
				readChainTimeS: latestChainTimeS,
				sleep: sleepMs,
				now: Date.now,
				isTransient: isTransientRpcError,
				pollMs: RESILIENCE_BUDGET.refundPollMs,
				timeoutMs: RESILIENCE_BUDGET.refundTestTimeoutMs,
			});
			// The hour cannot be had again, so a read after it waits out a dropped connection.
			const chainTimeNow = () =>
				readThroughOutage({
					read: latestChainTimeS,
					isTransient: isTransientRpcError,
					sleep: sleepMs,
					now: Date.now,
					pollMs: RESILIENCE_BUDGET.refundPollMs,
					timeoutMs: OUTAGE_ALLOWANCE_MS,
				});
			let readiness = refundReadiness({
				chainTimeS: await chainTimeNow(),
				createdAtS,
				refundTimeoutS: Number(refundTimeoutS),
				nowMs: Date.now(),
				uiTimeoutMs: REFUND_TIMEOUT_MS,
				uiMarginMs: REFUND_UNLOCK_MARGIN_MS,
			});
			while (!readiness.uiReady) {
				await sleepMs(RESILIENCE_BUDGET.refundPollMs);
				readiness = refundReadiness({
					chainTimeS: await chainTimeNow(),
					createdAtS,
					refundTimeoutS: Number(refundTimeoutS),
					nowMs: Date.now(),
					uiTimeoutMs: REFUND_TIMEOUT_MS,
					uiMarginMs: REFUND_UNLOCK_MARGIN_MS,
				});
			}
			evidence.readyAt = {
				chainTimeS: await chainTimeNow(),
				wallClockMs: Date.now(),
				...readiness,
			};

			// 5. Click the dApp's refund button. The page refetches on its own; it is not reloaded
			// unless the button is gone (a refetch that failed while the connection was down shows
			// the page's error state). A click whose request is lost leaves the escrow pending and
			// is made again, as a user would. The chain says whether a click settled it: this
			// account has exactly one escrow, so "none pending" means settled, and it is read
			// before every claim, so a slow claim is never made twice.
			const buttonShown = await dashboard.refundButton
				.first()
				.waitFor({ state: 'visible', timeout: RESILIENCE_BUDGET.refundUiGraceMs })
				.then(
					() => true,
					() => false,
				);
			const settledBy = (timeoutMs: number): Promise<boolean> =>
				readThroughOutage({
					read: () =>
						waitForNoPendingEscrow({
							escrow: ESCROW_ADDRESS,
							user: owner,
							timeoutMs,
							pollMs: RESILIENCE_BUDGET.refundPollMs,
						}),
					isTransient: isTransientRpcError,
					sleep: sleepMs,
					now: Date.now,
					pollMs: RESILIENCE_BUDGET.refundPollMs,
					timeoutMs: OUTAGE_ALLOWANCE_MS,
				});
			const uiClaim = buttonShown
				? await claimUntilSettled({
						maxAttempts: REFUND_CLICKS,
						isSettledNow: () => settledBy(0),
						attempt: async () => {
							if (!(await dashboard.refundButton.first().isVisible())) await dashboard.goto();
							await dashboard.refundButton
								.first()
								.click({ timeout: RESILIENCE_BUDGET.refundClickGraceMs });
						},
						isSettledAfterAttempt: () => settledBy(RESILIENCE_BUDGET.refundClickGraceMs),
				  })
				: { settled: false, attempts: 0, failures: [] };
			// The page must show it too: the row leaves once the refund is on chain. The plan card
			// has to be there, since a dashboard in its error state lists no row either.
			let rowCleared = false;
			if (uiClaim.settled) {
				if (!(await dashboard.planStatusCard.isVisible())) await dashboard.goto();
				rowCleared = await expect(dashboard.stuckRequestRow)
					.toHaveCount(0, { timeout: RESILIENCE_BUDGET.refundClickGraceMs })
					.then(
						() => dashboard.planStatusCard.isVisible(),
						() => false,
					);
			}
			evidence.uiPath = {
				buttonShown,
				clicks: uiClaim.attempts,
				clickFailures: uiClaim.failures,
				settledOnChain: uiClaim.settled,
				rowClearedAfterClick: rowCleared,
			};

			// 6. If the UI path did not settle the escrow, send the claim Node-side so the window
			// is not lost.
			let { settled } = uiClaim;
			let scriptClaims = 0;
			// Every script claim that was mined, in order: the one that settled is named by the
			// subgraph further down, and may be none of these (a claim that threw after it was sent).
			const scriptClaimTxHashes: string[] = [];
			if (!settled) {
				const scriptClaim = await claimUntilSettled({
					maxAttempts: REFUND_SCRIPT_CLAIMS,
					isSettledNow: () => settledBy(0),
					attempt: async () => {
						scriptClaimTxHashes.push(
							await sendFrom({
								from: owner,
								to: ESCROW_ADDRESS,
								data: processRefundCalldata(answerMessageId),
							}),
						);
					},
					isSettledAfterAttempt: () => settledBy(RESILIENCE_BUDGET.refundClickGraceMs),
				});
				scriptClaims = scriptClaim.attempts;
				// Names only: a message can carry an RPC URL.
				evidence.fallbackRefund = {
					attempts: scriptClaim.attempts,
					failures: scriptClaim.failures,
					txHashes: scriptClaimTxHashes,
				};
				settled = scriptClaim.settled;
			}
			if (!settled) throw new Error('the escrow is still pending after the refund attempts');
			// Only with no script claim attempted is the refund on chain certainly the dApp's: a
			// script claim that threw may still have reached the node and be the one that settled.
			refundPath = scriptClaims > 0 ? 'script-fallback' : 'ui';

			// The subgraph names the refund transaction; its receipt proves it. No block-range
			// log query: the prompt-to-refund window is far beyond a provider's log-query cap.
			// Only a REFUND indexed after this prompt: an older one would name another escrow's tx.
			const isRefundActivity = (a: { type: string; timestamp: string }): boolean =>
				a.type === 'REFUND' && Number(a.timestamp) >= createdAtS;
			const activities = await waitForGraph(
				() => getActivities(owner),
				acts => acts.some(isRefundActivity),
				{ label: 'REFUND activity', timeoutMs: RESILIENCE_BUDGET.indexWaitMs },
			);
			const refundActivity = activities.find(isRefundActivity)!;
			const refundProof = await refundProofFromReceipt(
				refundActivity.transactionHash,
				ESCROW_ADDRESS,
				escrowId,
			);
			if (!refundProof) {
				throw new Error(
					'the indexed REFUND transaction has no PaymentRefunded log for this escrow',
				);
			}
			evidence.refund = {
				path: refundPath,
				txHash: refundProof.transactionHash,
				blockNumber: refundProof.blockNumber,
				blockTimestampS: await blockTimestampS(refundProof.blockNumber),
			};
			evidence.activity = refundActivity;

			// 7. Chain state after the refund.
			expect(
				await pendingEscrowCount(ESCROW_ADDRESS, owner),
				'no pending escrow after refund',
			).toBe(0n);
			const balanceAfter = await getFeeTokenBalance(TOKEN_ADDRESS, owner);
			evidence.tokenBalance = { ...(evidence.tokenBalance as object), afterRefund: balanceAfter };
			expect(balanceAfter, 'token balance restored to the pre-prompt value').toBe(balanceBefore);

			// 8. Indexed state: Payment and PromptRequest (the REFUND activity is proven in step 6).
			const refundedPayment = await waitForGraph(
				() => getPaymentRecords(owner),
				records => records.some(r => r.id === payment.id && r.status === 'REFUNDED'),
				{ label: 'Payment.status REFUNDED', timeoutMs: RESILIENCE_BUDGET.indexWaitMs },
			);
			expect(refundedPayment.find(r => r.id === payment.id)?.status).toBe('REFUNDED');
			const refundedRequest = await waitForGraph(
				() => getPromptRequests(owner),
				requests => requests.some(r => r.id === stuck.id && r.isRefunded),
				{ label: 'PromptRequest.isRefunded', timeoutMs: RESILIENCE_BUDGET.indexWaitMs },
			);
			expect(refundedRequest.find(r => r.id === stuck.id)?.isRefunded).toBe(true);

			// 9. The UI path is the claim under test. A fallback is recorded and fails it here,
			// after every chain assertion above has already passed.
			expect(
				refundPath,
				'R-REFUND-01 UI path: the dApp refund button must refund without the script fallback',
			).toBe('ui');
			expect(
				rowCleared,
				'the stuck-request row leaves the dashboard once the refund is on chain',
			).toBe(true);
		} finally {
			writeResilienceEvidence({
				dir: evidenceDirFrom(process.env),
				name: 'refund',
				evidence: { ...evidence, refundPath },
				secrets: registeredSecrets(),
			});
		}
	});
});
