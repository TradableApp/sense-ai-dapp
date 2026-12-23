import type { LiveReasoning } from '@/hooks/useLiveReasoning';
import type { ActiveMessage } from '@/store/chatSlice';

/**
 * The messages to draw. A prompt sent from another device is known here only from the sync, with
 * no answer placeholder: once something live has arrived for it, its awaited answer is drawn
 * after it, as this device's own would be. It has the stored answer's id, so the stored one takes
 * its place in the list and keeps what the user opened. For drawing only: what decides whether a
 * prompt can be sent or cancelled reads the messages themselves.
 */
export default function withLiveAnswers(
	messages: ActiveMessage[],
	storedAnswerIds: ReadonlySet<string>,
	viewFor: LiveReasoning['viewFor'],
): ActiveMessage[] {
	return messages.flatMap<ActiveMessage>(message => {
		const { answerMessageId } = message;
		if (message.role !== 'user' || message.status !== 'pending' || !answerMessageId) return message;
		if (storedAnswerIds.has(String(answerMessageId))) return message;
		const live = viewFor(answerMessageId);
		if (!live || (live.steps.length === 0 && !live.answer)) return message;
		return [message, { id: String(answerMessageId), role: 'assistant', content: null }];
	});
}
