import type { ReactNode } from 'react';

import * as Sentry from '@sentry/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { toast } from 'sonner';
import { sendAndConfirmTransaction } from 'thirdweb';
import { type AbiEvent, decodeEventLog, getAbiItem, toEventSelector } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import agentAbi from '@/lib/abi/EVMAIAgent.json';
import useOneMetadataSend from '@/features/history/useOneMetadataSend';
import useFeeTokenCheck from '@/hooks/useFeeTokenCheck';
import usePromptsSwitch from '@/hooks/usePromptsSwitch';
import { blocksAction } from '@/lib/feeTokenCheck';
import { forgetPaidSendReceiptReports } from '@/lib/paidSendReceiptReport';

import useChatMutations from './useChatMutations';

vi.mock('@sentry/react', async importOriginal => ({
	...(await importOriginal<typeof import('@sentry/react')>()),
	captureException: vi.fn(),
}));
vi.mock('sonner', () => ({
	toast: {
		error: vi.fn(),
		warning: vi.fn(),
		success: vi.fn(),
		info: vi.fn(),
		loading: vi.fn(),
		dismiss: vi.fn(),
	},
}));
vi.mock('thirdweb', () => ({
	getContract: vi.fn((options: { address: string }) => ({ address: options.address })),
	prepareContractCall: vi.fn((options: { method: string }) => ({ method: options.method })),
	sendAndConfirmTransaction: vi.fn(),
}));
vi.mock('thirdweb/react', () => {
	const account = { address: '0x00000000000000000000000000000000000000aa' };
	const wallet = { getChain: () => ({ id: 31337 }), getAccount: () => account };
	return {
		useActiveAccount: () => account,
		useActiveWallet: () => wallet,
		useActiveWalletChain: () => ({ id: 31337 }),
	};
});
vi.mock('thirdweb/rpc', () => ({ eth_getTransactionReceipt: vi.fn(), getRpcClient: vi.fn() }));
vi.mock('viem', async importOriginal => {
	const actual = await importOriginal<typeof import('viem')>();
	return { ...actual, decodeEventLog: vi.fn(actual.decodeEventLog) };
});
vi.mock('@/config/thirdweb', () => ({ client: {} }));
vi.mock('@/config/contracts', async () => {
	const agent = await import('@/lib/abi/EVMAIAgent.json');
	const escrow = await import('@/lib/abi/EVMAIAgentEscrow.json');
	return {
		LOCAL_CHAIN_ID: 31337,
		TESTNET_CHAIN_ID: 84532,
		CONTRACTS: {
			31337: {
				token: { address: '0x00000000000000000000000000000000000000c1', abi: [] },
				agent: { address: '0x00000000000000000000000000000000000000a9', abi: agent.abi },
				escrow: { address: '0x00000000000000000000000000000000000000e5', abi: escrow.abi },
			},
		},
	};
});
vi.mock('@/features/auth/SessionProvider', async importOriginal => ({
	...(await importOriginal<typeof import('@/features/auth/SessionProvider')>()),
	useSession: () => ({ ownerAddress: '0x00000000000000000000000000000000000000aa' }),
}));
vi.mock('@/hooks/useFaucetConfig', () => ({ default: () => ({ data: { amount: 100 } }) }));
vi.mock('@/hooks/useFeeTokenCheck', () => ({ default: vi.fn() }));
vi.mock('@/hooks/usePromptsSwitch', () => ({ default: vi.fn() }));
vi.mock('@/hooks/useOracleKeyCheck', () => ({ default: () => 'unknown' }));
vi.mock('@/lib/escrowFee', async importOriginal => ({
	...(await importOriginal<typeof import('@/lib/escrowFee')>()),
	readEscrowFee: vi.fn(async () => 1n),
}));
vi.mock('@/lib/faucetService', () => ({
	default: vi.fn(),
	awaitFaucetReceipt: vi.fn(),
	DEFAULT_FAUCET_AMOUNT: 100,
	FAUCET_POLL_MS: 2000,
	FAUCET_WAIT_ATTEMPTS: 30,
	FAUCET_WAIT_MS: 60000,
}));
vi.mock('@/lib/crypto', () => ({ encryptData: vi.fn(async () => 'iv.cipher') }));
vi.mock('@/lib/ecies', () => ({ default: vi.fn(async () => new Uint8Array([1, 2, 3, 4])) }));

const OWNER = '0x00000000000000000000000000000000000000aa';
const sessionKey = {} as CryptoKey;

type Mutations = ReturnType<typeof useChatMutations>;

function render() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	const { result } = renderHook(
		() => {
			const mutations = useChatMutations();
			const sendMetadata = useOneMetadataSend(mutations.metadataUpdateMutation.mutate);
			return { mutations, sendMetadata };
		},
		{ wrapper },
	);
	return { result, invalidate };
}

