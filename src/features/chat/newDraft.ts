import { promptText } from './promptSchema';

/**
 * Whether the composer holds text of the user's own, typed since `sentPrompt` was sent. The
 * composer keeps the text as typed while the prompt sent is trimmed, so the two are compared
 * trimmed: the sent prompt with white space around it is not a draft, and left in the
 * composer it would be sent and paid for again. An empty or blank composer holds no draft.
 */
export default function isNewDraft(composerText: unknown, sentPrompt: string): boolean {
	const typed = promptText.safeParse(composerText);
	return typed.success && typed.data !== '' && typed.data !== sentPrompt;
}
