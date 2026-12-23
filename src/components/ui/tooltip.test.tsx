import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

describe('TooltipContent', () => {
	afterEach(cleanup);

	it('opens from the side its trigger is on', () => {
		render(
			<TooltipProvider>
				<Tooltip open>
					<TooltipTrigger>Trigger</TooltipTrigger>
					<TooltipContent data-testid="content">Hint</TooltipContent>
				</Tooltip>
			</TooltipProvider>,
		);

		expect(
			screen
				.getByTestId('content')
				.classList.contains('origin-[--radix-tooltip-content-transform-origin]'),
		).toBe(true);
	});
});
