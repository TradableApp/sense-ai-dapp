import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { prepareContractCall, sendAndConfirmTransaction } from 'thirdweb';
import {
	type Abi,
	type AbiFunction,
	decodeFunctionData,
	encodeFunctionData,
	toFunctionSignature,
	toHex,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import useFeeTokenCheck from '@/hooks/useFeeTokenCheck';
import usePromptsSwitch from '@/hooks/usePromptsSwitch';
import EVMAIAgentEscrowABI from '@/lib/abi/EVMAIAgentEscrow.json';
import { type EscrowFeeKind, readEscrowFee } from '@/lib/escrowFee';

import useChatMutations from './useChatMutations';

// Every call is prepared with a cast that turns off thirdweb's type check of the method and its
// arguments, so nothing else stops two ids from trading places, or the synced ABI from changing
// its order under the dApp. These tests encode what each mutation hands to `prepareContractCall`
// against the synced escrow ABI and read every value back by the ABI's own parameter name.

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
	return { useActiveAccount: () => account, useActiveWallet: () => wallet };
});
vi.mock('thirdweb/rpc', () => ({ eth_getTransactionReceipt: vi.fn(), getRpcClient: vi.fn() }));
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
vi.mock('@/hooks/useFaucetConfig', () => ({ default: () => ({ data: { amount: 100 } }) }));
vi.mock('@/hooks/useFeeTokenCheck', () => ({ default: vi.fn() }));
vi.mock('@/hooks/useOracleKeyCheck', () => ({ default: () => 'unknown' }));
vi.mock('@/hooks/usePromptsSwitch', () => ({ default: vi.fn() }));
vi.mock('@/lib/faucetService', () => ({
	default: vi.fn(),
	awaitFaucetReceipt: vi.fn(),
	DEFAULT_FAUCET_AMOUNT: 100,
	FAUCET_POLL_MS: 2000,
	FAUCET_WAIT_ATTEMPTS: 30,
	FAUCET_WAIT_MS: 60000,
}));
// The payload and the wrapped key differ, so a call that swapped the two bytes arguments fails.
vi.mock('@/lib/crypto', () => ({ encryptData: vi.fn(async () => 'sealed-payload') }));
vi.mock('@/lib/ecies', () => ({ default: vi.fn(async () => new Uint8Array([0xde, 0xad, 0xbe])) }));
vi.mock('@/lib/escrowFee', async importOriginal => ({
	...(await importOriginal<typeof import('@/lib/escrowFee')>()),
	readEscrowFee: vi.fn(),
}));

const ESCROW_ABI = EVMAIAgentEscrowABI.abi as Abi;
const sessionKey = {} as CryptoKey;

const PAYLOAD = toHex(new TextEncoder().encode('sealed-payload'));
const WRAPPED_KEY = toHex(new Uint8Array([0xde, 0xad, 0xbe]));

// Each fee differs from every id below, so a fee that took an id's place is told apart.
const FEES: Record<EscrowFeeKind, bigint> = {
	prompt: 9001n,
	branch: 9002n,
	metadata: 9003n,
	cancellation: 9004n,
};

type Mutations = ReturnType<typeof useChatMutations>;

/**
 * Every transaction the chat prepares, started with ids that all differ, and the value each ABI
 * parameter must carry.
 */
const CALLS: {
	name: string;
	functionName: string;
	run: (_m: Mutations) => Promise<unknown>;
	expected: Record<string, unknown>;
}[] = [
	{
		name: 'sending a prompt',
		functionName: 'initiatePrompt',
		run: m =>
			m.initiatePromptMutation.mutateAsync({
				conversationId: '41',
				promptText: 'hello',
				sessionKey,
				parentId: 42,
				parentCID: 'cid-42',
			}),
		expected: {
			_conversationId: 41n,
			_encryptedPayload: PAYLOAD,
			_roflEncryptedKey: WRAPPED_KEY,
			_maxFee: FEES.prompt,
		},
	},
	{
		name: 'regenerating an answer',
		functionName: 'initiateRegeneration',
		run: m =>
			m.regenerateMutation.mutateAsync({
				conversationId: '51',
				promptMessageId: '52',
				originalAnswerMessageId: '53',
				instructions: '',
				sessionKey,
				promptMessageCID: 'cid-52',
				originalAnswerMessageCID: 'cid-53',
			}),
		expected: {
			_conversationId: 51n,
			_promptMessageId: 52n,
			_previousAnswerMessageId: 53n,
			_encryptedPayload: PAYLOAD,
			_roflEncryptedKey: WRAPPED_KEY,
			_maxFee: FEES.prompt,
		},
	},
	{
		name: 'branching a conversation',
		functionName: 'initiateBranch',
		run: m =>
			m.branchConversationMutation.mutateAsync({
				originalConversationId: '61',
				branchPointMessageId: '62',
				originalTitle: 'Title',
				sessionKey,
			}),
		expected: {
			_originalConversationId: 61n,
			_branchPointMessageId: 62n,
			_encryptedPayload: PAYLOAD,
			_roflEncryptedKey: WRAPPED_KEY,
			_maxFee: FEES.branch,
		},
	},
	{
		name: 'renaming or deleting a conversation',
		functionName: 'initiateMetadataUpdate',
		run: m =>
			m.metadataUpdateMutation.mutateAsync({
				conversationId: '71',
				title: 'New title',
				isDeleted: false,
				sessionKey,
			}),
		expected: {
			_conversationId: 71n,
			_encryptedPayload: PAYLOAD,
			_roflEncryptedKey: WRAPPED_KEY,
			_maxFee: FEES.metadata,
		},
	},
	{
		name: 'cancelling a prompt',
		functionName: 'cancelPrompt',
		run: m => m.cancelPromptMutation.mutateAsync({ answerMessageId: '81' }),
		expected: { _answerMessageId: 81n, _maxFee: FEES.cancellation },
	},
	{
		name: 'claiming a refund',
		functionName: 'processRefund',
		run: m => m.processRefundMutation.mutateAsync({ answerMessageId: '91' }),
		expected: { _answerMessageId: 91n },
	},
];

