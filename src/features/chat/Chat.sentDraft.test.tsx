import type { ReactNode } from 'react';

import { configureStore } from '@reduxjs/toolkit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { addMessageToConversation, createNewConversation } from '@/lib/dataService';
import chatReducer, {
	setActiveConversationId,
	setActiveConversationMessages,
} from '@/store/chatSlice';
import uiReducer from '@/store/uiSlice';

import Chat from './Chat';

/**
 * The composer after a paid send is saved. The form trims the prompt it sends and leaves the
 * composer's text as typed, so the sent prompt with white space around it is still the sent
 * prompt: left in the composer, it would be sent and paid for again. The chat runs on a real
 * store here, so the conversation it opens and the cancel control are the ones a user gets.
 */
const session = vi.hoisted(() => ({
	sessionKey: {},
	ownerAddress: '0x00000000000000000000000000000000000000aa',
}));
const promptMutate = vi.hoisted(() => vi.fn());
const mutation = () => ({ mutate: vi.fn(), isPending: false });

vi.mock('@/hooks/usePromptsSwitch', () => ({ default: () => ({ status: 'open' }) }));
vi.mock('@/hooks/useFeeTokenCheck', () => ({
	default: () => ({ verdict: 'ok', blocks: () => false }),
}));
vi.mock('@/features/auth/SessionProvider', () => ({ useSession: () => session }));
vi.mock('@/hooks/useUsagePlan', () => ({
	default: () => ({ data: { allowance: 100n, pendingEscrowCount: 0 }, isLoading: false }),
}));
vi.mock('@/hooks/useChatMutations', () => ({ default: () => ({}) }));
vi.mock('./useOneSendAtATime', () => ({
	default: () => ({
		initiatePromptMutation: { mutate: promptMutate, isPending: false },
		regenerateMutation: mutation(),
		branchConversationMutation: mutation(),
		cancelPromptMutation: mutation(),
		processRefundMutation: mutation(),
		isSending: false,
	}),
}));
vi.mock('./useHeldBranchRefresh', () => ({ default: () => false }));
vi.mock('./useUnsavedSendHold', () => ({
	default: () => ({
		isComposerHeld: false,
		composerHoldReason: null,
		editHeldReason: null,
		heldReasonFor: () => null,
		shownPrompt: null,
	}),
}));
vi.mock('@/hooks/useConversations', () => ({ default: () => ({ data: [] }) }));
vi.mock('@/hooks/useFirestoreCollectionListener', () => ({ default: () => undefined }));
vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('@/config/thirdweb', () => ({ client: {} }));
vi.mock('thirdweb/react', () => ({
	useActiveAccount: () => undefined,
	useActiveWallet: () => undefined,
	useActiveWalletChain: () => undefined,
	AccountProvider: ({ children }: { children: ReactNode }) => children,
	AccountAvatar: () => null,
	Blobbie: () => null,
}));
vi.mock('@/lib/feedbackService', () => ({ default: vi.fn() }));
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), query: vi.fn(), where: vi.fn() }));
vi.mock('@/lib/dataService', () => ({
	addMessageToConversation: vi.fn(),
	branchConversation: vi.fn(),
	createNewConversation: vi.fn(),
	deleteMessageFromConversation: vi.fn(),
	editUserMessage: vi.fn(),
	getConversation: vi.fn(async () => null),
	getMessagesForConversation: vi.fn(async () => []),
	regenerateAssistantResponse: vi.fn(),
}));

const PROMPT = 'What is the market doing?';
const IDS = { conversationId: '9', promptMessageId: '11', answerMessageId: '12' };
const ANSWERED = [
	{ id: '3', role: 'user', content: 'q', conversationId: '5' },
	{ id: '4', role: 'assistant', content: 'a', parentId: 3, conversationId: '5' },
];

