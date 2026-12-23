import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Checkbox } from '@/components/ui/checkbox';

describe('Checkbox', () => {
	afterEach(cleanup);

	it('has rounded corners', () => {
		render(<Checkbox aria-label="Accept" />);

		expect(screen.getByRole('checkbox').classList.contains('rounded-sm')).toBe(true);
	});
});
