import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Avatar, AvatarFallback } from '@/components/ui/avatar';

describe('AvatarFallback', () => {
	afterEach(cleanup);

	it('fills the avatar, so the initials are centred in a full circle', () => {
		render(
			<Avatar>
				<AvatarFallback>ME</AvatarFallback>
			</Avatar>,
		);

		expect([...screen.getByText('ME').classList]).toEqual(
			expect.arrayContaining(['h-full', 'w-full', 'rounded-full']),
		);
	});
});
