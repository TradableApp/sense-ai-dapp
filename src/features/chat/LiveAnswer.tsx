import senseaiLogo from '@/assets/logos/senseai-logo.svg';
import { Message, MessageAvatar, MessageContent } from '@/components/ai/message';
import MessageActionRow from '@/components/ai/message-action-row';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai/reasoning';
import type { LiveAnswerState } from '@/lib/liveReasoning/liveReducer';
import { storedAnswerAttempt } from '@/lib/reasoningAttempts';
import type { ActiveMessage } from '@/store/chatSlice';

import MarkdownText from './markdown';
import ProvisionalMark from './ProvisionalMark';

/**
 * The parts of an answer the live reasoning overlay can fill while the stored answer is
 * awaited. They only render: the live view comes from `useLiveReasoning`, and once the stored
 * answer has content it is always what is shown.
 */

const asArray = <T,>(value: unknown): T[] | undefined =>
	Array.isArray(value) ? (value as T[]) : undefined;

/**
 * The answer text from the live stream, before the stored answer lands. It is not announced as
 * it arrives (`aria-live="off"` inside the conversation's log): the stored answer that replaces
 * it is, so the answer is read out once. It is laid out as the stored answer is in `Chat.tsx`,
 * its mark in the row the actions take, so nothing moves when the stored one replaces it.
 */
export function ProvisionalAnswer({ text }: { text: string }) {
	return (
		<div data-testid="live-provisional-answer" aria-live="off" className="ph-no-capture space-y-3">
			<Message from="assistant" answerState="provisional" className="items-start">
				<MessageContent>
					<MarkdownText paragraphs="inline">{text}</MarkdownText>
				</MessageContent>
				<MessageAvatar src={senseaiLogo} name="SenseAI" />
			</Message>
			<MessageActionRow>
				<ProvisionalMark />
			</MessageActionRow>
		</div>
	);
}

interface AssistantReasoningProps {
	message: ActiveMessage;
	/** The live view, used only while the stored answer has no content. */
	live: LiveAnswerState | undefined;
	isThinking: boolean;
}

/** An answer's reasoning: the live steps while it is awaited, the stored ones once it lands. */
export function AssistantReasoning({ message, live, isThinking }: AssistantReasoningProps) {
	const shown = isThinking ? live : undefined;
	const steps = shown
		? [...shown.steps]
		: asArray<{ title: string; description: string }>(message.reasoning);
	const sources = shown
		? [...shown.sources]
		: asArray<{ title: string; url: string }>(message.sources);
	const hasReasoning = (steps?.length ?? 0) > 0;

	return (
		<div className="ph-no-capture ml-10">
			<Reasoning
				isStreaming={isThinking}
				isAnswerShowing={!isThinking || Boolean(live?.answer)}
				defaultOpen={false}
				reasoningDuration={message.reasoningDuration}
				reasoningSteps={steps}
			>
				<ReasoningTrigger hidden={!hasReasoning} />
				<ReasoningContent
					hidden={!hasReasoning}
					reasoningSteps={steps}
					sources={sources}
					// Live: the attempt the stream is on. Stored: the attempt the record says answered
					// (none, or one this build cannot use, means the highest among the items).
					currentAttempt={shown ? shown.attempt : storedAnswerAttempt(message.answerAttempt)}
					data-testid={shown ? 'live-reasoning' : undefined}
				/>
			</Reasoning>
			{shown?.outcome === 'interrupted' && (
				<p data-testid="live-retrying" role="status" className="mt-2 text-xs text-muted-foreground">
					Retrying. The steps shown may be replaced.
				</p>
			)}
		</div>
	);
}

/**
 * A prompt sent from another device is known here only from the sync, with no answer
 * placeholder: its live steps and provisional answer are shown after it, and nothing at all
 * when nothing live has arrived.
 */
export function LiveAnswerTurn({ live }: { live: LiveAnswerState | undefined }) {
	if (!live || (live.steps.length === 0 && !live.answer)) return null;
	const placeholder: ActiveMessage = { id: live.answerMessageId, role: 'assistant', content: null };
	return (
		<div className="space-y-3">
			<AssistantReasoning message={placeholder} live={live} isThinking />
			{live.answer && <ProvisionalAnswer text={live.answer.text} />}
		</div>
	);
}