/**
 * Starts the mutation `pick` names with `variables`, as the chat does (`mutate`, with its own
 * `onSuccess`), and gives back what it settled with and whether that `onSuccess` ran.
 */
async function settle(
	pick: (_m: Mutations) => {
		mutate: (_v: never, _o: { onSuccess: () => void; onError: (_e: unknown) => void }) => void;
	},
	variables: unknown,
) {
	const { result, invalidate } = render();
	const onSuccess = vi.fn();
	let outcome: unknown;
	await act(async () => {
		await new Promise<void>(done => {
			pick(result.current.mutations).mutate(variables as never, {
				onSuccess: () => {
					onSuccess();
					done();
				},
				onError: error => {
					outcome = error;
					done();
				},
			});
		});
	});
	return { outcome, onSuccess, invalidate };
}

const PROMPT = {
	conversationId: '1',
	promptText: 'a prompt only its writer reads',
	sessionKey,
	parentId: 2,
	parentCID: 'cid-2',
};
const REGENERATE = {
	conversationId: '1',
	promptMessageId: '2',
	originalAnswerMessageId: '3',
	instructions: '',
	sessionKey,
	promptMessageCID: 'cid-2',
	originalAnswerMessageCID: 'cid-3',
};
const BRANCH = {
	originalConversationId: '1',
	branchPointMessageId: '3',
	originalTitle: 'Title',
	sessionKey,
};

/** A receipt of a transaction that was mined and succeeded, carrying no request event. */
const MINED_WITHOUT_REQUEST = { status: 'success', logs: [] };

const warned = () => vi.mocked(toast.warning).mock.calls;
const reports = () => vi.mocked(Sentry.captureException).mock.calls;

beforeEach(() => {
	vi.clearAllMocks();
	forgetPaidSendReceiptReports();
	vi.mocked(useFeeTokenCheck).mockReturnValue({
		verdict: 'ok',
		blocks: action => blocksAction('ok', action),
	});
	vi.mocked(usePromptsSwitch).mockReturnValue({ status: 'open' });
	vi.stubEnv('VITE_ORACLE_PUBLIC_KEY', '0x04abcd');
	vi.spyOn(window.crypto.subtle, 'exportKey').mockResolvedValue(new ArrayBuffer(32));
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.mocked(sendAndConfirmTransaction).mockResolvedValue(MINED_WITHOUT_REQUEST as never);
});

