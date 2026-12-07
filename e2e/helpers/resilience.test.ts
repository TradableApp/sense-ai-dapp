// @vitest-environment node
//
// Pure logic behind the two run-day resilience specs (testnet-resilience project). No chain, no
// browser: every clock, read and sleep is injected so the wait logic is proven without time.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
	type Abi,
	decodeFunctionData,
	encodeEventTopics,
	keccak256,
	parseAbi,
	toFunctionSelector,
	toHex,
} from 'viem';
import { afterEach, describe, expect, it } from 'vitest';

import { RESILIENCE_BUDGETS } from './budgets';
import {
	claimUntilSettled,
	decodeUint256,
	evidenceDirFrom,
	expiryTarget,
	findPaymentRefundedLog,
	isPaymentRefundedLog,
	oracleDownSkipReason,
	paymentRefundedTopics,
	pendingEscrowCountCalldata,
	processRefundCalldata,
	readThroughOutage,
	refundProofFromReceiptData,
	refundReadiness,
	refundTimeoutCalldata,
	setSpendingLimitCalldata,
	waitForChainTime,
	writeResilienceEvidence,
} from './resilience';
import escrowArtifact from '../../src/lib/abi/EVMAIAgentEscrow.json';

const ESCROW_ABI = parseAbi([
	'function setSpendingLimit(uint256 _allowance, uint256 _expiresAt)',
	'function processRefund(uint256 _answerMessageId)',
	'function pendingEscrowCount(address) view returns (uint256)',
	'function REFUND_TIMEOUT() view returns (uint256)',
]);
const USER = '0x1111111111111111111111111111111111111111';
const TX_HASH = `0x${'ab'.repeat(32)}`;

describe('setSpendingLimitCalldata', () => {
	it('encodes setSpendingLimit(uint256,uint256) with the absolute expiry', () => {
		const data = setSpendingLimitCalldata(5n * 10n ** 18n, 1_800_000_000n);
		expect(data.slice(0, 10)).toBe(toFunctionSelector('setSpendingLimit(uint256,uint256)'));
		const { functionName, args } = decodeFunctionData({ abi: ESCROW_ABI, data });
		expect(functionName).toBe('setSpendingLimit');
		expect(args).toEqual([5n * 10n ** 18n, 1_800_000_000n]);
	});

	it('refuses a negative or fractional value before encoding', () => {
		expect(() => setSpendingLimitCalldata(-1n, 10n)).toThrow(/allowance/);
		expect(() => setSpendingLimitCalldata(1n, -10n)).toThrow(/expiresAt/);
	});
});

describe('processRefundCalldata and pendingEscrowCountCalldata', () => {
	it('encodes processRefund(uint256) for the answer message id', () => {
		const data = processRefundCalldata(42n);
		expect(data.slice(0, 10)).toBe(toFunctionSelector('processRefund(uint256)'));
		expect(decodeFunctionData({ abi: ESCROW_ABI, data }).args).toEqual([42n]);
	});

	it('encodes pendingEscrowCount(address) and rejects a non-address', () => {
		const data = pendingEscrowCountCalldata(USER);
		expect(data.slice(0, 10)).toBe(toFunctionSelector('pendingEscrowCount(address)'));
		expect(() => pendingEscrowCountCalldata('0xnope')).toThrow(/address/);
	});

	it('encodes REFUND_TIMEOUT() so the window is read from the contract, not hardcoded', () => {
		expect(refundTimeoutCalldata()).toBe(toFunctionSelector('REFUND_TIMEOUT()'));
	});
});

describe('decodeUint256', () => {
	it('parses a hex word and refuses an empty eth_call result', () => {
		expect(decodeUint256('0x3c')).toBe(60n);
		expect(() => decodeUint256('0x')).toThrow(/empty/);
	});
});

describe('expiryTarget', () => {
	it('is the latest chain timestamp plus the requested time-to-live', () => {
		expect(expiryTarget(1_000n, 120n)).toBe(1_120n);
	});

	it('refuses a non-positive time-to-live', () => {
		expect(() => expiryTarget(1_000n, 0n)).toThrow(/time-to-live/);
	});
});

