import { expect, test } from '../fixtures';
import { advanceTime, LIVE_STACK } from '../helpers/chain';
import { ESCROW_ADDRESS, fundAndActivatePlan, TOKEN_ADDRESS } from '../helpers/contracts';
import { cancellationCharge, CHAIN_READ_SETTLE_MS, zeroFees } from '../helpers/feeAmounts';
import { getPromptRequests, waitForGraph } from '../helpers/graph';
import {
	type EscrowEntry,
	getAllowance,
	getEscrowEntry,
	getEscrowFees,
	getFeeTokenBalance,
	getSpendingLimit,
} from '../helpers/hardhat';

const SKIP_REASON =
	'Skipped: requires Hardhat node + oracle + Graph node (set E2E_LOCAL_SERVICES=1)';

// Hold the answer pending well past the cancel window so the cancel always wins the race
// with the oracle (the oracle's post-delay isJobFinalized re-check then drops the answer).
// Localnet only: the mock oracle honours the sentinel. The real oracle ignores it, and on
// testnet its own round trip (model call, answer tx, subgraph indexing — tens of seconds)
// is what keeps the prompt pending past the 3 s window.
const HOLD_MS = 8000;
// On-chain, cancelPrompt reverts (PromptNotCancellableYet) until `createdAt +
// CANCELLATION_TIMEOUT` (3s). On a real chain block time advances naturally between the
// submit and the cancel tx; on localnet (auto-mine, frozen between txs) we must advance
// EVM time past the window so the cancel can land — mirroring real-chain progression.
const CANCELLATION_TIMEOUT_S = 3;

