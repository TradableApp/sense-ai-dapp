import * as Sentry from '@sentry/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { decryptBytes } from '@/lib/crypto';
import { LIMITS, MAX_SEALED_FRAME_CHARS } from '@/lib/liveReasoning/contract';
import {
	type FrameStreamOptions,
	IDLE_GIVE_UP_MS,
	MAX_STALLED_CONNECTIONS,
	startFrameStream,
	type StreamFetch,
	type StreamResponse,
} from '@/lib/liveReasoning/frameTransport';
import type { LiveAnswerState } from '@/lib/liveReasoning/liveReducer';
import { forgetLiveReports } from '@/lib/liveReasoning/liveReport';

import { type SessionEnd, startLiveAnswerSession } from './liveAnswerSession';

vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/crypto', () => ({ decryptBytes: vi.fn() }));
vi.mock('@/lib/liveReasoning/streamProof', () => ({ default: async () => 'proof-42' }));

const RUN = '0123456789abcdef';
/** A well-formed sealed frame naming its seq; what it decrypts to is up to the mocked `decryptBytes`. */
const sealed = (seq: number) => `aXY=.${btoa(`seq${seq}`)}`;
const seqOfSealed = (data: string) => Number(atob(data.split('.')[1]).slice(3));
const ENDPOINT = { url: 'https://stream.example', mode: 'poll' as const };
const LONG_SPAN_MS = 30 * 60 * 1000;
/** The most requests a test answers before it stops responding (a storm shows as this count). */
const STORM_CAP = 1_000;

const frame = (seq: number, body: { type: string; data: unknown }) => ({
	v: 1,
	answerMessageId: '42',
	run: RUN,
	seq,
	replica: 'deadbeef',
	...body,
});
const RESET = { type: 'reset', data: { reason: 'start' } };
/** What the mocked decryption gives: the frame's JSON as bytes. */
const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const STEP = { type: 'step', data: { attempt: 1, title: 'Reading', description: 'Read it.' } };

function onePoll(seq: number): StreamResponse {
	const text = `retry: 2000\n\nid: ${RUN}.${seq}\nevent: frame\ndata: ${sealed(seq)}\n\n`;
	const bytes = new TextEncoder().encode(text);
	let sent = false;
	return {
		status: 200,
		headers: new Headers({ 'Content-Type': 'text/event-stream' }),
		body: {
			getReader: () => ({
				read: async () => {
					if (sent) return { done: true, value: undefined };
					sent = true;
					return { done: false, value: bytes };
				},
				cancel: async () => undefined,
			}),
		} as unknown as ReadableStream<Uint8Array>,
	};
}

const held = (): StreamResponse => ({
	status: 200,
	headers: new Headers(),
	body: {
		getReader: () => ({
			read: () => new Promise(() => {}),
			cancel: async () => undefined,
		}),
	} as unknown as ReadableStream<Uint8Array>,
});