describe('waitForChainTime', () => {
	it('polls the chain, not the wall clock, until the target is passed', async () => {
		const observed = [100, 110, 130];
		const sleeps: number[] = [];
		let clock = 0;
		const result = await waitForChainTime({
			targetS: 125,
			readChainTimeS: async () => observed.shift() ?? 999,
			sleep: async ms => {
				sleeps.push(ms);
				clock += ms;
			},
			now: () => clock,
			pollMs: 5_000,
			timeoutMs: 600_000,
		});
		expect(result).toBe(130);
		expect(sleeps).toEqual([5_000, 5_000]);
	});

	it('returns at once when the chain is already past the target', async () => {
		const result = await waitForChainTime({
			targetS: 10,
			readChainTimeS: async () => 50,
			sleep: async () => {
				throw new Error('must not sleep');
			},
			now: () => 0,
			pollMs: 5_000,
			timeoutMs: 1_000,
		});
		expect(result).toBe(50);
	});

	it('throws naming the chain time when the deadline passes first', async () => {
		let clock = 0;
		await expect(
			waitForChainTime({
				targetS: 1_000_000,
				readChainTimeS: async () => 100,
				sleep: async ms => {
					clock += ms;
				},
				now: () => clock,
				pollMs: 10_000,
				timeoutMs: 30_000,
			}),
		).rejects.toThrow(/chain time .* target 1000000/);
	});
});

describe('waitForChainTime through a failed read', () => {
	const networkDown = () => new TypeError('fetch failed');
	const isTransient = (err: unknown) => err instanceof TypeError;

	it('keeps waiting when a read fails for a reason the caller calls transient', async () => {
		const reads: Array<number | Error> = [100, networkDown(), networkDown(), 130];
		const sleeps: number[] = [];
		let clock = 0;
		const result = await waitForChainTime({
			targetS: 125,
			readChainTimeS: async () => {
				const next = reads.shift() ?? 999;
				if (next instanceof Error) throw next;
				return next;
			},
			sleep: async ms => {
				sleeps.push(ms);
				clock += ms;
			},
			now: () => clock,
			pollMs: 5_000,
			timeoutMs: 600_000,
			isTransient,
		});
		expect(result).toBe(130);
		// One sleep after each of the three readings that did not end the wait.
		expect(sleeps).toEqual([5_000, 5_000, 5_000]);
	});

	it('throws the read error once the deadline has passed', async () => {
		let clock = 0;
		await expect(
			waitForChainTime({
				targetS: 1_000_000,
				readChainTimeS: async () => {
					throw networkDown();
				},
				sleep: async ms => {
					clock += ms;
				},
				now: () => clock,
				pollMs: 10_000,
				timeoutMs: 30_000,
				isTransient,
			}),
		).rejects.toThrow(/fetch failed/);
		// 0, 10, 20 and 30 s: the read at the deadline is the last.
		expect(clock).toBe(30_000);
	});

	it('throws at once for an error the caller does not call transient', async () => {
		await expect(
			waitForChainTime({
				targetS: 10,
				readChainTimeS: async () => {
					throw new Error('block is not known');
				},
				sleep: async () => {
					throw new Error('must not sleep');
				},
				now: () => 0,
				pollMs: 5_000,
				timeoutMs: 600_000,
				isTransient,
			}),
		).rejects.toThrow(/block is not known/);
	});

	it('throws at once for any read error when the caller names none as transient', async () => {
		await expect(
			waitForChainTime({
				targetS: 10,
				readChainTimeS: async () => {
					throw networkDown();
				},
				sleep: async () => {
					throw new Error('must not sleep');
				},
				now: () => 0,
				pollMs: 5_000,
				timeoutMs: 600_000,
			}),
		).rejects.toThrow(/fetch failed/);
	});
});