/** The pair the local store gives back for a saved prompt, awaiting its answer. */
const savedPair = (conversationId: string, parentId: string | null) => ({
	finalUserMessage: { id: '11', role: 'user', content: PROMPT, conversationId, parentId },
	finalAiMessage: { id: '12', role: 'assistant', content: null, conversationId, parentId: '11' },
});

const SHAPES: [shape: string, text: string][] = [
	['no white space around it', PROMPT],
	['a space at its end', `${PROMPT} `],
	['a new line at its end', `${PROMPT}\n`],
	['a new line at its start', `\n${PROMPT}`],
];

function renderChat() {
	const store = configureStore({ reducer: { chat: chatReducer, ui: uiReducer } });
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrapper = ({ children }: { children: ReactNode }) => (
		<Provider store={store}>
			<MemoryRouter>
				<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
			</MemoryRouter>
		</Provider>
	);
	return { store, show: () => render(<Chat />, { wrapper }) };
}

function openNewChat() {
	const { store, show } = renderChat();
	show();
	return store;
}

function openConversation() {
	const { store, show } = renderChat();
	store.dispatch(setActiveConversationId('5'));
	store.dispatch(setActiveConversationMessages(ANSWERED));
	show();
	return store;
}

const composer = () => screen.getByRole('textbox') as HTMLTextAreaElement;

const type = (value: string) =>
	act(async () => {
		fireEvent.change(composer(), { target: { value } });
	});

/** Types `text`, sends it, and gives back the chat's work after a confirmed send. */
async function send(text: string) {
	await type(text);
	await act(async () => {
		fireEvent.submit(composer().closest('form') as HTMLFormElement);
	});
	expect(promptMutate).toHaveBeenCalledTimes(1);
	const [input, { onSuccess }] = promptMutate.mock.calls[0];
	// What is sent is the trimmed prompt, whatever the composer holds.
	expect(input.promptText).toBe(PROMPT);
	return (ids: object) =>
		act(async () => {
			await onSuccess(ids);
		});
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(createNewConversation).mockResolvedValue({
		newConversation: { id: '9' },
		...savedPair('9', null),
	} as never);
	vi.mocked(addMessageToConversation).mockResolvedValue(savedPair('5', '4') as never);
});

afterEach(cleanup);

describe('a prompt sent from the new chat, once saved', () => {
	it.each(SHAPES)(
		'with %s opens its conversation, clears the composer and can be cancelled',
		async (_shape, text) => {
			const store = openNewChat();
			const confirm = await send(text);

			await confirm(IDS);

			expect(store.getState().chat.activeConversationId).toBe('9');
			expect(composer().value).toBe('');
			// The window has just opened: the label counts down. A plain "Cancel" would also show with
			// no window opened at all, so the count is what is asked for.
			expect(screen.getByRole('button', { name: /^cancel in \d+s$/i })).toBeTruthy();
		},
	);

	it('leaves a draft typed since, and the user where they are', async () => {
		const store = openNewChat();
		const confirm = await send(`${PROMPT} `);
		await type('Another question ');

		await confirm(IDS);

		expect(store.getState().chat.activeConversationId).toBeNull();
		expect(composer().value).toBe('Another question ');
	});
});

describe('a prompt sent in a conversation, once saved', () => {
	it.each(SHAPES)('with %s clears the composer and can be cancelled', async (_shape, text) => {
		openConversation();
		const confirm = await send(text);

		await confirm({ ...IDS, conversationId: '5' });

		expect(composer().value).toBe('');
		// The window has just opened: the label counts down. A plain "Cancel" would also show with
		// no window opened at all, so the count is what is asked for.
		expect(screen.getByRole('button', { name: /^cancel in \d+s$/i })).toBeTruthy();
	});

	it('leaves a draft typed since', async () => {
		openConversation();
		const confirm = await send(`${PROMPT} `);
		await type('Another question ');

		await confirm({ ...IDS, conversationId: '5' });

		expect(composer().value).toBe('Another question ');
	});
});