// Cancel a pending prompt + concurrency. A 2nd prompt cannot be submitted while one is
// pending (the composer swaps Send→Cancel while isAiThinking). Cancelling keeps the
// cancellation fee out of the payment the escrow holds and sends the rest back, flags
// PromptRequest.isCancelled, and the dApp drops the pending message so the composer frees up. On localnet the oracle mock-delay
// sentinel holds the answer pending deterministically; on testnet the real oracle's latency
// does (see HOLD_MS). Fresh per-test users; serial.
test.describe('Cancel — pending prompt + concurrency (T-CANCEL)', () => {
	test.skip(!LIVE_STACK, SKIP_REASON);
	test.skip(!TOKEN_ADDRESS || !ESCROW_ADDRESS, 'Skipped: contract addresses not set');

	test.beforeEach(async ({ freshUserAccount }) => {
		await fundAndActivatePlan(freshUserAccount.address);
	});

	test('T-CANCEL-01: cancelling a pending prompt flags it cancelled (index + dApp), no answer lands', async ({
		freshChatPage,
		freshUserAccount,
	}) => {
		const owner = freshUserAccount.address;
		await freshChatPage.goto();
		await freshChatPage.sendDelayedPrompt('Please hold this one', HOLD_MS);

		// Prompt is pending (createdAt now set on-chain) → cancel affordance appears…
		await expect(freshChatPage.cancelButton).toBeVisible({ timeout: 30_000 });
		// …advance past the on-chain cancellation window, then cancel within the UI window.
		await advanceTime(CANCELLATION_TIMEOUT_S + 1);
		await freshChatPage.cancelButton.click();

		// Indexing: the prompt request is flagged cancelled on-chain → subgraph.
		await waitForGraph(
			() => getPromptRequests(owner),
			reqs => reqs.some(r => r.isCancelled),
			{ label: 'PromptRequest.isCancelled' },
		);

		// dApp: the pending message is dropped → the composer frees up (Send returns).
		await expect(freshChatPage.submitButton).toBeVisible({ timeout: 15_000 });

		// The held answer must NOT arrive. isCancelled is already confirmed above, so the
		// on-chain job is finalized — the oracle's post-delay re-check will drop the answer
		// and none can ever land. Assert on that confirmed state rather than sleeping for
		// the (wall-clock) hold, which would race the oracle on a slow runner.
		await expect(freshChatPage.assistantMessages).toHaveCount(0);
	});

	// The escrow takes the fee out of the payment it holds: the fee charged is the cancellation
	// fee or the prompt's payment, whichever is lower, and the rest goes back to the wallet.
	// Nothing more is pulled from the wallet, so its approval is left as the prompt left it.
	// Only the user's own figures are read: the treasury and the escrow are shared by the suite.
	test('T-CANCEL-05: a cancel returns the payment less the fee and takes nothing more from the wallet', async ({
		freshChatPage,
		freshUserAccount,
	}) => {
		const owner = freshUserAccount.address;
		const { promptFee, cancellationFee } = await getEscrowFees(ESCROW_ADDRESS);
		// With either fee at zero the split below cannot tell a correct cancel from one that kept
		// nothing (or returned nothing).
		expect(
			zeroFees({ promptFee, cancellationFee }),
			'fees this check derives from, at zero',
		).toEqual([]);
		const feeCharged = cancellationCharge(promptFee, cancellationFee);
		const balanceBefore = await getFeeTokenBalance(TOKEN_ADDRESS, owner);
		const spentBefore = (await getSpendingLimit(ESCROW_ADDRESS, owner)).spentAmount;

		await freshChatPage.goto();
		await freshChatPage.sendDelayedPrompt('Hold this one, then give it back', HOLD_MS);
		await expect(freshChatPage.cancelButton).toBeVisible({ timeout: 30_000 });

		// Readings that must have changed are polled for their exact value: a public node can
		// answer from a block behind the one it just confirmed.
		// The prompt's payment has left the wallet: balanceBefore - promptFee.
		await expect
			.poll(() => getFeeTokenBalance(TOKEN_ADDRESS, owner), { timeout: CHAIN_READ_SETTLE_MS })
			.toBe(balanceBefore - promptFee);
		const approvalWhilePending = await getAllowance(TOKEN_ADDRESS, owner, ESCROW_ADDRESS);

		await advanceTime(CANCELLATION_TIMEOUT_S + 1);
		await freshChatPage.cancelButton.click();
		const requests = await waitForGraph(
			() => getPromptRequests(owner),
			reqs => reqs.some(r => r.isCancelled),
			{ label: 'PromptRequest.isCancelled' },
		);
		const cancelled = requests.find(r => r.isCancelled)!;

		// The entry (keyed by the answer id) held exactly promptFee and is settled as REFUNDED, the
		// state cancelPrompt leaves it in.
		// The amount is asserted on the same reading that showed the status, so a second read from
		// a backend a block behind cannot undo it.
		let entry: EscrowEntry | undefined;
		await expect
			.poll(
				async () => {
					entry = await getEscrowEntry(ESCROW_ADDRESS, cancelled.id);
					return entry.status;
				},
				{ timeout: CHAIN_READ_SETTLE_MS },
			)
			.toBe('REFUNDED');
		expect(entry?.amount).toBe(promptFee);

		// (balanceBefore - promptFee) + (promptFee - feeCharged) = balanceBefore - feeCharged.
		await expect
			.poll(() => getFeeTokenBalance(TOKEN_ADDRESS, owner), { timeout: CHAIN_READ_SETTLE_MS })
			.toBe(balanceBefore - feeCharged);
		// The cancel moved tokens out of the escrow only, so the wallet's approval is untouched.
		// Read once, not polled: a reading that must stay the same would pass on a stale block.
		expect(await getAllowance(TOKEN_ADDRESS, owner, ESCROW_ADDRESS)).toBe(approvalWhilePending);
		// The plan is charged what the cancel cost: spentBefore + promptFee - (promptFee - feeCharged).
		await expect
			.poll(async () => (await getSpendingLimit(ESCROW_ADDRESS, owner)).spentAmount, {
				timeout: CHAIN_READ_SETTLE_MS,
			})
			.toBe(spentBefore + feeCharged);
	});

	test('T-CANCEL-02: a second prompt cannot be submitted while one is pending', async ({
		freshChatPage,
	}) => {
		await freshChatPage.goto();
		await freshChatPage.sendDelayedPrompt('Keep me pending', HOLD_MS);

		// While pending the composer shows Cancel, not Send — there is no submit
		// affordance, so a concurrent prompt cannot be sent.
		await expect(freshChatPage.cancelButton).toBeVisible({ timeout: 30_000 });
		await expect(freshChatPage.submitButton).toHaveCount(0);

		// Cleanup: cancel so the test leaves no in-flight job.
		await advanceTime(CANCELLATION_TIMEOUT_S + 1);
		await freshChatPage.cancelButton.click();
		await expect(freshChatPage.submitButton).toBeVisible({ timeout: 15_000 });
	});

	test('T-CANCEL-03: after cancelling, the user can send a new prompt that is answered', async ({
		freshChatPage,
		freshUserAccount,
	}) => {
		const owner = freshUserAccount.address;
		await freshChatPage.goto();

		// Cancel the first prompt.
		await freshChatPage.sendDelayedPrompt('Hold then drop this one', HOLD_MS);
		await expect(freshChatPage.cancelButton).toBeVisible({ timeout: 30_000 });
		await advanceTime(CANCELLATION_TIMEOUT_S + 1);
		await freshChatPage.cancelButton.click();

		// The composer re-enables (isAiThinking cleared) → Send returns.
		await expect(freshChatPage.submitButton).toBeVisible({ timeout: 15_000 });
		// Close the "tokens refunded" toast — it overlaps Send and would otherwise
		// intercept the resend click (Sonner won't auto-dismiss it while headless/unfocused).
		await freshChatPage.dismissCancelToast();

		// A fresh prompt (no hold) completes the full round-trip.
		await freshChatPage.sendPromptAndWaitForResponse('Now please answer this');
		await expect(freshChatPage.assistantMessages).toHaveCount(1);

		// Indexing: one cancelled and one answered prompt request.
		await waitForGraph(
			() => getPromptRequests(owner),
			reqs => reqs.some(r => r.isCancelled) && reqs.some(r => r.isAnswered),
			{ label: 'one cancelled + one answered PromptRequest' },
		);
	});

	test('T-CANCEL-04: the cancel affordance follows the 3s CANCELLATION_TIMEOUT window', async ({
		freshChatPage,
	}) => {
		await freshChatPage.goto();
		await freshChatPage.sendDelayedPrompt('Hold for the timeout check', HOLD_MS);

		// Appears disabled, with a countdown, while the escrow would still refuse ("Cancel in Ns").
		// One assertion with the appearance tolerance: it only passes if the button is disabled
		// when it first shows (toBeDisabled retries until disabled, so an enabled appearance fails
		// at the deadline, not before).
		await expect(freshChatPage.cancelButton).toBeDisabled({ timeout: 30_000 });
		await expect(freshChatPage.cancelButton).toHaveText(/Cancel in \d+s/);
		// …then enabled once the 3s window opens (answer still held pending). sense-ai-dapp #88
		// had this inverted: enabled only while the contract reverted PromptNotCancellableYet.
		await expect(freshChatPage.cancelButton).toBeEnabled({ timeout: 10_000 });
		await expect(freshChatPage.cancelButton).toHaveText(/^Cancel$/);
	});
});
