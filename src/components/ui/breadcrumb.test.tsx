import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { BreadcrumbPage } from '@/components/ui/breadcrumb';

describe('BreadcrumbPage', () => {
	afterEach(cleanup);

	it('is announced as the current page, and as a link that cannot be followed', () => {
		render(<BreadcrumbPage>History</BreadcrumbPage>);

		const page = screen.getByRole('link', { name: 'History' });
		expect(page.getAttribute('aria-current')).toBe('page');
		expect(page.getAttribute('aria-disabled')).toBe('true');
	});
});
