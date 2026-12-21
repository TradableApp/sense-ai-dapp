export default function PrivacyPolicyDoc() {
	return (
		<div className="prose prose-sm dark:prose-invert max-w-none">
			<h2>Privacy Policy</h2>
			<p>
				<strong>Last updated:</strong> 21 December 2026
			</p>
			<hr />
			<h4>YOUR PRIVACY</h4>
			<p>
				By using this dApp, you signify your acceptance of this privacy policy. For the purposes of
				this policy, “Us”, “Our” and “We” refers to SenseAI and “You” and “Your” refers to you, the
				user of our dApp.
			</p>
			<p>
				At SenseAI, we are committed to protecting your privacy. We use the information we collect
				about you to maximise the services that we provide to you. We respect the privacy and
				confidentiality of the information provided by you. Please read our privacy policy with
				care.
			</p>

			<h4>1. INFORMATION WE COLLECT FROM YOU</h4>
			<p>
				In the course of your use of our services, we may obtain the following information about
				you: name, email address, public wallet address, geographic location, IP address, and any
				information you voluntarily provide through support or feedback channels.
			</p>
			<p>
				Our services are not directed to persons under 18 and we do not knowingly collect Personal
				Data from anyone under 18.
			</p>

			<h4>2. HOW WE USE YOUR INFORMATION</h4>
			<p>
				<strong>Personally Identifiable Information:</strong> We use the information we collect to
				deliver our services to you, including communicating with you, providing technical support,
				and providing you with a personalised dApp experience.
			</p>
			<p>
				<strong>Non-Personally Identifiable Information:</strong> We also use the information we
				collect in aggregated and anonymised forms to improve our services, including administering
				our dApp, producing reports and analytics, and gauging visitor traffic and trends.
			</p>

			<h4>3. STORAGE AND SECURITY OF YOUR INFORMATION</h4>
			<p>
				Your conversations are encrypted in your browser before they leave it. The key is made from
				a signature your wallet gives when you start a session. The dApp keeps the key in memory
				while it is open and does not store it.
			</p>
			<p>Your encrypted conversations are kept in these places:</p>
			<ul>
				<li>
					in the transactions your wallet sends on the Base network, which carry each prompt and
					each change to a conversation;
				</li>
				<li>
					on the Autonomys decentralized storage network, where each prompt, answer and conversation
					title is stored;
				</li>
				<li>in a public copy of those files that we keep on Google Cloud Storage; and</li>
				<li>in a database in your browser, on each device where you use the dApp.</li>
			</ul>
			<p>
				Conversations saved by earlier versions of the dApp may be stored on the Arweave network,
				and the dApp still reads them from there.
			</p>
			<p>
				Anyone can download the transactions and the stored files. Nobody, including us, can remove
				them. They cannot be read without the key made from your wallet&apos;s signature. Deleting a
				conversation in the dApp hides it on every device but does not remove these copies.
			</p>
			<p>
				When you rate an answer, the rating is stored in our Firestore database (Google Firebase)
				under an identifier made with your session key, not under your wallet address. The dApp also
				reads from Firestore whether prompts are currently open.
			</p>
			<p>
				In the event there is a breach of our security and your Personal Data is compromised, we
				will promptly notify you in compliance with the applicable law.
			</p>

			<h4>4. COOKIES</h4>
			<p>
				A cookie is a small file placed in your web browser that collects information about your web
				browsing behaviour. The dApp uses cookies and other browser storage for these purposes:
			</p>
			<ul>
				<li>
					to remember your consent choices, and a random identifier for your device that is sent
					with feedback and support requests;
				</li>
				<li>to keep your encrypted conversation history on your device;</li>
				<li>to keep your wallet connected, through our wallet provider, thirdweb; and</li>
				<li>
					for analytics, only after you agree. PostHog records nothing until you agree to analytics.
					After that it records the pages you visit and the clicks you make, without the text on the
					page or of your conversations, and identifies you by your wallet address and, if you sign
					in with an email or social login, that email address. Google Analytics, through Google
					Firebase, runs under Google&apos;s consent mode: until you agree to analytics, it is told
					not to store analytics cookies.
				</li>
			</ul>
			<p>
				You can choose to reject cookies by changing your browser settings, but this may prevent you
				from taking full advantage of our dApp.
			</p>

			<h4>5. SHARING YOUR INFORMATION WITH THIRD PARTIES</h4>
			<p>We do not and will not sell or deal in your Personal Data.</p>
			<p>
				<strong>To answer your prompts.</strong> Your prompt is decrypted by the SenseAI oracle,
				software that runs in a trusted execution environment on the Oasis network. To answer it,
				the oracle sends text from your conversation to these services:
			</p>
			<ul>
				<li>
					Google (the Gemini API): each prompt is sent to a Gemini model to decide how to answer it.
					Most answers are written by Gemini models, which then receive the conversation so far.
				</li>
				<li>
					The Tradable assistant, a service run by Tradable: questions about Tradable itself (its
					features, pricing or support) are sent to it with the conversation so far and your wallet
					address.
				</li>
				<li>
					ChainGPT: when the Gemini models fail to answer, your latest prompt is sent to ChainGPT,
					which keeps the conversation on its own systems under an identifier for that conversation.
					We cannot remove it from there.
				</li>
				<li>
					CoinGecko: for market data, CoinGecko receives the search terms and coin names that the AI
					model chooses from your question, not your prompt itself.
				</li>
			</ul>
			<p>
				While an answer is being prepared, the conversation is also written to a database we run on
				Google Cloud, outside the trusted execution environment. The oracle deletes it from there
				once the answer is done.
			</p>
			<p>
				<strong>When you use the dApp.</strong> The dApp itself sends information to these services:
			</p>
			<ul>
				<li>
					thirdweb, our wallet provider, connects your wallet. If you sign in with an email or a
					social login, thirdweb handles that sign-in. If you connect MetaMask, Coinbase Wallet or
					WalletConnect, that wallet&apos;s own provider is involved too.
				</li>
				<li>
					Base network nodes and The Graph, the indexing service that lists your conversations,
					receive your wallet address with each read and transaction.
				</li>
				<li>
					Google Firebase: App Check (with Google reCAPTCHA) checks that requests come from the
					dApp, Cloud Functions handle ratings and the contact forms, Firestore holds ratings, and
					Performance Monitoring measures how fast the dApp loads.
				</li>
				<li>PostHog and Google Analytics, for analytics, only as described in section 4.</li>
				<li>
					Sentry receives reports of errors in the dApp. Before a report is sent, web addresses and
					long hexadecimal values, such as keys and wallet addresses, are removed from its text.
				</li>
				<li>
					SendGrid, our email provider: when you send feedback or a support request, we receive by
					email your email address, your message (and its topic and subject), your wallet address
					and details of your device: the browser, operating system and device type, screen size,
					whether the dApp is installed or opened in Telegram, your IP address and the random device
					identifier described in section 4.
				</li>
			</ul>
			<p>
				When you open SenseAI as a Telegram Mini App, Telegram gives the page launch data that
				includes your Telegram account details. The dApp removes it from what it sends to analytics
				and error reports.
			</p>
			<p>
				We may also disclose your details when it is required by law or to protect our legal rights.
			</p>

			<h4>6. CHANGE IN PRIVACY POLICY</h4>
			<p>
				This policy is subject to change. We may modify this policy at any time, and all
				modifications will be effective immediately upon our posting of the modifications on this
				dApp.
			</p>

			<h4>CONTACT US</h4>
			<p>
				If you have any questions or concerns about our privacy policy, please contact us at{' '}
				<strong>support@tradable.app</strong>.
			</p>
		</div>
	);
}
