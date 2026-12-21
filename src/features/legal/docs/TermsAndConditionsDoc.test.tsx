import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FEE_TOKEN } from '@/config/feeToken';

import TermsAndConditionsDoc from './TermsAndConditionsDoc';

vi.mock('@/store/hooks', () => ({ useAppDispatch: () => vi.fn() }));

afterEach(cleanup);

function termsText(): string {
	const { container } = render(<TermsAndConditionsDoc />);
	return (container.textContent ?? '').replace(/\s+/g, ' ');
}

/** The fee section's text, up to the next heading. */
function feeSection(): string {
	const { container } = render(<TermsAndConditionsDoc />);
	const start = [...container.querySelectorAll('h4')].find(h =>
		h.textContent?.startsWith('3. FEES'),
	);
	if (!start) throw new Error('No fee section');
	let text = '';
	for (let node = start.nextElementSibling; node && node.tagName !== 'H4'; ) {
		text += ` ${node.textContent ?? ''}`;
		node = node.nextElementSibling;
	}
	return text.replace(/\s+/g, ' ');
}

describe('TermsAndConditionsDoc', () => {
	it('shows no markdown asterisks and no internal fee name', () => {
		const text = termsText();
		expect(text).not.toContain('**');
		expect(text).not.toContain('PROMPT_FEE');
	});

	it('names the fee token from the build profile', () => {
		expect(feeSection()).toContain(FEE_TOKEN.symbol);
	});

	it('says fees are read from the contract and can change, and states no amount', () => {
		const text = feeSection();
		expect(text).toMatch(/can change/i);
		expect(text).not.toMatch(/\d+(\.\d+)? (tokens|points)/i);
	});

	it('says a prompt and a regenerate are held in escrow until answered', () => {
		expect(feeSection()).toMatch(/prompt[^.]*regenerat[^.]*held by the escrow/i);
	});

	it('says a cancel keeps a cancellation fee and returns the rest', () => {
		const text = feeSection();
		expect(text).toMatch(/cancellation fee/i);
		expect(text).toMatch(/rest is returned/i);
	});

	it('says an unanswered prompt can be refunded one hour after it was sent', () => {
		expect(feeSection()).toMatch(/one hour after/i);
	});

	it('says branch, rename and delete are paid at once and not refundable', () => {
		const text = feeSection();
		expect(text).toMatch(/branch[^.]*rename[^.]*delete[^.]*paid at once/i);
		expect(text).toMatch(/does not return these fees/i);
	});

	it('describes the spending plan and how to revoke it on the Dashboard', () => {
		const text = feeSection();
		expect(text).toMatch(/spending plan/i);
		expect(text).toMatch(/approv/i);
		expect(text).toMatch(/Revoke/);
		expect(text).toContain('Dashboard');
	});

	it('says the network fee is separate', () => {
		expect(feeSection()).toMatch(/network fee[^.]*separate/i);
	});

	it('keeps the clauses it was not asked to change', () => {
		const text = termsText();
		expect(text).toContain('Western Australia');
		expect(text).toContain('4. RISKS AND LIMITATION OF LIABILITY');
	});
});
