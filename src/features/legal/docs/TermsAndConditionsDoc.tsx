import { FEE_TOKEN } from '@/config/feeToken';
import { useAppDispatch } from '@/store/hooks';
import { openModal } from '@/store/uiSlice';

export default function TermsAndConditionsDoc() {
	const dispatch = useAppDispatch();

	const openPrivacyModal = () => {
		dispatch(openModal({ type: 'Privacy' }));
	};

	const openDisclaimerModal = () => {
		dispatch(openModal({ type: 'Disclaimer' }));
	};

	return (
		<div className="prose prose-sm dark:prose-invert max-w-none">
			<h3>SenseAI – Terms and Conditions</h3>
			<p>
				<strong>Last updated:</strong> 21 December 2026
			</p>
			<hr />
			<p>
				Welcome to SenseAI. If you continue to use this decentralized application (the "dApp"), you
				agree to comply with and be bound by the following terms and conditions of use (these
				"Terms"), which together with our{' '}
				<button
					type="button"
					className="underline font-medium text-primary"
					onClick={openPrivacyModal}
				>
					Privacy Policy
				</button>{' '}
				and{' '}
				<button
					type="button"
					className="underline font-medium text-primary"
					onClick={openDisclaimerModal}
				>
					Disclaimer
				</button>
				, govern the relationship with you in relation to your use of this dApp.
			</p>
			<p>
				<strong>
					By using this dApp, you signify your acceptance of these Terms. If you do not agree, you
					must not use the dApp.
				</strong>
			</p>

			<h4>1. OUR SERVICES AND YOUR RESPONSIBILITIES</h4>
			<p>
				The dApp provides a technology interface that allows you to interact with an AI agent. All
				interactions are initiated by your connected Web3 wallet. You are solely responsible for all
				actions taken by your wallet, including initiating prompts and paying the required network
				and service fees.
			</p>

			<h4>2. NO FINANCIAL ADVICE</h4>
			<p>
				SenseAI is a tool for informational and educational purposes only. The AI's responses are
				generated algorithmically and{' '}
				<strong>
					do not constitute financial, investment, trading, or any other form of advice.
				</strong>{' '}
				You are solely responsible for your own investment decisions and any resulting gains or
				losses. You should seek advice from a licensed professional before making any financial
				decisions.
			</p>

			<h4>3. FEES AND PAYMENT</h4>
			<p>
				Each paid action is a transaction from your wallet to the SenseAI escrow contract on the
				Base network, paid in {FEE_TOKEN.symbol}. The fee for each action is set in the contract and
				can change. The dApp reads it from the contract when you send the action, and the
				transaction fails, with no fee taken, if the fee has risen by the time it is confirmed.
			</p>
			<ul>
				<li>
					<strong>A prompt or a regenerated answer:</strong> the fee is held by the escrow contract
					and is paid out when the answer is recorded.
				</li>
				<li>
					<strong>Cancelling a prompt:</strong> from a few seconds after you send a prompt until it
					is answered, you can cancel it. A cancellation fee is taken from the fee the escrow holds
					(all of it, if it is smaller than the cancellation fee) and the rest is returned to your
					wallet.
				</li>
				<li>
					<strong>A refund:</strong> if a prompt has not been answered or cancelled one hour after
					you sent it, you can claim the whole fee back. The dApp offers the refund in the chat and
					on the Dashboard.
				</li>
				<li>
					<strong>Branching, renaming or deleting a conversation:</strong> the fee is paid at once
					and is not held by the escrow. The contract does not return these fees.
				</li>
			</ul>
			<p>
				Before you can use paid actions you set a spending plan. Your wallet approves the escrow
				contract to take up to an amount of {FEE_TOKEN.symbol} that you choose, and the escrow
				records that amount as your limit, with an end date. Every paid action counts against the
				limit. You can revoke the plan on the Dashboard with Revoke: this cancels the limit and sets
				the approval back to zero. A plan cannot be changed or revoked while one of your prompts is
				waiting for its answer.
			</p>
			<p>
				Every transaction also pays the Base network&apos;s own network fee (gas). This network fee
				is separate from the fees above, is paid to the network, and is not returned, also when a
				transaction fails.
			</p>

			<h4>4. RISKS AND LIMITATION OF LIABILITY</h4>
			<p>
				Your use of this dApp is entirely at your own risk. The cryptocurrency market is highly
				volatile. We are not liable for any loss or damage you might suffer related to your use of
				the dApp, whether from errors in the AI's output, smart contract vulnerabilities, or any
				other use of the service.
			</p>

			<h4>5. INTELLECTUAL PROPERTY</h4>
			<p>
				This dApp and its original content, features, and functionality are owned by SenseAI and are
				protected by international copyright, trademark, and other intellectual property laws.
			</p>

			<h4>6. GOVERNING LAW</h4>
			<p>
				This agreement and these Terms are governed by and construed in accordance with the laws of
				Western Australia, Australia.
			</p>

			<p className="mt-6">© {new Date().getFullYear()} SenseAI – All rights reserved.</p>
		</div>
	);
}
