import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LiveReasoning } from '@/hooks/useLiveReasoning';
import { initialLiveState, type LiveAnswerState } from '@/lib/liveReasoning/liveReducer';
import promptPair from '@/lib/promptPair';
import { refundOpensAt } from '@/lib/refund';

import Chat from './Chat';

/**
 * Where the chat says a refund can be claimed: under the awaited answer, once the wait is
 * unusual, and never in the composer.
 */
const OWNER = '0x00000000000000000000000000000000000000aa';
const chatState = vi.hoisted(() => ({
	value: { activeConversationId: '5' as string | null, activeConversationMessages: [] as object[] },
}));
const refundMutate = vi.hoisted(() => vi.fn());
const live = vi.hoisted(() => ({ views: new Map<string, unknown>() }));
const mutation = () => ({ mutate: vi.fn(), isPending: false });

vi.mock('@/hooks/useLiveReasoning', () => ({
	default: (): LiveReasoning => ({
		viewFor: id => (id == null ? undefined : (live.views.get(String(id)) as LiveAnswerState)),
		hadProvisionalAnswer: () => false,
	}),
}));
vi.mock('@/hooks/usePromptsSwitch', () => ({ default: () => ({ status: 'open' }) }));
vi.mock('@/hooks/useFeeTokenCheck', () => ({
	default: () => ({ verdict: 'ok', blocks: () => false }),
}));
vi.mock('@/features/auth/SessionProvider', () => ({
	useSession: () => ({ sessionKey: {}, ownerAddress: OWNER }),
}));
vi.mock('@/store/hooks', () => ({
	useAppDispatch: () => vi.fn(),
	useAppStore: () => ({ getState: () => ({ chat: chatState.value }) }),
	useAppSelector: (select: (_state: unknown) => unknown) =>
		select({
			chat: chatState.value,
			ui: { storageDegraded: false, storageDegradedDismissed: false },
		}),
}));
vi.mock('@/hooks/useUsagePlan', () => ({
	default: () => ({ data: { allowance: 100n, pendingEscrowCount: 0 }, isLoading: false }),
}));
vi.mock('@/hooks/useChatMutations', () => ({ default: () => ({}) }));
vi.mock('./useOneSendAtATime', () => ({
	default: () => ({
		initiatePromptMutation: mutation(),
		regenerateMutation: mutation(),
		branchConversationMutation: mutation(),
		cancelPromptMutation: mutation(),
		processRefundMutation: { mutate: refundMutate, isPending: false },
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

function renderChat() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrapper = ({ children }: { children: ReactNode }) => (
		<MemoryRouter>
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		</MemoryRouter>
	);
	return render(<Chat />, { wrapper });
}

const SENT_AT = 1_700_000_000_000;
/** Twice the time an answer was measured to take, about 15 s. */
const SLOW = 30_000;
/** How long after sending the refund opens: the hour and the 30 s margin. */
const OPENS_AFTER = refundOpensAt(0);

const PROMPT = {
	id: '41',
	role: 'user',
	content: 'Where is BTC going?',
	conversationId: '5',
	createdAt: SENT_AT,
};
const PLACEHOLDER = {
	id: '42',
	role: 'assistant',
	content: null,
	parentId: '41',
	conversationId: '5',
	createdAt: SENT_AT,
};

const show = (messages: object[]) => {
	chatState.value = { activeConversationId: '5', activeConversationMessages: messages };
};
const composerForm = () => screen.getByRole('textbox').closest('form') as HTMLFormElement;
const conversation = () => screen.getByRole('log');
const refundButton = () => screen.queryByRole('button', { name: 'Request refund' });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers();
	vi.setSystemTime(SENT_AT);
	show([PROMPT, PLACEHOLDER]);
	live.views = new Map();
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('the refund of an awaited answer', () => {
	it('is not mentioned in the first thirty seconds', async () => {
		renderChat();
		expect(document.body.textContent).not.toMatch(/refund/i);

		await pass(SLOW - 1);
		expect(document.body.textContent).not.toMatch(/refund/i);
	});

	it('is told of under the Thinking row from thirty seconds', async () => {
		renderChat();
		await pass(SLOW);

		const line = screen.getByTestId('slow-answer-line');
		expect(conversation().contains(line)).toBe(true);
		// 3,630 s less the 30 s gone is 60 minutes.
		expect(line.textContent).toContain('a refund opens here in about 60 min.');
		expect(conversation().textContent).toMatch(/Thinking\.\.\..*Taking longer than usual/);
	});

	it('can be asked for once it opens, for the awaited answer', async () => {
		renderChat();
		await pass(OPENS_AFTER - 1);
		expect(refundButton()).toBeNull();

		await pass(1);
		const button = refundButton() as HTMLElement;
		expect(conversation().contains(button)).toBe(true);
		fireEvent.click(button);

		expect(refundMutate).toHaveBeenCalledTimes(1);
		expect(refundMutate).toHaveBeenCalledWith({ answerMessageId: '42' });
	});

	it.each([
		['just sent', 0],
		['slow', SLOW],
		['in the last minute', OPENS_AFTER - 45_000],
		['refundable', OPENS_AFTER],
	])('is never in the composer: %s', async (_, elapsed) => {
		renderChat();
		await pass(elapsed);

		expect(composerForm().textContent).not.toMatch(/refund/i);
	});

	it('is not mentioned once the answer is here', async () => {
		show([PROMPT, { ...PLACEHOLDER, content: 'Up.' }]);
		renderChat();
		await pass(OPENS_AFTER);

		expect(document.body.textContent).not.toMatch(/refund/i);
	});

	it.each(['cancelled', 'refunded'])('is not mentioned for a prompt that was %s', async status => {
		show([PROMPT, { ...PLACEHOLDER, status }]);
		renderChat();
		await pass(OPENS_AFTER);

		expect(refundButton()).toBeNull();
		expect(screen.queryByTestId('slow-answer-line')).toBeNull();
	});
});

// The oracle sends the live answer only once its answer transaction is mined: the prompt is
// answered on chain from then, and neither a cancel nor a refund can succeed.
describe('the refund of an answer shown live and not stored yet', () => {
	const steps = [{ title: 'Reading market context', description: 'Checked.', attempt: 1 }];
	const answer = { text: 'Prices rose today.', answerMessageCID: 'bafy1' };
	const showLive = (view: Partial<LiveAnswerState>) =>
		live.views.set('42', { ...initialLiveState('42'), run: '0123456789abcdef', steps, ...view });

	it.each([
		['slow', SLOW],
		['past the time a refund opens', OPENS_AFTER],
	])('is not mentioned: %s', async (_, elapsed) => {
		showLive({ answer });
		renderChat();
		await pass(elapsed);

		expect(screen.getByTestId('live-provisional-answer')).toBeTruthy();
		expect(screen.queryByTestId('slow-answer-line')).toBeNull();
		expect(refundButton()).toBeNull();
		// Nor announced: no status says anything about it.
		expect(document.body.textContent).not.toMatch(/refund/i);
	});

	it('is no longer mentioned once the live answer arrives', async () => {
		const { rerender } = renderChat();
		await pass(SLOW);
		expect(screen.getByTestId('slow-answer-line')).toBeTruthy();

		showLive({ answer });
		rerender(<Chat />);

		expect(document.body.textContent).not.toMatch(/refund/i);
	});

	it('is still told of while only live steps have arrived', async () => {
		showLive({});
		renderChat();
		await pass(SLOW);

		expect(screen.getByTestId('slow-answer-line')).toBeTruthy();
	});
});

describe('the refund of a prompt that reached the chat another way', () => {
	it('runs from the confirmation for one shown from its receipt', async () => {
		// Confirmed 30 s before its failed save was given up on, which is when it is shown.
		const { finalUserMessage, finalAiMessage } = promptPair({
			conversationId: '5',
			parentId: null,
			content: 'q',
			promptMessageId: '41',
			answerMessageId: '42',
			now: SENT_AT - SLOW,
		});
		show([finalUserMessage, finalAiMessage]);
		renderChat();
		// The placeholder's time is 1 ms after the confirmation, so that it sorts after the prompt.
		await pass(1);

		expect(screen.getByTestId('slow-answer-line')).toBeTruthy();
	});

	// Its last message is the prompt, with no answer awaited here: the chat never offered a
	// refund for it, and the Dashboard does.
	it('is not mentioned for one pending from another device', async () => {
		show([{ ...PROMPT, status: 'pending', answerMessageId: '42' }]);
		renderChat();
		await pass(OPENS_AFTER);

		expect(document.body.textContent).not.toMatch(/refund/i);
	});
});
