import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import PrivacyPolicyDoc from './PrivacyPolicyDoc';

afterEach(cleanup);

/** The policy's text, with white space folded so a sentence split across lines still matches. */
function policyText(): string {
	const { container } = render(<PrivacyPolicyDoc />);
	return (container.textContent ?? '').replace(/\s+/g, ' ');
}

/** The text of the section whose heading starts with the given words, up to the next heading. */
function sectionText(heading: string): string {
	const { container } = render(<PrivacyPolicyDoc />);
	const headings = [...container.querySelectorAll('h4')];
	const start = headings.find(h => h.textContent?.startsWith(heading));
	if (!start) throw new Error(`No section headed "${heading}"`);
	let text = '';
	let node = start.nextElementSibling;
	while (node && node.tagName !== 'H4') {
		text += ` ${node.textContent ?? ''}`;
		node = node.nextElementSibling;
	}
	return text.replace(/\s+/g, ' ');
}

describe('PrivacyPolicyDoc', () => {
	it('names the date it was last updated', () => {
		// The date is pinned on purpose: a change to the policy's text changes this line with it.
		expect(policyText()).toContain('Last updated: 21 December 2026');
	});

	describe('where conversations are kept', () => {
		it('says they are encrypted in the browser with a key made from the wallet signature', () => {
			const text = sectionText('3.');
			expect(text).toMatch(/encrypted in your browser/i);
			expect(text).toMatch(/signature/i);
		});

		it('names the Base network, Autonomys, the public copy and the browser database', () => {
			const text = sectionText('3.');
			expect(text).toContain('Base');
			expect(text).toContain('Autonomys');
			expect(text).toMatch(/public copy/i);
			expect(text).toMatch(/database in your browser/i);
		});

		it('says the public ciphertext cannot be removed and only the wallet key reads it', () => {
			const text = sectionText('3.');
			expect(text).toMatch(/nobody, including us, can remove them/i);
			expect(text).toMatch(/cannot be read without the key/i);
		});

		it('no longer names Arweave as where conversations are stored', () => {
			expect(policyText()).not.toMatch(/stored on a decentralized storage network \(Arweave\)/);
		});

		it('says no investor profile is kept, by no longer claiming one', () => {
			expect(policyText()).not.toMatch(/investor profile/i);
		});

		it('says what Firestore holds: ratings under an id that is not the wallet', () => {
			const text = sectionText('3.');
			expect(text).toContain('Firestore');
			expect(text).toMatch(/not under your wallet address/i);
		});
	});

	describe('who receives a prompt to answer it', () => {
		it('says the oracle decrypts it in a trusted execution environment', () => {
			expect(sectionText('5.')).toMatch(/trusted execution environment/i);
		});

		it.each(['Google', 'Gemini', 'Tradable', 'ChainGPT', 'CoinGecko'])('names %s', name => {
			expect(sectionText('5.')).toContain(name);
		});

		it('says the Tradable assistant receives the wallet address', () => {
			expect(sectionText('5.')).toMatch(/Tradable[^.]*wallet address/);
		});

		it('says ChainGPT keeps the conversation on its side', () => {
			expect(sectionText('5.')).toMatch(/ChainGPT[^.]*keeps/);
		});

		it('no longer says details go to third parties only for law, payment or legal rights', () => {
			expect(policyText()).not.toMatch(/only disclosed to third-party suppliers/i);
		});
	});

	describe('what the dApp itself sends', () => {
		it.each(['PostHog', 'Google Analytics', 'Sentry', 'thirdweb', 'SendGrid', 'Firebase'])(
			'names %s',
			name => {
				expect(sectionText('5.')).toContain(name);
			},
		);

		it('says analytics waits for consent and identifies by wallet address and email', () => {
			const text = sectionText('4.');
			expect(text).toContain('PostHog');
			expect(text).toContain('Google Analytics');
			expect(text).toMatch(/until you agree/i);
			expect(text).toMatch(/wallet address/i);
			expect(text).toMatch(/email/i);
		});

		it('says what the contact forms send, the IP address among it', () => {
			expect(sectionText('5.')).toMatch(/IP address/);
		});

		it('says Telegram launch data is removed from analytics and error reports', () => {
			expect(sectionText('5.')).toMatch(/Telegram[^]*removes/);
		});
	});

	it('keeps the sections it was not asked to change', () => {
		const text = policyText();
		expect(text).toContain('not directed to persons under 18');
		expect(text).toContain('support@tradable.app');
		expect(text).toContain('We do not and will not sell or deal in your Personal Data.');
	});

	it('names the indexing service that receives the wallet address', () => {
		expect(policyText()).toMatch(/The Graph, the indexing service/);
	});
});
