import { Profiler } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refundOpensAt } from '@/lib/refund';

import SlowAnswerNotice from './SlowAnswerNotice';

const SENT_AT = 1_700_000_000_000;
const MINUTE = 60_000;
/** Twice the time an answer was measured to take, about 15 s. */
const SLOW = 30_000;
/** How long after sending the refund opens: the hour and the 30 s margin. */
const OPENS_AFTER = refundOpensAt(0);

const status = () => screen.getByRole('status');
const line = () => screen.queryByTestId('slow-answer-line');
const button = () => screen.queryByRole('button', { name: 'Request refund' });

function renderAt(elapsed: number, props: { isRefundPending?: boolean } = {}) {
	vi.setSystemTime(SENT_AT + elapsed);
	const onRefund = vi.fn();
	const onCommit = vi.fn();
	render(
		<Profiler id="notice" onRender={onCommit}>
			<SlowAnswerNotice
				createdAt={SENT_AT}
				onRefund={onRefund}
				isRefundPending={props.isRefundPending ?? false}
			/>
		</Profiler>,
	);
	return { onRefund, onCommit };
}

const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('the notice under an answer that is slow to arrive', () => {
	it('shows nothing until thirty seconds have passed, then the line', () => {
		renderAt(0);
		pass(SLOW - 1);
		expect(document.body.textContent).toBe('');

		pass(1);
		// 3,630 s less the 30 s gone is 3,600 s, which is 60 minutes.
		expect(line()?.textContent).toBe(
			'Taking longer than usual. Cancel is below, and a refund opens here in about 60 min.',
		);
		expect(button()).toBeNull();
	});

	it('counts in minutes, then in seconds in the last minute, then gives way to the button', () => {
		// Two minutes before the refund opens.
		renderAt(OPENS_AFTER - 2 * MINUTE);
		expect(line()?.textContent).toContain('in about 2 min.');

		pass(MINUTE);
		expect(line()?.textContent).toContain('in 60 s.');

		// 60 s less 15 s.
		pass(15_000);
		expect(line()?.textContent).toContain('in 45 s.');

		pass(44_999);
		expect(line()?.textContent).toContain('in 1 s.');
		expect(button()).toBeNull();

		pass(1);
		expect(line()).toBeNull();
		expect(screen.getByText('No answer after an hour.')).toBeTruthy();
		expect(button()).toBeTruthy();
	});

	it('renders at most once a minute until the last minute', () => {
		const { onCommit } = renderAt(SLOW);
		onCommit.mockClear();

		pass(10 * MINUTE);

		expect(onCommit.mock.calls.length).toBeLessThanOrEqual(10);
		// 60 minutes less 10.
		expect(line()?.textContent).toContain('in about 50 min.');
	});

	it('is brought up to date when the page is shown again after its timers were held', () => {
		renderAt(SLOW);
		// The clock moves and no timer runs, as on a phone that was asleep.
		vi.setSystemTime(SENT_AT + OPENS_AFTER);

		act(() => {
			document.dispatchEvent(new Event('visibilitychange'));
		});

		expect(button()).toBeTruthy();
	});

	it('asks for the refund once pressed, and not while one is pending', () => {
		const { onRefund } = renderAt(OPENS_AFTER);
		fireEvent.click(button() as HTMLElement);
		expect(onRefund).toHaveBeenCalledTimes(1);
		cleanup();

		renderAt(OPENS_AFTER, { isRefundPending: true });
		expect((button() as HTMLButtonElement).disabled).toBe(true);
		expect(document.querySelector('.animate-spin')).toBeTruthy();
	});

	it('stops its timer when it is taken away', () => {
		renderAt(0);
		cleanup();

		expect(vi.getTimerCount()).toBe(0);
	});
});

// While the fee token is paused it refuses a cancel and a refund, and the notice does not know:
// it says where each is and when, never that the user can.
describe('what the notice promises', () => {
	it.each([
		['waiting', SLOW],
		['refundable', OPENS_AFTER],
	])('is not that a cancel or a refund will succeed: %s', (_, elapsed) => {
		renderAt(elapsed);

		expect(document.body.textContent).toMatch(/refund/i);
		expect(document.body.textContent).not.toMatch(/you can/i);
	});
});

describe('what a screen reader is told', () => {
	it('is told twice over the whole wait: when the line appears and when the button does', () => {
		renderAt(0);
		// The same element throughout, there before it has anything to say.
		const region = status();
		const said = [region.textContent];
		const seconds = OPENS_AFTER / 1000 + 5;
		Array.from({ length: seconds }).forEach(() => {
			pass(1000);
			if (region.textContent !== said.at(-1)) said.push(region.textContent);
		});

		expect(status()).toBe(region);
		expect(said).toEqual([
			'',
			'Taking longer than usual. Cancel is below, and a refund opens about an hour after sending.',
			'No answer after an hour. A refund can be requested.',
		]);
	});

	// The conversation is itself a live region (`role="log"`), so what is visible has to say
	// that it is not announced, or each change of the number would be.
	it('is not told of what is visible, which holds the changing number', () => {
		renderAt(SLOW);
		expect(line()?.closest('[aria-live]')?.getAttribute('aria-live')).toBe('off');
		expect(status().contains(line())).toBe(false);

		pass(OPENS_AFTER - SLOW);
		expect(button()?.closest('[aria-live]')?.getAttribute('aria-live')).toBe('off');
	});
});
