import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Conversation, ConversationContent } from './conversation';

afterEach(cleanup);

describe('the conversation content', () => {
	// A visually hidden element (`sr-only`) is absolutely positioned. With no positioned element
	// between it and the conversation's outer box, that box is what it is placed in, at its
	// distance down the whole content, and the outer box gains that much blank scroll. jsdom lays
	// nothing out, so the class that prevents it is what is held here.
	it('is positioned, so what is visually hidden inside it adds no scroll outside it', () => {
		render(
			<Conversation>
				<ConversationContent>
					<p className="sr-only">Hidden status</p>
				</ConversationContent>
			</Conversation>,
		);

		const content = screen.getByText('Hidden status').parentElement;

		expect(content?.className.split(' ')).toContain('relative');
	});

	it('keeps the classes a caller adds', () => {
		render(
			<Conversation>
				<ConversationContent className="space-y-4">
					<p>Message</p>
				</ConversationContent>
			</Conversation>,
		);

		const classes = screen.getByText('Message').parentElement?.className.split(' ');

		expect(classes).toEqual(expect.arrayContaining(['relative', 'p-4', 'space-y-4']));
	});
});
