import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarHeader,
	SidebarInset,
	SidebarMenuButton,
	SidebarMenuSubButton,
	SidebarProvider,
	SidebarTrigger,
} from '@/components/ui/sidebar';

// The sidebar is absolutely positioned (no spacer element), so the inset MUST offset
// itself by the sidebar's width or page content lays out underneath the sidebar at
// narrow desktop widths (seen with the MetaMask side panel open, viewport ~1515px).
// happy-dom does not apply Tailwind, so these tests pin the class contract between
// the two siblings: every width the sidebar can take has a matching inset margin.

// Plain literals on purpose: Tailwind scans *.tsx (tests included) for class names, and a
// template literal here would leak a half-interpolated rule into the production CSS.
const EXPANDED_WIDTH = 'w-[--sidebar-width]';
const EXPANDED_OFFSET = 'md:peer-data-[state=expanded]:ml-[--sidebar-width]';
const ICON_OFFSET = 'md:peer-data-[collapsible=icon]:ml-[calc(var(--sidebar-width)/2)]';
const OFFCANVAS_WIDTH = 'data-[collapsible=offcanvas]:w-0';
const ICON_WIDTH = 'data-[collapsible=icon]:w-[calc(var(--sidebar-width)/2)]';

function Shell({ collapsible }: { collapsible?: 'offcanvas' | 'icon' }) {
	return (
		<SidebarProvider>
			<Sidebar variant="inset" collapsible={collapsible} data-testid="sidebar" />
			<SidebarInset data-testid="inset">
				<SidebarTrigger data-testid="trigger" />
			</SidebarInset>
		</SidebarProvider>
	);
}

describe('Sidebar / SidebarInset layout contract', () => {
	// vitest runs without `globals`, so Testing Library cannot register its own afterEach.
	afterEach(cleanup);

	it('offsets the inset by the sidebar width while expanded', () => {
		render(<Shell />);

		const sidebar = screen.getByTestId('sidebar');
		const inset = screen.getByTestId('inset');

		expect(sidebar.dataset.state).toBe('expanded');
		expect(sidebar.className).toContain(EXPANDED_WIDTH);
		expect(inset.className).toContain(EXPANDED_OFFSET);
	});

	it('collapses an offcanvas sidebar to zero width and drops the inset offset', () => {
		render(<Shell />);

		act(() => {
			fireEvent.click(screen.getByTestId('trigger'));
		});

		const sidebar = screen.getByTestId('sidebar');
		const inset = screen.getByTestId('inset');

		expect(sidebar.dataset.state).toBe('collapsed');
		expect(sidebar.dataset.collapsible).toBe('offcanvas');
		expect(sidebar.className).toContain(OFFCANVAS_WIDTH);
		// The expanded offset is keyed on data-state=expanded, so it no longer matches;
		// no other margin rule may target the offcanvas collapsed state.
		expect(inset.className).not.toMatch(/peer-data-\[collapsible=offcanvas\]:ml-/);
	});

	it('halves both the sidebar width and the inset offset in icon mode', () => {
		render(<Shell collapsible="icon" />);

		act(() => {
			fireEvent.click(screen.getByTestId('trigger'));
		});

		const sidebar = screen.getByTestId('sidebar');
		const inset = screen.getByTestId('inset');

		expect(sidebar.dataset.collapsible).toBe('icon');
		expect(sidebar.className).toContain(ICON_WIDTH);
		expect(inset.className).toContain(ICON_OFFSET);
	});

	it('never references an undefined CSS variable for the collapsed width', () => {
		render(<Shell />);

		// `--collapsed-var` was never defined anywhere, which made the collapsed width
		// invalid at computed-value time and let the sidebar shrink-wrap its content.
		expect(screen.getByTestId('sidebar').className).not.toContain('--collapsed-var');
	});
});

describe('Sidebar column', () => {
	afterEach(cleanup);

	it.each(['inset', 'floating'] as const)(
		'lays the %s sidebar out as a column on desktop, so the footer can sit at the bottom',
		variant => {
			render(
				<SidebarProvider>
					<Sidebar variant={variant} data-testid="sidebar" />
				</SidebarProvider>,
			);

			const { classList } = screen.getByTestId('sidebar');
			expect(classList.contains('md:flex')).toBe(true);
			expect(classList.contains('flex-col')).toBe(true);
			expect(classList.contains('md:block')).toBe(false);
		},
	);

	it('gives the content the height left over, as a column that can shrink and scroll', () => {
		render(<SidebarContent data-testid="content" />);

		expect([...screen.getByTestId('content').classList]).toEqual(
			expect.arrayContaining(['flex', 'min-h-0', 'flex-1', 'flex-col', 'overflow-auto']),
		);
	});

	it('gives the header, groups and footer one padding, so their contents line up', () => {
		render(
			<>
				<SidebarHeader data-testid="header" />
				<SidebarGroup data-testid="group" />
				<SidebarFooter data-testid="footer" />
			</>,
		);

		['header', 'group', 'footer'].forEach(part => {
			const padding = [...screen.getByTestId(part).classList].filter(name =>
				/^p[xytrbl]?-/.test(name),
			);
			expect(padding).toEqual(['p-2']);
		});
	});
});

describe('Sidebar buttons', () => {
	afterEach(cleanup);

	// `data-active` is written as "true" or "false", so a selector on the attribute alone
	// matches an inactive item too.
	it.each([
		['menu button', SidebarMenuButton],
		['sub-menu button', SidebarMenuSubButton],
	])('styles a %s as active only when it is the active one', (_name, Button) => {
		render(
			<>
				<Button isActive>Current</Button>
				<Button isActive={false}>Other</Button>
			</>,
		);

		const current = screen.getByText('Current');
		const other = screen.getByText('Other');
		expect(current.dataset.active).toBe('true');
		expect(other.dataset.active).toBe('false');
		[current, other].forEach(({ classList, className }) => {
			expect(classList.contains('data-[active=true]:bg-sidebar-accent')).toBe(true);
			expect(className).not.toContain('data-[active]:');
		});
	});

	it('fills its row and shows hover and press feedback', () => {
		render(<SidebarMenuButton>Chat</SidebarMenuButton>);

		const { classList } = screen.getByRole('button', { name: 'Chat' });
		expect([...classList]).toEqual(
			expect.arrayContaining([
				'flex',
				'w-full',
				'hover:bg-sidebar-accent',
				'active:bg-sidebar-accent',
			]),
		);
		expect(classList.contains('hover:bg-transparent')).toBe(false);
	});

	it('names the trigger for assistive technology', () => {
		render(<Shell />);

		expect(screen.getByRole('button', { name: 'Toggle Sidebar' })).toBe(
			screen.getByTestId('trigger'),
		);
	});
});