describe('readThroughOutage', () => {
	const isTransient = (err: unknown) => err instanceof TypeError;

	it('gives the first reading that succeeds, waiting between failed ones', async () => {
		const reads: Array<number | Error> = [new TypeError('fetch failed'), 42];
		const sleeps: number[] = [];
		const result = await readThroughOutage({
			read: async () => {
				const next = reads.shift() ?? 0;
				if (next instanceof Error) throw next;
				return next;
			},
			isTransient,
			sleep: async ms => {
				sleeps.push(ms);
			},
			now: () => 0,
			pollMs: 1_000,
			timeoutMs: 60_000,
		});
		expect(result).toBe(42);
		expect(sleeps).toEqual([1_000]);
	});

	it('throws at once for a failure that is not transient', async () => {
		await expect(
			readThroughOutage({
				read: async () => {
					throw new Error('block is not known');
				},
				isTransient,
				sleep: async () => {
					throw new Error('must not sleep');
				},
				now: () => 0,
				pollMs: 1_000,
				timeoutMs: 60_000,
			}),
		).rejects.toThrow(/block is not known/);
	});

	it('throws the last failure once the time allowed has passed', async () => {
		let clock = 0;
		await expect(
			readThroughOutage({
				read: async () => {
					throw new TypeError('fetch failed');
				},
				isTransient,
				sleep: async ms => {
					clock += ms;
				},
				now: () => clock,
				pollMs: 1_000,
				timeoutMs: 3_000,
			}),
		).rejects.toThrow(/fetch failed/);
		expect(clock).toBe(3_000);
	});
});

describe('claimUntilSettled', () => {
	it('makes no attempt when the claim is already settled', async () => {
		const result = await claimUntilSettled({
			maxAttempts: 3,
			isSettledNow: async () => true,
			attempt: async () => {
				throw new Error('must not attempt');
			},
			isSettledAfterAttempt: async () => true,
		});
		expect(result).toEqual({ settled: true, attempts: 0, failures: [] });
	});

	it('stops at the first attempt that settles it', async () => {
		let attempts = 0;
		const result = await claimUntilSettled({
			maxAttempts: 3,
			isSettledNow: async () => false,
			attempt: async () => {
				attempts += 1;
			},
			isSettledAfterAttempt: async () => true,
		});
		expect(attempts).toBe(1);
		expect(result).toEqual({ settled: true, attempts: 1, failures: [] });
	});

	it('tries again after an attempt that threw or did not settle, recording the error by name only', async () => {
		const settledAfter = [false, false, true];
		let attempts = 0;
		const result = await claimUntilSettled({
			maxAttempts: 3,
			isSettledNow: async () => false,
			attempt: async () => {
				attempts += 1;
				if (attempts === 1) throw new TypeError('fetch failed for https://rpc.example/v2/key');
			},
			isSettledAfterAttempt: async () => settledAfter.shift() ?? false,
		});
		expect(attempts).toBe(3);
		expect(result).toEqual({ settled: true, attempts: 3, failures: ['TypeError'] });
	});

	it('does not attempt again once an earlier attempt has settled it meanwhile', async () => {
		// The first claim was slow, not lost: it lands while the second is being prepared.
		const settledNow = [false, true];
		let attempts = 0;
		const result = await claimUntilSettled({
			maxAttempts: 3,
			isSettledNow: async () => settledNow.shift() ?? true,
			attempt: async () => {
				attempts += 1;
			},
			isSettledAfterAttempt: async () => false,
		});
		expect(attempts).toBe(1);
		expect(result).toEqual({ settled: true, attempts: 1, failures: [] });
	});

	it('does not swallow a failed reading of the state: only an attempt may fail and be tried again', async () => {
		await expect(
			claimUntilSettled({
				maxAttempts: 3,
				isSettledNow: async () => {
					throw new Error('state could not be read');
				},
				attempt: async () => {},
				isSettledAfterAttempt: async () => false,
			}),
		).rejects.toThrow(/state could not be read/);
	});

	it('reads the state once more after the last attempt: a claim can land just after its wait ended', async () => {
		// Read before the one attempt (not settled), then after its wait ran out (settled).
		const settledNow = [false, true];
		const result = await claimUntilSettled({
			maxAttempts: 1,
			isSettledNow: async () => settledNow.shift() ?? true,
			attempt: async () => {},
			isSettledAfterAttempt: async () => false,
		});
		expect(result).toEqual({ settled: true, attempts: 1, failures: [] });
	});

	it('gives up after the last attempt and says it is not settled', async () => {
		let attempts = 0;
		const result = await claimUntilSettled({
			maxAttempts: 3,
			isSettledNow: async () => false,
			attempt: async () => {
				attempts += 1;
			},
			isSettledAfterAttempt: async () => false,
		});
		expect(attempts).toBe(3);
		expect(result).toEqual({ settled: false, attempts: 3, failures: [] });
	});
});

