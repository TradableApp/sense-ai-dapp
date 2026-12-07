/**
 * The sweep's retry rule, apart from the chain so it can be tested.
 *
 * A sweep is the last thing a run does with its seed: the runner makes the seed for one run and
 * it is gone when the runner exits, so an account not swept then keeps its funds for good. One
 * attempt per account lost three accounts to a network outage of a few seconds (cold resilience
 * run 20261207T125744Z). Accounts that fail are therefore tried again in rounds, with a wait
 * between rounds long enough for a connection to come back and for a transfer sent in the
 * failed attempt to be mined, so the next attempt plans from the balances it left.
 */

/** Attempts per account, the first included. */
export const SWEEP_ROUNDS = 6;
/** Wait between rounds. Five waits: an outage of up to 2.5 minutes is ridden out. */
export const SWEEP_ROUND_GAP_MS = 30_000;

export interface SweepFailure {
	address: string;
	/** The last attempt's error message. */
	reason: string;
}

export interface SweepRoundsResult {
	swept: string[];
	failed: SweepFailure[];
}

export interface SweepInRoundsOptions {
	addresses: readonly string[];
	/** Sweeps one account; throws when it could not. Must plan from the account's balances now. */
	sweep: (_address: string) => Promise<void>;
	sleep: (_ms: number) => Promise<void>;
	/** Failures no repeat can cure (an account that cannot pay for its sweep): not tried again. */
	isPermanent?: (_err: unknown) => boolean;
	/** Told of each failed attempt (`round` counts from 1). */
	onFailure?: (_address: string, _round: number, _reason: string) => void;
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Sweep every account, trying the ones that fail again, up to `SWEEP_ROUNDS` times each. */
export async function sweepInRounds({
	addresses,
	sweep,
	sleep,
	onFailure,
	isPermanent,
}: SweepInRoundsOptions): Promise<SweepRoundsResult> {
	const sweptSet = new Set<string>();
	let pending: SweepFailure[] = addresses.map(address => ({ address, reason: '' }));
	const givenUp: SweepFailure[] = [];
	for (let round = 1; round <= SWEEP_ROUNDS && pending.length > 0; round++) {
		// A wait before every round but the first.
		if (round > 1) await sleep(SWEEP_ROUND_GAP_MS);
		const stillFailing: SweepFailure[] = [];
		for (const { address } of pending) {
			try {
				// One account at a time: each pays its own gas and the order is the report's.
				await sweep(address);
				sweptSet.add(address);
			} catch (err) {
				const reason = reasonOf(err);
				onFailure?.(address, round, reason);
				(isPermanent?.(err) ? givenUp : stillFailing).push({ address, reason });
			}
		}
		pending = stillFailing;
	}
	const failedBy = new Map([...givenUp, ...pending].map(failure => [failure.address, failure]));
	return {
		swept: addresses.filter(address => sweptSet.has(address)),
		failed: addresses.flatMap(address => failedBy.get(address) ?? []),
	};
}
