/**
 * The part of the fee assertions that reads no chain: what the specs derive an expected amount
 * from, and how long they poll a reading for it (`CHAIN_READ_SETTLE_MS`).
 * Every fee itself is read from the escrow in the spec (`getEscrowFees` in `./hardhat`), never
 * written down here, because the owner can change any of them and the governance spec does.
 */
import { formatUnits, parseAbi } from 'viem';

/**
 * The escrow getters the fee assertions read. Pinned to the synced escrow ABI by
 * `feeAmounts.test.ts`; the names are the ones `src/lib/escrowFee.ts` reads.
 */
export const ESCROW_FEE_READS_ABI = parseAbi([
	'function promptFee() view returns (uint256)',
	'function cancellationFee() view returns (uint256)',
	'function branchFee() view returns (uint256)',
	'function metadataUpdateFee() view returns (uint256)',
	'function escrows(uint256) view returns (address user, uint256 amount, uint256 createdAt, uint8 status)',
]);

/** `EVMAIAgentEscrow.EscrowStatus`, in declaration order. */
const ESCROW_STATUSES = ['PENDING', 'COMPLETE', 'REFUNDED'] as const;
export type EscrowStatusName = (typeof ESCROW_STATUSES)[number];

/** The escrow entry's status by name. Throws on a value the escrow does not declare. */
export function escrowStatusName(value: number): EscrowStatusName {
	const name = Number.isInteger(value) ? ESCROW_STATUSES[value] : undefined;
	if (name === undefined) {
		throw new Error(`${value} is not an escrow status the escrow declares (0, 1 or 2)`);
	}
	return name;
}

/**
 * What a cancellation keeps: the cancellation fee, or the whole payment when the fee is above
 * it (`cancelPrompt` charges the lower of the two and returns the rest).
 */
export function cancellationCharge(escrowed: bigint, cancellationFee: bigint): bigint {
	return cancellationFee < escrowed ? cancellationFee : escrowed;
}

/**
 * The names of the fees given that are not above zero. A spec asserts this is empty right after
 * reading the fees it derives amounts from: with a fee of zero, "charged correctly" and "not
 * charged at all" give the same balance, and the exact check would prove nothing.
 */
export function zeroFees(fees: Readonly<Record<string, bigint>>): string[] {
	return Object.entries(fees)
		.filter(([, fee]) => fee <= 0n)
		.map(([name]) => name);
}

/** An amount in base units as a number of whole tokens, for comparing with what a page shows. */
export function tokensFromBaseUnits(amount: bigint, decimals: number): number {
	return Number(formatUnits(amount, decimals));
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The amount a page writes just before the token's symbol ("1,234.5 SYM" → 1234.5), or NaN when
 * there is none. Only that number is read, so digits elsewhere in the same text (an address
 * beside a balance) cannot stand in for it.
 */
export function amountBeforeSymbol(text: string, symbol: string): number {
	const match = text.match(new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*${escapeRegExp(symbol)}\\b`));
	return match ? Number(match[1].replace(/,/g, '')) : Number.NaN;
}

/**
 * How long a spec polls a chain reading taken after a confirmed transaction for its exact value.
 * A load-balanced public node can answer `latest` from a backend a block behind the receipt it
 * has just served; the value polled for is the exact one, so the wait never loosens the check.
 */
export const CHAIN_READ_SETTLE_MS = 15_000;

/** Room for binary floating point in a comparison that is otherwise exact. */
const FLOAT_SLACK = 1e-9;

/**
 * Whether `shown` is `expected` rounded to `fractionDigits` places: no more than half a unit in
 * the last place shown away from it. A page that rounds is held to exactly its own precision.
 */
export function shownAtPrecision(shown: number, expected: number, fractionDigits: number): boolean {
	if (!Number.isFinite(shown) || !Number.isFinite(expected)) return false;
	const halfUnit = 0.5 * 10 ** -fractionDigits;
	return Math.abs(shown - expected) <= halfUnit + FLOAT_SLACK;
}
