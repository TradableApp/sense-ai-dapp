import { afterEach, describe, expect, it } from 'vitest';

import { isWalletFlowBusy, setWalletFlowBusy, whenWalletFlowIdle } from '@/lib/walletFlowBusy';

afterEach(() => {
	setWalletFlowBusy(false);
});

describe('walletFlowBusy', () => {
	it('is not busy until something says so', () => {
		expect(isWalletFlowBusy()).toBe(false);
	});

	it('answers at once when no flow is under way', async () => {
		await expect(whenWalletFlowIdle()).resolves.toBeUndefined();
	});

	it('answers every waiter once the flow has ended, and not before', async () => {
		setWalletFlowBusy(true);
		const ended: string[] = [];
		const first = whenWalletFlowIdle().then(() => ended.push('first'));
		const second = whenWalletFlowIdle().then(() => ended.push('second'));

		setWalletFlowBusy(true);
		await Promise.resolve();
		expect(ended).toEqual([]);

		setWalletFlowBusy(false);
		await Promise.all([first, second]);
		expect(ended).toEqual(['first', 'second']);
	});
});
