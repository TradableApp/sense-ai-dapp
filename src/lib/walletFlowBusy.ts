/**
 * Whether a wallet flow is under way right now: a transaction being sent or confirmed, or the
 * session key's signature being asked for. A page reload then aborts it.
 *
 * `UpdatePrompt` works this out from live state (pending mutations and the session status) and
 * publishes it here, so code outside React can ask before it reloads the page, and wait for the
 * flow to end: the stale-build recovery in `staleChunkReload.ts`. Not busy until something says
 * otherwise, and not busy again when the publisher unmounts (a crash that takes the app down
 * leaves nothing to say a flow is still under way).
 */
let isBusy = false;
let waiters: Array<() => void> = [];

export function setWalletFlowBusy(next: boolean): void {
	isBusy = next;
	if (next) return;
	const ended = waiters;
	waiters = [];
	ended.forEach(resolve => resolve());
}

export function isWalletFlowBusy(): boolean {
	return isBusy;
}

/** Resolves once no wallet flow is under way: at once when none is. */
export function whenWalletFlowIdle(): Promise<void> {
	if (!isBusy) return Promise.resolve();
	return new Promise(resolve => {
		waiters.push(resolve);
	});
}