describe('refundReadiness', () => {
	const createdAtS = 1_000;
	const refundTimeoutS = 3_600;
	const uiTimeoutMs = 3_600_000;
	// The dApp offers the refund only this long after the hour (REFUND_UNLOCK_MARGIN_MS).
	const uiMarginMs = 30_000;
	const uiOpensAtMs = (createdAtS + refundTimeoutS) * 1000 + uiMarginMs;

	it('never reports zero UI time remaining while the UI gate is still shut', () => {
		// The dApp's gate is strict (>), so at the exact boundary it is shut for one more ms.
		const r = refundReadiness({
			chainTimeS: createdAtS + refundTimeoutS,
			createdAtS,
			refundTimeoutS,
			nowMs: uiOpensAtMs,
			uiTimeoutMs,
			uiMarginMs,
		});
		expect(r.uiReady).toBe(false);
		expect(r.uiRemainingMs).toBe(1);
	});

	// The button waits a margin past the hour, so a spec that waited only for the hour would look
	// for it too soon.
	it('keeps the UI gate shut just after the hour, until the margin has passed', () => {
		const r = refundReadiness({
			chainTimeS: createdAtS + refundTimeoutS + 1,
			createdAtS,
			refundTimeoutS,
			nowMs: (createdAtS + refundTimeoutS) * 1000 + 1,
			uiTimeoutMs,
			uiMarginMs,
		});
		expect(r.chainReady).toBe(true);
		expect(r.uiReady).toBe(false);
		expect(r.uiRemainingMs).toBe(uiMarginMs - 1);
	});

	it('is not ready before the chain window closes, even if the UI gate is open', () => {
		const r = refundReadiness({
			chainTimeS: createdAtS + refundTimeoutS - 1,
			createdAtS,
			refundTimeoutS,
			nowMs: uiOpensAtMs + 5_000,
			uiTimeoutMs,
			uiMarginMs,
		});
		expect(r.chainReady).toBe(false);
		expect(r.uiReady).toBe(true);
		expect(r.ready).toBe(false);
		expect(r.chainRemainingS).toBe(1);
	});

	it('is not ready while only the wall-clock gate is closed', () => {
		const r = refundReadiness({
			chainTimeS: createdAtS + refundTimeoutS + 60,
			createdAtS,
			refundTimeoutS,
			nowMs: (createdAtS + refundTimeoutS - 10) * 1000,
			uiTimeoutMs,
			uiMarginMs,
		});
		expect(r.chainReady).toBe(true);
		expect(r.uiReady).toBe(false);
		expect(r.ready).toBe(false);
		expect(r.uiRemainingMs).toBe(10_000 + uiMarginMs);
	});

	it('is ready only when both gates are open, with zero remaining time', () => {
		const r = refundReadiness({
			chainTimeS: createdAtS + refundTimeoutS,
			createdAtS,
			refundTimeoutS,
			nowMs: uiOpensAtMs + 1,
			uiTimeoutMs,
			uiMarginMs,
		});
		expect(r.ready).toBe(true);
		expect(r.chainRemainingS).toBe(0);
		expect(r.uiRemainingMs).toBe(0);
	});

	it('refuses a UI timeout that disagrees with the contract window', () => {
		expect(() =>
			refundReadiness({
				chainTimeS: 0,
				createdAtS,
				refundTimeoutS,
				nowMs: 0,
				uiTimeoutMs: 60_000,
				uiMarginMs,
			}),
		).toThrow(/UI refund window/);
	});
});

describe('oracleDownSkipReason', () => {
	it('returns no reason only when the runner exported E2E_RESILIENCE_ORACLE_DOWN=1', () => {
		expect(oracleDownSkipReason({ E2E_RESILIENCE_ORACLE_DOWN: '1' })).toBeUndefined();
	});

	it('explains the skip for every other value', () => {
		for (const env of [
			{},
			{ E2E_RESILIENCE_ORACLE_DOWN: '0' },
			{ E2E_RESILIENCE_ORACLE_DOWN: 'true' },
		]) {
			expect(oracleDownSkipReason(env)).toMatch(/E2E_RESILIENCE_ORACLE_DOWN=1/);
		}
	});
});

