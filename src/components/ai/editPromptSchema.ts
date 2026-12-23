import { z } from 'zod';

import { MAX_PROMPT_CHARS, promptText } from '@/features/chat/promptSchema';

const editPromptSchema = z.object({
	// Saving an edit sends a paid prompt, trimmed and held to the limit as the composer's is.
	content: promptText.min(1, { message: 'Message cannot be empty.' }).max(MAX_PROMPT_CHARS),
});

export default editPromptSchema;
