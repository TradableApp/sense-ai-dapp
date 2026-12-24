import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProvisionalAnswer } from './LiveAnswer';

/**
 * The one sign that an answer is not confirmed yet: a quiet icon button whose explanation shows
 * on hover, on keyboard focus and on a tap, and goes away on Escape or a press elsewhere.
 */
vi.mock('@/config/thirdweb', () => ({ client: {} }));
vi.mock('thirdweb/react', () => ({
	AccountProvider: () => null,
	AccountAvatar: () => null,
	Blobbie: () => null,
}));

const mark = () => screen.getByRole('button', { name: 'Not yet confirmed' });
const explanation = () => screen.queryByRole('tooltip');
/** Lets the hover delay, and the press listener that starts one tick after opening, run. */
const settle = () => act(() => vi.advanceTimersByTime(500));

/** The events a tap sends, in the order a browser sends them. */
const tap = (target: Element) => {
	fireEvent.pointerDown(target, { pointerType: 'touch' });
	fireEvent.pointerUp(target, { pointerType: 'touch' });
	fireEvent.pointerLeave(target, { pointerType: 'touch' });
	if (target instanceof HTMLButtonElement) act(() => target.focus());
	fireEvent.click(target);
	settle();
};

const press = (target: Element) => {
	fireEvent.pointerDown(target, { pointerType: 'mouse' });
	fireEvent.pointerUp(target, { pointerType: 'mouse' });
	fireEvent.click(target);
	settle();
};

beforeEach(() => {
	vi.useFakeTimers();
	render(<ProvisionalAnswer text="Prices rose." />);
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('the mark on a provisional answer', () => {
	it('is a named button whose description says what is being waited for, before it is opened', () => {
		const id = mark().getAttribute('aria-describedby') ?? '';
		const description = document.getElementById(id)?.textContent ?? '';

		expect(mark().getAttribute('type')).toBe('button');
		expect(mark().getAttribute('data-testid')).toBe('live-provisional-mark');
		expect(description).toContain('as the AI wrote it');
		expect(description).toContain('encrypted history');
	});

	it('shows no explanation at rest', () => {
		settle();

		expect(explanation()).toBeNull();
	});

	it('explains itself on hover', () => {
		fireEvent.pointerMove(mark(), { pointerType: 'mouse' });
		settle();

		expect(explanation()?.textContent).toContain('Not yet confirmed');
	});

	it('explains itself on keyboard focus, and stops when the focus moves on', () => {
		act(() => mark().focus());
		settle();
		expect(explanation()).not.toBeNull();

		act(() => mark().blur());
		settle();
		expect(explanation()).toBeNull();
	});

	it.each([
		['a tap', tap],
		['a mouse press', press],
	])('explains itself on %s, and still does after a second one', (_name, gesture) => {
		gesture(mark());
		expect(explanation()).not.toBeNull();

		gesture(mark());
		expect(explanation()).not.toBeNull();
	});

	it('closes on Escape', () => {
		tap(mark());

		fireEvent.keyDown(document, { key: 'Escape' });
		settle();

		expect(explanation()).toBeNull();
	});

	it.each([
		['a tap', tap],
		['a mouse press', press],
	])('closes on %s elsewhere', (_name, gesture) => {
		tap(mark());
		expect(explanation()).not.toBeNull();

		gesture(document.body);

		expect(explanation()).toBeNull();
	});

	it('keeps the explanation out of the announcements and out of analytics', () => {
		tap(mark());

		expect(explanation()?.closest('[aria-live="off"]')).not.toBeNull();
		expect(explanation()?.closest('.ph-no-capture')).not.toBeNull();
	});

	it('moves only its glyph, by opacity, and not at all under reduced motion', () => {
		const glyph = mark().querySelector('svg');

		expect(glyph?.classList.contains('animate-pulse')).toBe(true);
		expect(glyph?.classList.contains('motion-reduce:animate-none')).toBe(true);
	});

	it('is as quiet as the action icons: the muted colour, and no warning colours', () => {
		const answer = screen.getByTestId('live-provisional-answer');

		expect(mark().classList.contains('text-muted-foreground')).toBe(true);
		expect(mark().textContent).toBe('');
		expect(answer.innerHTML).not.toMatch(/amber|dashed|uppercase|destructive/);
	});

	it.each([
		['a right press', { button: 2 }],
		['a control press, which opens the menu on a Mac', { button: 0, ctrlKey: true }],
	])('still closes on Escape after %s, which no click follows', (_name, init) => {
		act(() => mark().focus());
		settle();
		fireEvent.pointerDown(mark(), { pointerType: 'mouse', ...init });
		fireEvent.pointerUp(mark(), { pointerType: 'mouse', ...init });
		fireEvent.pointerMove(mark(), { pointerType: 'mouse' });
		settle();
		expect(explanation()).not.toBeNull();

		fireEvent.keyDown(document, { key: 'Escape' });
		settle();

		expect(explanation()).toBeNull();
	});

	it('closes with no motion under reduced motion, though a tooltip animates its closing', () => {
		tap(mark());
		const { classList } = explanation()?.closest('[data-side]') as Element;

		expect(classList.contains('motion-reduce:animate-none')).toBe(true);
		// As specific as the shared closing animation, which the class above alone does not beat.
		expect(classList.contains('data-[state=closed]:animate-out')).toBe(true);
		expect(classList.contains('motion-reduce:data-[state=closed]:animate-none')).toBe(true);
	});
});