describe('evidence directory and writer', () => {
	let dir: string | undefined;
	afterEach(() => {
		if (dir) rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	});

	it('is disabled when E2E_RESILIENCE_EVIDENCE_DIR is unset or empty', () => {
		expect(evidenceDirFrom({})).toBeUndefined();
		expect(evidenceDirFrom({ E2E_RESILIENCE_EVIDENCE_DIR: '' })).toBeUndefined();
		expect(evidenceDirFrom({ E2E_RESILIENCE_EVIDENCE_DIR: '/x/y' })).toBe('/x/y');
	});

	it('writes the evidence JSON, keeping transaction hashes', () => {
		dir = mkdtempSync(path.join(tmpdir(), 'resilience-evidence-'));
		const file = writeResilienceEvidence({
			dir,
			name: 'expiry',
			evidence: { setLimit: { txHash: TX_HASH, block: 12 }, pendingEscrowCount: '0' },
			secrets: [],
		});
		expect(file).toBe(path.join(dir, 'expiry.json'));
		expect(JSON.parse(readFileSync(file!, 'utf8'))).toEqual({
			setLimit: { txHash: TX_HASH, block: 12 },
			pendingEscrowCount: '0',
		});
	});

	it('refuses a private-key-shaped field by name, without printing its value', () => {
		dir = mkdtempSync(path.join(tmpdir(), 'resilience-evidence-'));
		expect(() =>
			writeResilienceEvidence({
				dir: dir!,
				name: 'bad',
				evidence: { treasury: { privateKey: TX_HASH } },
				secrets: [],
			}),
		).toThrow(/treasury\.privateKey/);
	});

	it('refuses an unprefixed 32-byte hex value (a seed or a key without 0x)', () => {
		dir = mkdtempSync(path.join(tmpdir(), 'resilience-evidence-'));
		const raw = 'cd'.repeat(32);
		expect(() =>
			writeResilienceEvidence({ dir: dir!, name: 'bad', evidence: { note: raw }, secrets: [] }),
		).toThrow(/note/);
	});

	it('refuses any value that contains a registered secret', () => {
		dir = mkdtempSync(path.join(tmpdir(), 'resilience-evidence-'));
		const secret = 'https://rpc.example.test/v1/SECRETKEY123';
		expect(() =>
			writeResilienceEvidence({
				dir: dir!,
				name: 'bad',
				evidence: { detail: `failed at ${secret}` },
				secrets: [secret],
			}),
		).toThrow(/detail/);
	});

	it('refuses a URL carrying a path, since provider URLs embed their key there', () => {
		dir = mkdtempSync(path.join(tmpdir(), 'resilience-evidence-'));
		expect(() =>
			writeResilienceEvidence({
				dir: dir!,
				name: 'bad',
				// A neutral field name, so the value check is what refuses it (not the key-name guard).
				evidence: { server: 'https://provider.example.test/key/abc' },
				secrets: [],
			}),
		).toThrow(/server/);
	});

	it('writes nothing when the evidence directory is not configured', () => {
		expect(
			writeResilienceEvidence({ dir: undefined, name: 'x', evidence: {}, secrets: [] }),
		).toBeUndefined();
	});
});

describe('PaymentRefunded log matching', () => {
	it('builds the event topics for one escrow id', () => {
		const [topic0, topic1] = paymentRefundedTopics(7n);
		expect(topic0).toBe(keccak256(toHex('PaymentRefunded(uint256)')));
		expect(topic1).toBe(`0x${'0'.repeat(63)}7`);
	});

	it('matches the PaymentRefunded event in the synced escrow ABI, so an ABI change fails here', () => {
		// The hand-written signature is checked against the artifact `sync-contracts` copies in.
		const topics = encodeEventTopics({
			abi: escrowArtifact.abi as Abi,
			eventName: 'PaymentRefunded',
			args: { escrowId: 7n },
		});
		expect(topics).toEqual(paymentRefundedTopics(7n));
	});

	it('matches only the log for that escrow id', () => {
		const log = { topics: paymentRefundedTopics(7n) as string[] };
		expect(isPaymentRefundedLog(log, 7n)).toBe(true);
		expect(isPaymentRefundedLog(log, 8n)).toBe(false);
		expect(isPaymentRefundedLog({ topics: [] }, 7n)).toBe(false);
	});
});

