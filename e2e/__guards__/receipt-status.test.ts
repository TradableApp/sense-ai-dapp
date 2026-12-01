// @vitest-environment node
//
// Static guard over src/ (pure Node; see the adr-0002 guard for why the environment is
// pinned per file).
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { E2E_DIR, offenders, stripComments } from './source-scan';

/**
 * A mined transaction is not a transaction that succeeded: thirdweb resolves the receipt of
 * one that reverted, and only its `status` tells them apart. Every place that waits for a
 * receipt reads it before anything is shown, saved or sent on:
 * - `useChatMutations.tsx` sends through one function, `sendConfirmed`, which throws
 *   `TransactionRevertedError` on any status but `success`, and `TransactionNotConfirmedError`
 *   when no receipt came within thirdweb's wait (each mutation's error path then says what is
 *   known and refreshes the plan and balance);
 * - `usePlanMutations.ts` keeps each receipt and checks its status before the next step;
 * - the faucet maps a receipt that is not `success` to `reverted` (`faucetOutcome.ts`).
 * A paid send (prompt, regenerate, branch) whose receipt succeeded reads its ids only through
 * `requestIdsFrom`, which throws `requestNotFound(` when the request event is missing or cannot
 * be read: the fee may have been paid, so it is never told as a failure to send again. That
 * report is made only in `paidSendReceiptReport.ts`.
 * The transaction-senders guard lists the files that may send at all.
 */
const SRC = path.resolve(E2E_DIR, '..', 'src');
const read = (...parts: string[]) => stripComments(readFileSync(path.join(SRC, ...parts), 'utf8'));

describe('the chat and history mutations', () => {
	const code = read('hooks', 'useChatMutations.tsx');

	it("call thirdweb's sender in one place only", () => {
		expect(code.match(/\bsendAndConfirmTransaction\(/g) ?? []).toHaveLength(1);
	});

	// A receipt that does not come within thirdweb's wait is told as not confirmed, not failed.
	it('read the status of that receipt before returning it', () => {
		expect(code).toMatch(
			/async function sendConfirmed\([^)]*\)[^{]*\{\s*const receipt = await sendAndConfirmTransaction\(\{[^}]*\}\)\.catch\(\s*rethrowUnconfirmed\(action\),?\s*\);\s*throwIfReverted\(receipt, action\);\s*return receipt;\s*\}/,
		);
	});

	it('send each of the six transactions through it', () => {
		expect(code.match(/await sendConfirmed\(/g) ?? []).toHaveLength(6);
	});
});

describe('the plan mutations', () => {
	const code = read('features', 'usage', 'usePlanMutations.ts');

	it('keep every receipt and check its status', () => {
		const sends = code.match(/await send\(/g) ?? [];
		const kept = [...code.matchAll(/const (\w+) = await send\(/g)].map(match => match[1]);

		expect(sends.length).toBeGreaterThan(0);
		expect(kept).toHaveLength(sends.length);
		kept.forEach(name => expect(code).toContain(`if (${name}.status !== 'success')`));
	});
});

describe('the faucet', () => {
	it('words a receipt that did not succeed as reverted', () => {
		expect(read('lib', 'faucetOutcome.ts')).toContain(
			"if (receipt.status !== 'success') return { kind: 'reverted' };",
		);
	});
});

/** The body of `function name(...)`, up to the first closing brace at the start of a line. */
const functionBody = (code: string, name: string): string =>
	code.match(new RegExp(`function ${name}\\b[\\s\\S]*?\\n\\}`))?.[0] ?? '';

/**
 * Whether a function that reads a request event throws `requestNotFound(` both when no log
 * matches and when decoding or reading an id throws, and decodes only inside that `try`.
 */
function readsRequestOrSaysSent(body: string): boolean {
	const missing = /if \(!log\) throw requestNotFound\(action, kind\);/.test(body);
	const unreadable =
		/try \{[\s\S]*\bdecodeEventLog\([\s\S]*\} catch \{\s*throw requestNotFound\(action, kind\);\s*\}/.test(
			body,
		);
	const decodes = body.match(/\bdecodeEventLog\(/g) ?? [];
	return missing && unreadable && decodes.length === 1;
}

/** A mention of the paid-send receipt report: its error name or its tag. */
const PAID_SEND_RECEIPT_REPORT = /\bPaidSendRequestNotFound\b|['"]paid-send-receipt['"]/;

describe('a paid send mined with its request event missing or unreadable', () => {
	const code = read('hooks', 'useChatMutations.tsx');

	it('is told as sent wherever its ids are read', () => {
		expect(readsRequestOrSaysSent(functionBody(code, 'requestIdsFrom'))).toBe(true);
	});

	it('reads its ids only through that function, for each of the three sends', () => {
		const reads = [
			...code.matchAll(
				/requestIdsFrom\(transactionReceipt, contractConfig\.agent, \{\s*eventName: '(\w+)',[^}]*?kind: '(\w+)',?\s*\}\)/g,
			),
		].map(match => [match[1], match[2]]);
		expect(reads).toEqual([
			['PromptSubmitted', 'prompt'],
			['RegenerationRequested', 'regenerate'],
			['BranchRequested', 'branch'],
		]);
		expect(code.match(/\bdecodeEventLog\(/g) ?? []).toHaveLength(1);
	});

	it('is reported only from its own module', () => {
		const found = offenders(SRC, f => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f), PAID_SEND_RECEIPT_REPORT);
		expect(found.length).toBeGreaterThan(0);
		expect(found.filter(where => !where.startsWith('src/lib/paidSendReceiptReport.ts:'))).toEqual(
			[],
		);
	});
});

// Each rule catches what it is for and leaves the code it allows alone, so a rule that matched
// nothing could not pass the checks above unnoticed.
describe('the paid-send receipt rules', () => {
	const SAYS_SENT = `function requestIdsFrom() {
	const log = logs.find(isRequest);
	if (!log) throw requestNotFound(action, kind);
	try {
		const { args } = decodeEventLog({ abi, topics: log.topics, data: log.data });
		return idsOf(args);
	} catch {
		throw requestNotFound(action, kind);
	}
}`;

	it('leaves a function that says sent on both paths alone', () => {
		expect(readsRequestOrSaysSent(SAYS_SENT)).toBe(true);
	});

	it.each([
		[
			'a missing event thrown as a plain error',
			SAYS_SENT.replace(
				'if (!log) throw requestNotFound(action, kind);',
				"if (!log) throw new Error('event log not found');",
			),
		],
		['a decode outside the try', SAYS_SENT.replace('try {', 'decodeEventLog(log);\n\ttry {')],
		[
			'an unreadable event thrown as a plain error',
			SAYS_SENT.replace(
				'} catch {\n\t\tthrow requestNotFound(action, kind);',
				'} catch (error) {\n\t\tthrow error;',
			),
		],
	])('catches %s', (_case, body) => {
		expect(readsRequestOrSaysSent(body)).toBe(false);
	});

	it('catches the report named outside its module, and leaves the error builder alone', () => {
		expect(PAID_SEND_RECEIPT_REPORT.test("error.name = 'PaidSendRequestNotFound';")).toBe(true);
		expect(PAID_SEND_RECEIPT_REPORT.test("tags: { check: 'paid-send-receipt' }")).toBe(true);
		expect(PAID_SEND_RECEIPT_REPORT.test("throw requestNotFound(action, 'prompt');")).toBe(false);
	});
});