afterEach(() => {
	cleanup();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

// The transaction was mined and succeeded, so the fee may have been paid, but the receipt holds
// no request event to read the ids from. It is told as sent, not as failed or "Not Sent", so the
// user does not pay again by reflex, and the history is asked for again as for a send whose
// receipt did not come.
describe('a paid send mined with no request event in its receipt', () => {
	it.each([
		[
			'a prompt',
			(m: Mutations) => m.initiatePromptMutation,
			PROMPT,
			'send message',
			'prompt',
			[['messages', '1', OWNER]],
		],
		[
			'a regenerate',
			(m: Mutations) => m.regenerateMutation,
			REGENERATE,
			'regenerate response',
			'regenerate',
			[['messages', '1', OWNER]],
		],
		[
			'a branch',
			(m: Mutations) => m.branchConversationMutation,
			BRANCH,
			'branch conversation',
			'branch',
			[],
		],
	])(
		'%s warns that it was sent and may still appear, and asks for the history again',
		async (_name, pick, variables, action, kind, messageKeys) => {
			const { outcome, onSuccess, invalidate } = await settle(pick as never, variables);

			expect(outcome).toBeInstanceOf(Error);
			expect((outcome as Error).name).toBe('TransactionNotConfirmedError');
			expect(outcome).toMatchObject({ action, reason: 'request-not-found' });

			expect(toast.error).not.toHaveBeenCalled();
			expect(toast.success).not.toHaveBeenCalled();
			expect(warned().map(([shown]) => shown)).toEqual(['Sent, Request Not Found']);
			const { description } = warned()[0][1] as { description: string };
			expect(description).toMatch(/transaction was confirmed/i);
			expect(description).toMatch(/may still appear in your history/i);
			expect(description).toMatch(/would pay again/i);
			expect(description).not.toMatch(/not confirmed yet|not sent|fail/i);

			expect(onSuccess).not.toHaveBeenCalled();
			expect(decodeEventLog).not.toHaveBeenCalled();
			expect(invalidate).toHaveBeenCalledWith({ queryKey: ['usagePlan'] });
			expect(invalidate).toHaveBeenCalledWith({
				queryKey: ['conversations', sessionKey, OWNER],
			});
			messageKeys.forEach(queryKey => expect(invalidate).toHaveBeenCalledWith({ queryKey }));
			expect(console.error).not.toHaveBeenCalled();

			expect(reports()).toHaveLength(1);
			const [error, context] = reports()[0];
			expect(context).toEqual({
				tags: { check: 'paid-send-receipt', send: kind },
				fingerprint: ['paid-send-receipt', kind],
			});
			const sent = JSON.stringify([String(error), (error as Error).name, context]);
			expect(sent).not.toMatch(/only its writer|0x0{10}|Title|cid-/);
		},
	);

	it('reports once per page load for each kind of send', async () => {
		await settle(m => m.initiatePromptMutation as never, PROMPT);
		await settle(m => m.initiatePromptMutation as never, PROMPT);
		await settle(m => m.branchConversationMutation as never, BRANCH);

		expect(
			reports().map(([, context]) => (context as { tags: { send: string } }).tags.send),
		).toEqual(['prompt', 'branch']);
	});

	it('a log from another contract is not the request event', async () => {
		vi.mocked(sendAndConfirmTransaction).mockResolvedValue({
			status: 'success',
			logs: [
				{ address: '0x0000000000000000000000000000000000000001', topics: ['0x00'], data: '0x' },
			],
		} as never);

		const { outcome } = await settle(m => m.branchConversationMutation as never, BRANCH);

		expect(outcome).toMatchObject({ reason: 'request-not-found' });
	});
});

const AGENT = '0x00000000000000000000000000000000000000a9';
const topicOf = (name: string) =>
	toEventSelector(getAbiItem({ abi: agentAbi.abi, name }) as AbiEvent);

const SENDS = [
	['a prompt', (m: Mutations) => m.initiatePromptMutation, PROMPT, 'PromptSubmitted'],
	['a regenerate', (m: Mutations) => m.regenerateMutation, REGENERATE, 'RegenerationRequested'],
	['a branch', (m: Mutations) => m.branchConversationMutation, BRANCH, 'BranchRequested'],
] as const;

// The request event is there but cannot be read: still mined, so still told as sent.
describe('a paid send whose request event cannot be read', () => {
	it.each(SENDS)(
		'%s whose event does not decode is told as sent',
		async (_name, pick, variables, eventName) => {
			vi.mocked(sendAndConfirmTransaction).mockResolvedValue({
				status: 'success',
				logs: [{ address: AGENT, topics: [topicOf(eventName)], data: '0x' }],
			} as never);

			const { outcome, onSuccess } = await settle(pick as never, variables);

			expect(outcome).toMatchObject({ reason: 'request-not-found' });
			expect(warned().map(([shown]) => shown)).toEqual(['Sent, Request Not Found']);
			expect(toast.error).not.toHaveBeenCalled();
			expect(console.error).not.toHaveBeenCalled();
			expect(onSuccess).not.toHaveBeenCalled();
			expect(reports()).toHaveLength(1);
		},
	);

	it.each(SENDS)(
		'%s whose event decodes without its ids is told as sent',
		async (_name, pick, variables, eventName) => {
			vi.mocked(sendAndConfirmTransaction).mockResolvedValue({
				status: 'success',
				logs: [{ address: AGENT, topics: [topicOf(eventName)], data: '0x' }],
			} as never);
			vi.mocked(decodeEventLog).mockReturnValueOnce({ eventName, args: {} } as never);

			const { outcome, onSuccess } = await settle(pick as never, variables);

			expect(outcome).toMatchObject({ reason: 'request-not-found' });
			expect(warned().map(([shown]) => shown)).toEqual(['Sent, Request Not Found']);
			expect(toast.error).not.toHaveBeenCalled();
			expect(console.error).not.toHaveBeenCalled();
			expect(onSuccess).not.toHaveBeenCalled();
		},
	);
});

// A prompt's or regeneration's fee is held by the escrow, so it can be refunded if what was
// asked for never appears. A branch's fee is paid, not held, so nothing is promised for it.
describe('how the fee comes back for a send whose request was not found', () => {
	it.each([
		['a prompt', (m: Mutations) => m.initiatePromptMutation, PROMPT],
		['a regenerate', (m: Mutations) => m.regenerateMutation, REGENERATE],
	])('%s says a refund can be claimed an hour after it was sent', async (_name, pick, variables) => {
		await settle(pick as never, variables);

		const { description } = warned()[0][1] as { description: string };
		expect(description).toMatch(/held by the escrow/i);
		expect(description).toMatch(/refund .*an hour after it was sent/i);
		expect(description).toMatch(/Dashboard/);
	});

	it('a branch promises no refund', async () => {
		await settle(m => m.branchConversationMutation as never, BRANCH);

		const { description } = warned()[0][1] as { description: string };
		expect(description).not.toMatch(/refund|escrow/i);
	});
});
