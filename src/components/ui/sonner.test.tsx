import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toast, Toaster } from '@/components/ui/sonner';

describe('Toaster', () => {
	afterEach(() => {
		act(() => {
			toast.dismiss();
		});
		cleanup();
	});

	it("hands each part of a toast the app's colour classes", async () => {
		render(<Toaster />);

		act(() => {
			toast('Saved', {
				description: 'All of it.',
				action: { label: 'Reload', onClick: vi.fn() },
				cancel: { label: 'Later', onClick: vi.fn() },
			});
		});

		const title = await screen.findByText('Saved');
		const shown = title.closest('[data-sonner-toast]');
		// The colour classes apply only under these two marker classes.
		expect(shown?.closest('.toaster.group')).not.toBeNull();
		expect(shown?.classList.contains('toast')).toBe(true);
		expect(shown?.classList.contains('group')).toBe(true);

		expect(shown?.className).toContain('bg-background');
		expect(screen.getByText('All of it.').className).toContain('text-muted-foreground');
		expect(screen.getByRole('button', { name: 'Reload' }).className).toContain('bg-primary');
		expect(screen.getByRole('button', { name: 'Later' }).className).toContain('bg-muted');
	});
});