describe('refund proof from a transaction receipt', () => {
	const ESCROW = '0x36ec08471F2B995024967204D7542713CfaF5Fa4';
	const refundLog = (address: string, escrowId: bigint) => ({
		address,
		topics: paymentRefundedTopics(escrowId) as string[],
	});

	it('finds the PaymentRefunded log the escrow emitted for this escrow id', () => {
		const logs = [
			{ address: '0x0000000000000000000000000000000000000001', topics: ['0xaa'] },
			refundLog(ESCROW.toLowerCase(), 7n),
		];
		expect(findPaymentRefundedLog(logs, ESCROW, 7n)).toBe(logs[1]);
	});

	it('ignores a refund for another escrow id', () => {
		expect(findPaymentRefundedLog([refundLog(ESCROW, 8n)], ESCROW, 7n)).toBeUndefined();
	});

	it('ignores the same event emitted by another contract', () => {
		const other = '0x0000000000000000000000000000000000000002';
		expect(findPaymentRefundedLog([refundLog(other, 7n)], ESCROW, 7n)).toBeUndefined();
	});

	it('returns undefined for a receipt with no logs', () => {
		expect(findPaymentRefundedLog([], ESCROW, 7n)).toBeUndefined();
	});

	it('builds the proof from a successful receipt that carries the refund log', () => {
		const receipt = {
			blockNumber: '0x369da3c',
			status: '0x1',
			transactionHash: '0xABC',
			logs: [refundLog(ESCROW, 7n)],
		};
		expect(refundProofFromReceiptData(receipt, '0xabc', ESCROW, 7n)).toEqual({
			transactionHash: '0xabc',
			blockNumber: 57268796n,
		});
	});

	it('gives no proof for an unmined, reverted, mismatched or unrelated transaction', () => {
		const ok = {
			blockNumber: '0x1',
			status: '0x1',
			transactionHash: '0xabc',
			logs: [refundLog(ESCROW, 7n)],
		};
		expect(refundProofFromReceiptData(null, '0xabc', ESCROW, 7n)).toBeUndefined();
		expect(
			refundProofFromReceiptData({ ...ok, status: '0x0' }, '0xabc', ESCROW, 7n),
		).toBeUndefined();
		expect(refundProofFromReceiptData(ok, '0xdef', ESCROW, 7n)).toBeUndefined();
		expect(refundProofFromReceiptData(ok, '0xabc', ESCROW, 8n)).toBeUndefined();
	});
});

describe('no block-range log queries in the resilience helpers and specs', () => {
	// Run day 2026-11-11: the first real R-REFUND-01 refunded through the dApp and then failed
	// on `eth_getLogs` — the prompt-to-refund window is ~18,000 Base Sepolia blocks and the
	// provider's free tier caps a log query at 10. The refund is proven from its receipt.
	it('eth_getLogs does not appear in any resilience source file', () => {
		// Driven from the filesystem, so a new resilience helper or spec is covered on arrival.
		const sources = (dir: string): string[] =>
			readdirSync(path.resolve(process.cwd(), dir))
				.filter(f => f.startsWith('resilience') && f.endsWith('.ts') && !f.endsWith('.test.ts'))
				.map(f => `${dir}/${f}`);
		const files = [...sources('e2e/helpers'), ...sources('e2e/specs')];
		expect(files.length).toBeGreaterThanOrEqual(4);
		const offenders = files.filter(f =>
			readFileSync(path.resolve(process.cwd(), f), 'utf8').includes('eth_getLogs'),
		);
		expect(offenders).toEqual([]);
	});
});

describe('resilience budgets', () => {
	it('testnet polls a refund gently, every 30 s', () => {
		expect(RESILIENCE_BUDGETS.testnet.refundPollMs).toBe(30_000);
	});

	it('testnet refund test timeout covers the full 1 h window plus the surrounding round-trips', () => {
		expect(RESILIENCE_BUDGETS.testnet.refundTestTimeoutMs).toBeGreaterThanOrEqual(75 * 60_000);
	});

	it('testnet expiry margin is a positive number of seconds past expiresAt', () => {
		expect(RESILIENCE_BUDGETS.testnet.expiryMarginS).toBeGreaterThan(0);
	});
});
