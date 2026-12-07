// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { SWEEP_ROUND_GAP_MS, SWEEP_ROUNDS, sweepInRounds } from './sweepRounds';

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';

describe('sweepInRounds', () => {
	it('sweeps each account once when nothing fails, with no wait', async () => {
		const swept: string[] = [];
		const result = await sweepInRounds({
			addresses: [A, B],
			sweep: async address => {
				swept.push(address);
			},
			sleep: async () => {
				throw new Error('must not sleep');
			},
		});
		expect(swept).toEqual([A, B]);
		expect(result).toEqual({ swept: [A, B], failed: [] });
	});

	it('tries only the accounts that failed again, after a wait, until they are swept', async () => {
		const calls: string[] = [];
		const sleeps: number[] = [];
		let bFailuresLeft = 2;
		const result = await sweepInRounds({
			addresses: [A, B],
			sweep: async address => {
				calls.push(address);
				if (address === B && bFailuresLeft > 0) {
					bFailuresLeft -= 1;
					throw new Error('Unable to connect');
				}
			},
			sleep: async ms => {
				sleeps.push(ms);
			},
		});
		expect(calls).toEqual([A, B, B, B]);
		expect(sleeps).toEqual([SWEEP_ROUND_GAP_MS, SWEEP_ROUND_GAP_MS]);
		expect(result).toEqual({ swept: [A, B], failed: [] });
	});

	it('gives up after the last round and reports each account left with its last error', async () => {
		const sleeps: number[] = [];
		let calls = 0;
		const result = await sweepInRounds({
			addresses: [A],
			sweep: async () => {
				calls += 1;
				throw new Error(`attempt ${calls}`);
			},
			sleep: async ms => {
				sleeps.push(ms);
			},
		});
		expect(calls).toBe(SWEEP_ROUNDS);
		// A wait between rounds, none after the last.
		expect(sleeps).toHaveLength(SWEEP_ROUNDS - 1);
		expect(result.swept).toEqual([]);
		expect(result.failed).toEqual([{ address: A, reason: `attempt ${SWEEP_ROUNDS}` }]);
	});

	it('does not try an account again when its failure is one no repeat can cure', async () => {
		let calls = 0;
		const result = await sweepInRounds({
			addresses: [A, B],
			sweep: async address => {
				if (address === A) {
					calls += 1;
					throw new RangeError('not enough ETH to pay for the token transfer');
				}
			},
			sleep: async () => {
				throw new Error('must not sleep');
			},
			isPermanent: err => err instanceof RangeError,
		});
		expect(calls).toBe(1);
		expect(result).toEqual({
			swept: [B],
			failed: [{ address: A, reason: 'not enough ETH to pay for the token transfer' }],
		});
	});

	it('reports each failed attempt as it happens', async () => {
		const notes: string[] = [];
		let first = true;
		await sweepInRounds({
			addresses: [A],
			sweep: async () => {
				if (first) {
					first = false;
					throw new Error('Unable to connect');
				}
			},
			sleep: async () => {},
			onFailure: (address, round, reason) => notes.push(`${address} ${round} ${reason}`),
		});
		expect(notes).toEqual([`${A} 1 Unable to connect`]);
	});
});
