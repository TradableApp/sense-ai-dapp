import { describe, expect, it } from 'vitest';

import isNewDraft from './newDraft';
import promptSchema from './promptSchema';

const SENT = 'What is the market doing?';

describe('isNewDraft', () => {
	it.each([
		['as sent', SENT],
		['with a space at its end', `${SENT} `],
		['with new lines around it', `\n${SENT}\n\n`],
		['with a tab and a no-break space around it', `\t${SENT}\u00a0`],
	])('is false for the sent prompt %s', (_shape, text) => {
		// The prompt sent is what the form's schema makes of the composer's text.
		const { prompt } = promptSchema.parse({ prompt: text });

		expect(isNewDraft(text, prompt)).toBe(false);
	});

	it.each([
		['empty', ''],
		['blank', ' \n '],
		['not text', undefined],
	])('is false for a composer that is %s', (_shape, text) => {
		expect(isNewDraft(text, SENT)).toBe(false);
	});

	it.each([
		['other text', 'Another question'],
		['the sent prompt with more after it', `${SENT} And tomorrow?`],
		['the sent prompt with white space changed inside it', 'What is the  market doing?'],
		['text longer than a prompt can be', 'a'.repeat(5001)],
	])('is true for %s', (_shape, text) => {
		expect(isNewDraft(text, SENT)).toBe(true);
	});
});
