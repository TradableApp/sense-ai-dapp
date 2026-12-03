// @vitest-environment node
//
// The specs derive every fee amount they assert from the fees read on the escrow. These are the
// pieces of that derivation that hold no chain: the escrow entry's status by name, what a
// cancellation charges, and whether an amount the page shows is the chain's amount at the
// precision the page rounds to. The reads' signatures are pinned to the synced escrow ABI, so a
// changed getter fails here and not as a wrong decode in a run.
import { type AbiFunction } from 'viem';
import { describe, expect, it } from 'vitest';

import {
	amountBeforeSymbol,
	cancellationCharge,
	ESCROW_FEE_READS_ABI,
	escrowStatusName,
	shownAtPrecision,
	tokensFromBaseUnits,
	zeroFees,
} from './feeAmounts';
import EscrowArtifact from '../../src/lib/abi/EVMAIAgentEscrow.json';

describe('escrowStatusName', () => {
	it('names the three states in the order the escrow declares them', () => {
		expect(escrowStatusName(0)).toBe('PENDING');
		expect(escrowStatusName(1)).toBe('COMPLETE');
		expect(escrowStatusName(2)).toBe('REFUNDED');
	});

	it('refuses a value the escrow does not declare', () => {
		expect(() => escrowStatusName(3)).toThrow(/escrow status/i);
		expect(() => escrowStatusName(-1)).toThrow(/escrow status/i);
		expect(() => escrowStatusName(1.5)).toThrow(/escrow status/i);
	});
});

describe('cancellationCharge', () => {
	it('is the cancellation fee when the payment covers it', () => {
		expect(cancellationCharge(10n, 3n)).toBe(3n);
	});

	it('is the whole payment when the fee is above it', () => {
		expect(cancellationCharge(2n, 3n)).toBe(2n);
	});

	it('is the fee when the two are equal', () => {
		expect(cancellationCharge(3n, 3n)).toBe(3n);
	});
});

describe('tokensFromBaseUnits', () => {
	it('converts base units to whole tokens at the given decimals', () => {
		expect(tokensFromBaseUnits(105n * 10n ** 18n, 18)).toBe(105);
		expect(tokensFromBaseUnits(15n * 10n ** 17n, 18)).toBe(1.5);
		expect(tokensFromBaseUnits(0n, 18)).toBe(0);
		expect(tokensFromBaseUnits(1234n, 2)).toBe(12.34);
	});
});

describe('shownAtPrecision', () => {
	it('accepts the amount rounded to the shown places', () => {
		expect(shownAtPrecision(1.2346, 1.23456, 4)).toBe(true);
		expect(shownAtPrecision(105, 105, 4)).toBe(true);
		expect(shownAtPrecision(0.33, 1 / 3, 2)).toBe(true);
	});

	it('refuses an amount off by more than half a unit in the last place', () => {
		expect(shownAtPrecision(1.2345, 1.23466, 4)).toBe(false);
		expect(shownAtPrecision(104, 105, 4)).toBe(false);
		expect(shownAtPrecision(0, 1, 2)).toBe(false);
	});

	it('refuses a reading that is not a number', () => {
		expect(shownAtPrecision(Number.NaN, 1, 2)).toBe(false);
	});
});

describe('amountBeforeSymbol', () => {
	it('reads the number written just before the symbol', () => {
		expect(amountBeforeSymbol('105 TKN', 'TKN')).toBe(105);
		expect(amountBeforeSymbol('1,234.5678 TKN', 'TKN')).toBe(1234.5678);
		expect(amountBeforeSymbol('You have 12.50 TKN, but', 'TKN')).toBe(12.5);
	});

	it('ignores digits elsewhere in the text, such as an address', () => {
		expect(amountBeforeSymbol('0x12ab…34cd 7.25 TKN', 'TKN')).toBe(7.25);
	});

	it('is NaN when no amount is written before the symbol', () => {
		expect(amountBeforeSymbol('TKN', 'TKN')).toBeNaN();
		expect(amountBeforeSymbol('105 TKNX', 'TKN')).toBeNaN();
		expect(amountBeforeSymbol('', 'TKN')).toBeNaN();
	});
});

describe('zeroFees', () => {
	it('names every fee that is zero, in the order given', () => {
		expect(zeroFees({ promptFee: 0n, branchFee: 5n, metadataUpdateFee: 0n })).toEqual([
			'promptFee',
			'metadataUpdateFee',
		]);
	});

	it('is empty when every fee is above zero', () => {
		expect(zeroFees({ promptFee: 1n, cancellationFee: 1n })).toEqual([]);
	});

	it('names a negative value too, which no fee can be', () => {
		expect(zeroFees({ promptFee: -1n })).toEqual(['promptFee']);
	});
});

describe('ESCROW_FEE_READS_ABI', () => {
	const synced = (EscrowArtifact as { abi: readonly unknown[] }).abi.filter(
		(item): item is AbiFunction => (item as { type?: string }).type === 'function',
	);
	const typesOf = (params: readonly { type: string }[]) => params.map(p => p.type);

	it.each(ESCROW_FEE_READS_ABI.map(fn => [fn.name, fn] as const))(
		'%s matches the synced escrow ABI',
		(name, fn) => {
			const onChain = synced.find(item => item.name === name);
			expect(onChain, `${name} is in the synced ABI`).toBeDefined();
			expect(typesOf(fn.inputs)).toEqual(typesOf(onChain!.inputs));
			expect(typesOf(fn.outputs)).toEqual(typesOf(onChain!.outputs));
			expect(onChain!.stateMutability).toBe('view');
		},
	);

	it('reads each fee the specs derive amounts from, and the escrow entry', () => {
		expect(ESCROW_FEE_READS_ABI.map(fn => fn.name).sort()).toEqual(
			['branchFee', 'cancellationFee', 'escrows', 'metadataUpdateFee', 'promptFee'].sort(),
		);
	});
});
