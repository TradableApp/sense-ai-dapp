import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';

describe('Select', () => {
	afterEach(cleanup);

	it('mutes the trigger while it shows its placeholder', () => {
		render(
			<Select>
				<SelectTrigger>
					<SelectValue placeholder="Choose a topic" />
				</SelectTrigger>
			</Select>,
		);

		const trigger = screen.getByRole('combobox');
		expect(trigger.hasAttribute('data-placeholder')).toBe(true);
		expect(trigger.classList.contains('data-[placeholder]:text-muted-foreground')).toBe(true);
	});

	it('keeps the open list inside the space available and lets it scroll', () => {
		render(
			<Select open>
				<SelectTrigger>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="a">First</SelectItem>
				</SelectContent>
			</Select>,
		);

		const { classList } = screen.getByRole('listbox');
		expect([...classList]).toEqual(
			expect.arrayContaining([
				'max-h-[--radix-select-content-available-height]',
				'overflow-y-auto',
				'origin-[--radix-select-content-transform-origin]',
			]),
		);
		expect(classList.contains('overflow-hidden')).toBe(false);
	});
});