function abiFunctionsNamed(name: string): AbiFunction[] {
	return ESCROW_ABI.filter(
		(item): item is AbiFunction => item.type === 'function' && item.name === name,
	);
}

/** The ABI's canonical signature: name and input types in order, no parameter names. */
function canonicalSignature(fn: AbiFunction): string {
	return `${fn.name}(${fn.inputs.map(input => input.type).join(',')})`;
}

/** The signature a method string names, whether it is a bare name, a signature or a declaration. */
function signatureOfMethod(method: string, abiFunction: AbiFunction): string {
	if (!method.includes('(')) return canonicalSignature(abiFunction);
	return toFunctionSignature(method.startsWith('function ') ? method : `function ${method}`);
}

async function preparedBy(run: (_m: Mutations) => Promise<unknown>) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	const { result } = renderHook(() => useChatMutations(), { wrapper });
	// The receipt carries no event, so each mutation fails after preparing: only the call matters.
	await act(async () => {
		await run(result.current).catch(() => undefined);
	});
	expect(prepareContractCall).toHaveBeenCalledTimes(1);
	return vi.mocked(prepareContractCall).mock.calls[0][0] as unknown as {
		method: string;
		params: unknown[];
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(useFeeTokenCheck).mockReturnValue({ verdict: 'ok', blocks: () => false });
	vi.mocked(usePromptsSwitch).mockReturnValue({ status: 'open' });
	vi.mocked(readEscrowFee).mockImplementation(async (_chain, _escrow, kind) => FEES[kind]);
	vi.stubEnv('VITE_ORACLE_PUBLIC_KEY', '0x04abcd');
	vi.spyOn(window.crypto.subtle, 'exportKey').mockResolvedValue(new ArrayBuffer(32));
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.mocked(sendAndConfirmTransaction).mockResolvedValue({ status: 'success', logs: [] } as never);
});

afterEach(() => {
	cleanup();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe('each escrow call the chat prepares matches the synced ABI', () => {
	it('the table covers every escrow function the chat sends, each once', () => {
		expect(CALLS.map(call => call.functionName)).toEqual([
			'initiatePrompt',
			'initiateRegeneration',
			'initiateBranch',
			'initiateMetadataUpdate',
			'cancelPrompt',
			'processRefund',
		]);
	});

	it.each(CALLS)(
		'$name names one escrow function by its canonical signature',
		async ({ run, functionName }) => {
			const { method } = await preparedBy(run);

			// A name the ABI overloads would leave thirdweb to pick, so it must name exactly one.
			const matches = abiFunctionsNamed(method.includes('(') ? method.split('(')[0] : method);
			expect(matches).toHaveLength(1);
			const [abiFunction] = matches;
			expect(abiFunction.name).toBe(functionName);
			expect(signatureOfMethod(method, abiFunction)).toBe(canonicalSignature(abiFunction));
		},
	);

	it.each(CALLS)(
		'$name encodes against the ABI and puts each value under its own parameter name',
		async ({ run, functionName, expected }) => {
			const { params } = await preparedBy(run);
			const [abiFunction] = abiFunctionsNamed(functionName);
			const inputNames = abiFunction.inputs.map(input => input.name);

			// The test's table must name exactly the ABI's parameters, so an ABI that gains,
			// loses or renames one fails here rather than going unchecked.
			expect(inputNames.slice().sort()).toEqual(Object.keys(expected).sort());

			const data = encodeFunctionData({
				abi: ESCROW_ABI,
				functionName,
				args: params,
			} as never);
			const decoded = decodeFunctionData({ abi: ESCROW_ABI, data });

			expect(decoded.functionName).toBe(functionName);
			const args = decoded.args as readonly unknown[];
			const byName = Object.fromEntries(inputNames.map((name, index) => [name, args[index]]));
			expect(byName).toEqual(expected);
		},
	);

	it('every value fed to a call is distinct, so a swap cannot pass by coincidence', () => {
		CALLS.forEach(({ expected }) => {
			const values = Object.values(expected).map(String);
			expect(new Set(values).size).toBe(values.length);
		});
	});
});
