// @vitest-environment node
//
// The one network-facing property of `rpc()` that can be pinned without a chain: every request
// carries a deadline, so a provider endpoint that neither answers nor refuses fails fast instead
// of holding `waitForReceipt` (and the fund/sweep stages built on it) for the OS TCP timeout.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isRpcResponseError, rpc, rpcRetryDelaysMs } from './chain';

describe('rpc', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('attaches an abort signal to every request so a stalled endpoint cannot hang the caller', async () => {
		const fetchMock = vi.fn(
			async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' })),
		);
		vi.stubGlobal('fetch', fetchMock);

		await expect(rpc('eth_chainId')).resolves.toBe('0x1');

		const [, init] = fetchMock.mock.calls[0] as unknown as [string, Parameters<typeof fetch>[1]];
		expect(init?.signal).toBeInstanceOf(AbortSignal);
	});

	it('retries an idempotent read when the provider times out or errors, then succeeds', async () => {
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(
				Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }),
			)
			.mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }))
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ jsonrpc: '2.0', id: 3, result: '0x2a' })),
			);
		vi.stubGlobal('fetch', fetchMock);

		await expect(rpc('eth_blockNumber', [], { sleep: async () => {} })).resolves.toBe('0x2a');
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it('retries a read when the connection cannot be opened, as the script runtime reports it', async () => {
		// The fund, key and sweep scripts run under Bun, whose fetch rejects with a plain Error
		// carrying a code, not Node's TypeError('fetch failed').
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(
				Object.assign(new Error('Unable to connect. Is the computer able to access the url?'), {
					code: 'ConnectionRefused',
				}),
			)
			.mockRejectedValueOnce(
				Object.assign(new Error('Was there a typo in the url or port?'), {
					code: 'FailedToOpenSocket',
				}),
			)
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ jsonrpc: '2.0', id: 3, result: '0x2a' })),
			);
		vi.stubGlobal('fetch', fetchMock);

		await expect(rpc('eth_getBalance', ['0x0', 'latest'], { sleep: async () => {} })).resolves.toBe(
			'0x2a',
		);
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it.each(['ConnectionClosed', 'ECONNRESET'])(
		'retries a read whose connection was dropped mid-answer (code %s)',
		async code => {
			const fetchMock = vi
				.fn()
				.mockRejectedValueOnce(
					Object.assign(new Error('The socket connection was closed unexpectedly.'), { code }),
				)
				.mockResolvedValueOnce(
					new Response(JSON.stringify({ jsonrpc: '2.0', id: 2, result: '0x2a' })),
				);
			vi.stubGlobal('fetch', fetchMock);

			await expect(rpc('eth_blockNumber', [], { sleep: async () => {} })).resolves.toBe('0x2a');
			expect(fetchMock).toHaveBeenCalledTimes(2);
		},
	);

	it('does not retry an error that is not a network failure', async () => {
		const fetchMock = vi.fn().mockRejectedValue(new Error('unexpected'));
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			rpc('eth_getBalance', ['0x0', 'latest'], { sleep: async () => {} }),
		).rejects.toThrow(/unexpected/);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('never retries a transaction broadcast — a resend could double-spend', async () => {
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(
				Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }),
			);
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			rpc('eth_sendRawTransaction', ['0x00'], { sleep: async () => {} }),
		).rejects.toThrow(/timed out/);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('gives up after three attempts and surfaces the last error', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response('Too many requests', { status: 429 }));
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			rpc('eth_getBalance', ['0x0', 'latest'], { sleep: async () => {} }),
		).rejects.toThrow(/429/);
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it('keeps the code and data the node put beside a JSON-RPC error, and is not retried', async () => {
		const data = { message: 'reverted', data: '0x1234abcd' };
		const fetchMock = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						jsonrpc: '2.0',
						id: 1,
						error: { code: 3, message: 'execution reverted', data },
					}),
				),
		);
		vi.stubGlobal('fetch', fetchMock);

		const err = await rpc('eth_call', [{}, 'latest'], { sleep: async () => {} }).catch(
			(e: unknown) => e,
		);

		expect(isRpcResponseError(err)).toBe(true);
		expect(err).toMatchObject({
			code: 3,
			data,
			message: expect.stringContaining('execution reverted'),
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe('rpc with its own waits', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('makes one more attempt than the waits it is given, sleeping each wait in turn', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response('Bad gateway', { status: 502 }));
		vi.stubGlobal('fetch', fetchMock);
		const sleeps: number[] = [];

		await expect(
			rpc('eth_blockNumber', [], {
				retryDelaysMs: [10, 20, 30],
				sleep: async ms => {
					sleeps.push(ms);
				},
			}),
		).rejects.toThrow(/502/);
		expect(fetchMock).toHaveBeenCalledTimes(4);
		expect(sleeps).toEqual([10, 20, 30]);
	});

	it('still sends a transaction broadcast exactly once', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response('Bad gateway', { status: 502 }));
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			rpc('eth_sendRawTransaction', ['0x00'], { retryDelaysMs: [10, 20], sleep: async () => {} }),
		).rejects.toThrow(/502/);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe('rpcRetryDelaysMs', () => {
	const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

	it('keeps the local chain to two short waits: a local node that is down stays down', () => {
		expect(rpcRetryDelaysMs('localnet')).toEqual([500, 1_000]);
	});

	it('waits out two minutes of outage on testnet, never more than 15 s at a time', () => {
		// Run 20261207T154421Z lost its refund to an outage of between 1.5 and 3 minutes; the two
		// before it lasted seconds. 0.5 + 1 + 2 + 4 + 8 s, then seven waits of 15 s: 120.5 s.
		const delays = rpcRetryDelaysMs('testnet');
		expect(delays.slice(0, 5)).toEqual([500, 1_000, 2_000, 4_000, 8_000]);
		expect(Math.max(...delays)).toBe(15_000);
		expect(sum(delays)).toBe(120_500);
	});
});
