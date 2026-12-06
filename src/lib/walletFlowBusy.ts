/**
 * Whether a wallet flow is under way right now: a transaction being sent or confirmed, or the
 * session key's signature being asked for. A page reload then aborts it.
 *
 * `UpdatePrompt` works this out from live state (pending mutations and the session status) and
 * publishes it here, so code outside React can ask before it reloads the page: the stale-build
 * recovery in `staleChunkReload.ts`. False until something says otherwise, and false again when
 * the publisher unmounts.
 */
let isBusy = false;

export function setWalletFlowBusy(next: boolean): void {
	isBusy = next;
}

export function isWalletFlowBusy(): boolean {
	return isBusy;
}
