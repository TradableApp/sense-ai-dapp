import type { ReactNode } from 'react';

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MessageAvatar } from '@/components/ai/message';

vi.mock('@/config/thirdweb', () => ({ client: {} }));
vi.mock('thirdweb/react', () => ({
	AccountProvider: ({ children }: { children: ReactNode }) => children,
	AccountAvatar: () => null,
	Blobbie: () => null,
}));

const avatarClasses = (container: HTMLElement) => [
	...(container.firstElementChild as HTMLElement).classList,
];

describe('MessageAvatar', () => {
	afterEach(cleanup);

	it("rings the user's wallet avatar", () => {
		const { container } = render(
			<MessageAvatar address="0x0000000000000000000000000000000000000001" name="ME" />,
		);

		expect(avatarClasses(container)).toEqual(expect.arrayContaining(['ring-1', 'ring-border']));
	});

	it('draws the SenseAI logo without a ring', () => {
		const { container } = render(<MessageAvatar src="/logo.svg" name="SenseAI" />);

		expect(avatarClasses(container).filter(name => name.startsWith('ring'))).toEqual([]);
	});
});
