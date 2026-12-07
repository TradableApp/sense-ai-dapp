// @vitest-environment node
import { type Hex, parseTransaction } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerKey, sendSigned } from './keyring';
import type { TestnetConfig } from '../helpers/chain';

const cfg: TestnetConfig = {
	chain: 'testnet',
	chainId: 84532,
	rpcUrl: 'https://base-sepolia.g.alchemy.com/v2/not-a-real-key',
	tokenAddress: '0xD77FF82e661C3838a59ea78bbF31F8c4c2BD8A80',
	escrowAddress: '0x36ec08471F2b995024967204D7542713cFaf5Fa4',
	agentAddress: '0x4a0C7e5807f9174499a8F56F2C69c61b39a4c64D',
	baseUrl: 'https://sense-ai-app-garrick.web.app',
	treasuryAddress: '0xA0AbBe63967f1EDF753Ad7557904Ef1410179c6B',
	treasuryPrivateKey: `0x${'11'.repeat(32)}`,
	seed: 'ab'.repeat(32),
	accountsFile: '/tmp/accounts.json',
	prefundedCount: 1,
};

vi.mock('../helpers/chain', () => ({ getChainConfig: () => cfg }));

const TO = '0x36ec08471F2b995024967204D7542713cFaf5Fa4';

/** A node whose pending count for the sender is `pending.value`, and whose broadcasts go as told. */
function stubNode(pending: { value: number }, broadcasts: Array<'lost' | 'accepted'>) {
	const signedNonces: number[] = [];
	const fetchMock = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
		const { id, method, params } = JSON.parse(String(init?.body)) as {
			id: number;
			method: string;
			params: unknown[];
		};
		const answer = (result: unknown) =>
			new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
				headers: { 'Content-Type': 'application/json' },
			});
		if (method === 'eth_chainId') return answer('0x14a34');
		if (method === 'eth_getTransactionCount') return answer(`0x${pending.value.toString(16)}`);
		if (method === 'eth_sendRawTransaction') {
			signedNonces.push(parseTransaction(params[0] as Hex).nonce ?? -1);
			if (broadcasts.shift() === 'lost') throw new TypeError('fetch failed');
			pending.value += 1;
			return answer(`0x${'ee'.repeat(32)}`);
		}
		throw new Error(`unexpected rpc ${method}`);
	});
	vi.stubGlobal('fetch', fetchMock);
	return signedNonces;
}

const freshSender = (): string => {
	const key = generatePrivateKey();
	const { address } = privateKeyToAccount(key);
	registerKey(address, key);
	return address;
};

const request = (from: string) => ({
	from,
	to: TO,
	gas: 21_000n,
	maxFeePerGas: 10n,
	maxPriorityFeePerGas: 10n,
});

describe('sendSigned nonces', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('signs the same nonce again after a broadcast that never reached the node', async () => {
		// A signer that counts its own sends would sign 8 the second time; the node still
		// expects 7, so that transaction would wait behind the gap and never be mined.
		const from = freshSender();
		const signed = stubNode({ value: 7 }, ['lost', 'accepted']);

		await expect(sendSigned(request(from))).rejects.toThrow();
		await sendSigned(request(from));

		expect(signed).toEqual([7, 7]);
	});

	it('moves on by one after a broadcast the node accepted', async () => {
		const from = freshSender();
		const signed = stubNode({ value: 7 }, ['accepted', 'accepted']);

		await sendSigned(request(from));
		await sendSigned(request(from));

		expect(signed).toEqual([7, 8]);
	});

	it('signs the nonce it is given, whatever the count', async () => {
		const from = freshSender();
		const signed = stubNode({ value: 7 }, ['accepted']);

		await sendSigned({ ...request(from), nonce: 3 });

		expect(signed).toEqual([3]);
	});
});