/** A session over the real transport, whose server replays seq `replayed` on every poll. */
function runSession(replayed: number) {
	const fetchImpl = vi.fn(async () =>
		fetchImpl.mock.calls.length > STORM_CAP ? held() : onePoll(replayed),
	);
	const ends: SessionEnd[] = [];
	const states: LiveAnswerState[] = [];
	const session = startLiveAnswerSession({
		answerMessageId: '42',
		sessionKey: {} as CryptoKey,
		endpoint: ENDPOINT,
		startStream: options =>
			startFrameStream({
				...options,
				fetchImpl: fetchImpl as unknown as StreamFetch,
				random: () => 0,
			}),
		onState: state => states.push(state),
		onEnd: end => ends.push(end),
	});
	return { fetchImpl, ends, states, session };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.mocked(decryptBytes).mockReset();
	vi.mocked(Sentry.captureException).mockClear();
	forgetLiveReports();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('a live answer session over the real transport', () => {
	it('asks a bounded number of times for a frame it cannot decrypt, then stops as stalled', async () => {
		vi.mocked(decryptBytes).mockRejectedValue(new Error('OperationError'));
		const h = runSession(0);

		await vi.advanceTimersByTimeAsync(LONG_SPAN_MS);

		expect(h.fetchImpl).toHaveBeenCalledTimes(MAX_STALLED_CONNECTIONS);
		expect(h.ends).toEqual(['stalled']);
		// A dropped frame changes nothing shown, so it re-renders nothing.
		expect(h.states).toEqual([]);
	});

	it('asks a bounded number of times for a frame the schema refuses, then stops as stalled', async () => {
		vi.mocked(decryptBytes).mockResolvedValue(bytesOf({ ...frame(0, RESET), type: 'token' }));
		const h = runSession(0);

		await vi.advanceTimersByTimeAsync(LONG_SPAN_MS);

		expect(h.fetchImpl).toHaveBeenCalledTimes(MAX_STALLED_CONNECTIONS);
		expect(h.ends).toEqual(['stalled']);
	});

	it('polls again at once after each poll whose frame was applied', async () => {
		vi.mocked(decryptBytes).mockImplementation(async (_key, data) => {
			const seq = seqOfSealed(data);
			return bytesOf(frame(seq, seq === 0 ? RESET : STEP));
		});
		// The server sends the frame after the cursor: the n-th poll gets seq n while each applies.
		const fetchImpl = vi.fn(async () => {
			const n = fetchImpl.mock.calls.length - 1;
			return n < 6 ? onePoll(n) : held();
		});
		const states: LiveAnswerState[] = [];
		const session = startLiveAnswerSession({
			answerMessageId: '42',
			sessionKey: {} as CryptoKey,
			endpoint: ENDPOINT,
			startStream: options =>
				startFrameStream({
					...options,
					fetchImpl: fetchImpl as unknown as StreamFetch,
					random: () => 0,
				}),
			onState: state => states.push(state),
			onEnd: () => undefined,
		});

		// Every wait after a poll without progress is at least 1 s; these all come sooner.
		await vi.advanceTimersByTimeAsync(999);

		expect(fetchImpl).toHaveBeenCalledTimes(7);
		expect(states.at(-1)?.nextSeq).toBe(6);
		expect(states.at(-1)?.dropped).toBe(0);
		session.stop();
	});
});

describe('a live answer session', () => {
	/** A session over a stub stream whose events the test hands in directly. */
	function stubSession() {
		let options: FrameStreamOptions | null = null;
		const states: LiveAnswerState[] = [];
		const session = startLiveAnswerSession({
			answerMessageId: '42',
			sessionKey: {} as CryptoKey,
			endpoint: ENDPOINT,
			startStream: given => {
				options = given;
				return { stop: vi.fn(), reconnect: vi.fn(), wake: vi.fn(), isUnavailable: () => false };
			},
			onState: state => states.push(state),
			onEnd: () => undefined,
		});
		const opened = async () => {
			await vi.advanceTimersByTimeAsync(0);
			if (!options) throw new Error('The stream was not started.');
			return options;
		};
		return { session, states, opened };
	}

	it('publishes nothing for a frame whose decryption finishes after it was stopped', async () => {
		let finishDecrypt: (_value: Uint8Array<ArrayBuffer>) => void = () => undefined;
		vi.mocked(decryptBytes).mockReturnValue(
			new Promise(resolve => {
				finishDecrypt = resolve;
			}),
		);
		const h = stubSession();
		const stream = await h.opened();

		const applied = stream.onEvent({ id: `${RUN}.0`, data: sealed(0) });
		h.session.stop();
		finishDecrypt(bytesOf(frame(0, RESET)));
		await applied;

		expect(h.states).toEqual([]);
	});

	it('drops data that is not a sealed frame without trying to decrypt it', async () => {
		const h = stubSession();
		const stream = await h.opened();

		// A dot, as a sealed frame has, but not base64 on either side of it.
		await expect(stream.onEvent({ id: `${RUN}.0`, data: 'not.a sealed frame!' })).resolves.toBe(
			'refused',
		);

		expect(decryptBytes).not.toHaveBeenCalled();
		expect(h.states).toEqual([]);
	});

	it('drops sealed text longer than the largest frame without trying to decrypt it', async () => {
		const h = stubSession();
		const stream = await h.opened();

		const data = `${'A'.repeat(16)}.${'B'.repeat(MAX_SEALED_FRAME_CHARS - 16)}`;
		await expect(stream.onEvent({ id: `${RUN}.0`, data })).resolves.toBe('refused');

		expect(decryptBytes).not.toHaveBeenCalled();
		expect(h.states).toEqual([]);
	});

	it('drops and counts a frame whose plaintext is over the limit, shows nothing and throws nothing', async () => {
		const over = bytesOf({ ...frame(0, RESET), pad: 'x'.repeat(LIMITS.answerFramePlaintextBytes) });
		vi.mocked(decryptBytes).mockResolvedValue(over);
		const h = stubSession();
		const stream = await h.opened();

		await expect(stream.onEvent({ id: `${RUN}.0`, data: sealed(0) })).resolves.toBe('refused');

		expect(h.states).toEqual([]);
	});

	it('counts a dropped frame and shows the count with the next change, not on its own', async () => {
		vi.mocked(decryptBytes)
			.mockRejectedValueOnce(new Error('OperationError'))
			.mockResolvedValueOnce(bytesOf(frame(0, RESET)));
		const h = stubSession();
		const stream = await h.opened();

		await stream.onEvent({ id: `${RUN}.0`, data: sealed(0) });
		await expect(stream.onEvent({ id: `${RUN}.0`, data: sealed(0) })).resolves.toBe('applied');

		expect(h.states).toHaveLength(1);
		expect(h.states[0]).toMatchObject({ dropped: 1, nextSeq: 1 });
	});

	it('re-renders nothing for a frame it already applied', async () => {
		vi.mocked(decryptBytes).mockResolvedValue(bytesOf(frame(0, RESET)));
		const h = stubSession();
		const stream = await h.opened();

		await stream.onEvent({ id: `${RUN}.0`, data: sealed(0) });
		await expect(stream.onEvent({ id: `${RUN}.0`, data: sealed(0) })).resolves.toBe('applied');

		expect(h.states).toHaveLength(1);
	});
});

const unavailable = (): StreamResponse => ({
	status: 503,
	headers: new Headers({ 'Retry-After': '5' }),
	body: null,
});

/** A session over the real transport, answered by `respond` on every request. */
function sessionOver(respond: () => StreamResponse, hidden = { value: false }) {
	const fetchImpl = vi.fn(async () =>
		fetchImpl.mock.calls.length > STORM_CAP ? held() : respond(),
	);
	const ends: SessionEnd[] = [];
	const session = startLiveAnswerSession({
		answerMessageId: '42',
		sessionKey: {} as CryptoKey,
		endpoint: ENDPOINT,
		startStream: options =>
			startFrameStream({
				...options,
				fetchImpl: fetchImpl as unknown as StreamFetch,
				random: () => 0,
			}),
		onState: () => undefined,
		onEnd: end => ends.push(end),
		isHidden: () => hidden.value,
	});
	return { fetchImpl, ends, session };
}

const reports = () => vi.mocked(Sentry.captureException).mock.calls;

/** The one report sent: by kind, with nothing that names the answer, the proof or the stream. */
function expectOneStallReport(kind: string) {
	expect(reports()).toHaveLength(1);
	const [error, context] = reports()[0];
	expect(context).toEqual({
		tags: { check: 'live-reasoning', stall: kind },
		fingerprint: ['live-reasoning', 'stall', kind],
	});
	const sent = JSON.stringify([String(error), (error as Error).name, context]);
	expect(sent).not.toMatch(/42|proof|stream\.example/);
}

// A live view that stops making progress before its answer is reported once, by kind, so a
// stream that never works is seen. Nothing on screen changes.
describe('a live view that stalls is reported', () => {
	it('reports stalled connections once, by kind', async () => {
		vi.mocked(decryptBytes).mockRejectedValue(new Error('OperationError'));
		const h = runSession(0);

		await vi.advanceTimersByTimeAsync(LONG_SPAN_MS);

		expect(h.ends).toEqual(['stalled']);
		expectOneStallReport('stalled');
	});

	it('reports the give-up after ten minutes without progress, by kind', async () => {
		const h = sessionOver(held);

		await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS);

		expect(h.ends).toEqual(['idle']);
		expectOneStallReport('idle');
	});

	it('reports a stream answered 503 until the give-up as unavailable', async () => {
		const h = sessionOver(unavailable);

		await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS);

		expect(h.ends).toEqual(['unavailable']);
		expectOneStallReport('unavailable');
	});

	it('reports a stream answered 503 until the stored answer landed as unavailable', async () => {
		const h = sessionOver(unavailable);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(reports()).toHaveLength(0);

		h.session.land();

		expectOneStallReport('unavailable');
		const calls = h.fetchImpl.mock.calls.length;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.fetchImpl).toHaveBeenCalledTimes(calls);
	});

	it('reports nothing when the stored answer lands on a stream that was working', async () => {
		const h = sessionOver(held);
		await vi.advanceTimersByTimeAsync(60_000);

		h.session.land();

		expect(reports()).toHaveLength(0);
	});

	it('reports nothing for a run the server says is finished', async () => {
		const h = sessionOver(() => ({ status: 410, headers: new Headers(), body: null }));

		await vi.advanceTimersByTimeAsync(0);

		expect(h.ends).toEqual(['finished']);
		expect(reports()).toHaveLength(0);
	});

	it('reports nothing when the tab was hidden at some point, as the give-up clock paused then', async () => {
		vi.mocked(decryptBytes).mockRejectedValue(new Error('OperationError'));
		const h = runSession(0);
		// The hook wakes every session when the tab is shown again.
		h.session.wake();

		await vi.advanceTimersByTimeAsync(LONG_SPAN_MS);

		expect(h.ends).toEqual(['stalled']);
		expect(reports()).toHaveLength(0);
	});

	it('reports a stall again once the stream has moved on after the tab was shown', async () => {
		let stream: FrameStreamOptions | null = null;
		const session = startLiveAnswerSession({
			answerMessageId: '42',
			sessionKey: {} as CryptoKey,
			endpoint: ENDPOINT,
			startStream: given => {
				stream = given;
				return { stop: vi.fn(), reconnect: vi.fn(), wake: vi.fn(), isUnavailable: () => false };
			},
			onState: () => undefined,
			onEnd: () => undefined,
		});
		await vi.advanceTimersByTimeAsync(0);
		if (!stream) throw new Error('The stream was not started.');
		const opened: FrameStreamOptions = stream;
		session.wake();
		// A frame applied after the tab was shown: the stream is live again from here.
		vi.mocked(decryptBytes).mockResolvedValue(bytesOf(frame(0, RESET)));
		await expect(opened.onEvent({ id: `${RUN}.0`, data: sealed(0) })).resolves.toBe('applied');

		opened.onStop('stalled');

		expectOneStallReport('stalled');
	});

	it('reports nothing when the tab is hidden as the view stops', async () => {
		const hidden = { value: false };
		const h = sessionOver(unavailable, hidden);
		await vi.advanceTimersByTimeAsync(60_000);
		hidden.value = true;

		h.session.land();

		expect(reports()).toHaveLength(0);
	});
});
