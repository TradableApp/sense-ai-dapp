import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS, MAX_SEALED_FRAME_CHARS } from '@/lib/liveReasoning/contract';

import {
	HELD_OPEN_MS,
	IDLE_GIVE_UP_MS,
	MAX_DATA_LINES_PER_EVENT,
	MAX_EVENT_CHARS,
	MAX_LINE_CHARS,
	MAX_REFUSED_FRAMES_PER_CONNECTION,
	MAX_STALLED_CONNECTIONS,
	MIN_RETRY_MS,
	STALLED_RESPONSE_MS,
	startFrameStream,
	type StreamEvent,
	type StreamFetch,
	type StreamRequestInit,
	type StreamResponse,
	UNAVAILABLE_RESPONSES_TO_REPORT,
} from './frameTransport';

const URL_42 = 'https://stream.example/stream/42';
const PROOF = 'zmsj4OksK8D2N9JMs__j2qRCsgSGomdTiRR9Dl6UUb4';
const RUN = '0123456789abcdef';
const STREAM_RETRY_MS = 2_000;

/** A response body that yields the given chunks, then ends (or stays open when `hold`). */
function body(chunks: string[], { hold = false } = {}) {
	const encoder = new TextEncoder();
	const queue = [...chunks];
	let cancelled = false;
	return {
		getReader: () => ({
			read: async () => {
				const next = queue.shift();
				if (next !== undefined) return { done: false, value: encoder.encode(next) };
				if (hold && !cancelled) await new Promise(() => {});
				return { done: true, value: undefined };
			},
			cancel: async () => {
				cancelled = true;
			},
		}),
	} as unknown as ReadableStream<Uint8Array>;
}

const ok = (chunks: string[], opts?: { hold?: boolean }): StreamResponse => ({
	status: 200,
	headers: new Headers({ 'Content-Type': 'text/event-stream' }),
	body: body(chunks, opts),
});

/**
 * A response body that yields the given chunks, stays open for `openMs`, then ends as the server
 * ends a connection at its lifetime, or fails as a proxy cutting it does (`cut`).
 */
function heldBody(chunks: string[], openMs: number, { cut = false } = {}) {
	const encoder = new TextEncoder();
	const queue = [...chunks];
	let wait: ReturnType<typeof setTimeout> | null = null;
	let release: () => void = () => undefined;
	let cancelled = false;
	return {
		getReader: () => ({
			read: async () => {
				const next = queue.shift();
				if (next !== undefined) return { done: false, value: encoder.encode(next) };
				await new Promise<void>(resolve => {
					release = resolve;
					wait = setTimeout(resolve, openMs);
				});
				if (cut && !cancelled) throw new TypeError('network error');
				return { done: true, value: undefined };
			},
			// A cancelled read ends at once and leaves no timer behind, as a real body does.
			cancel: async () => {
				cancelled = true;
				if (wait) clearTimeout(wait);
				release();
			},
		}),
	} as unknown as ReadableStream<Uint8Array>;
}

const held = (chunks: string[], openMs: number, opts?: { cut?: boolean }): StreamResponse => ({
	status: 200,
	headers: new Headers({ 'Content-Type': 'text/event-stream' }),
	body: heldBody(chunks, openMs, opts),
});

const refusal = (status: number, retryAfter?: string): StreamResponse => ({
	status,
	headers: new Headers(retryAfter ? { 'Retry-After': retryAfter } : {}),
	body: body([]),
});

const event = (seq: number, data = `iv${seq}.ct${seq}`) =>
	`id: ${RUN}.${seq}\nevent: frame\ndata: ${data}\n\n`;

interface Harness {
	fetchImpl: ReturnType<typeof vi.fn>;
	events: StreamEvent[];
	stops: string[];
	cursor: { value: string | null };
	handle: ReturnType<typeof startFrameStream>;
}

interface StartOptions {
	/** False: frames arrive but never move the cursor (undecryptable, refused by the schema). */
	applies?: boolean;
	/** True: a frame is applied a few milliseconds after it arrives, as a decrypt is. */
	appliesLater?: boolean;
	/** True: every frame is refused (undecryptable, outside the schema), as a junk flood is. */
	refuses?: boolean;
	/** The response given once the listed ones run out; a held-open empty stream by default. */
	repeat?: () => StreamResponse;
}

/** The most requests a test answers before it stops responding (a storm shows as this count). */
const STORM_CAP = 1_000;
/** How long `appliesLater` takes to apply a frame: the response has ended by then. */
const APPLY_DELAY_MS = 5;

function start(responses: Array<StreamResponse | Error>, opts: StartOptions = {}): Harness {
	const {
		applies = true,
		appliesLater = false,
		refuses = false,
		repeat = () => ok([], { hold: true }),
	} = opts;
	const queue = [...responses];
	const fetchImpl = vi.fn(async (_url: string, init: StreamRequestInit) => {
		const next =
			fetchImpl.mock.calls.length > STORM_CAP ? ok([], { hold: true }) : queue.shift() ?? repeat();
		if (next instanceof Error) throw next;
		// The request is aborted through its signal, as a real fetch is.
		if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
		return next;
	});
	const events: StreamEvent[] = [];
	const stops: string[] = [];
	const cursor = { value: null as string | null };
	const apply = (e: StreamEvent) => {
		if (applies) cursor.value = e.id;
	};
	const handle = startFrameStream({
		url: URL_42,
		proof: PROOF,
		// The cursor follows the frames applied, as the reducer's does.
		onEvent: e => {
			events.push(e);
			if (refuses) return 'refused' as const;
			if (!appliesLater) return apply(e);
			return new Promise<void>(resolve => {
				setTimeout(() => {
					apply(e);
					resolve();
				}, APPLY_DELAY_MS);
			});
		},
		getCursor: () => cursor.value,
		onStop: reason => stops.push(reason),
		fetchImpl: fetchImpl as unknown as StreamFetch,
		random: () => 0,
	});
	return { fetchImpl, events, stops, cursor, handle };
}

const headersOf = (h: Harness, call: number) =>
	new Headers(h.fetchImpl.mock.calls[call][1].headers as ConstructorParameters<typeof Headers>[0]);

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('the frame transport', () => {
	it('reads frame events split at any point, a line included, and skips comments', async () => {
		const whole = `retry: 2000\n\n: ping\n\n${event(0)}${event(1)}`;
		const h = start([
			ok([whole.slice(0, 20), whole.slice(20, 37), whole.slice(37, 61), whole.slice(61)]),
		]);

		await vi.advanceTimersByTimeAsync(0);

		expect(h.events).toEqual([
			{ id: `${RUN}.0`, data: 'iv0.ct0' },
			{ id: `${RUN}.1`, data: 'iv1.ct1' },
		]);
		h.handle.stop();
	});

	it('ignores an event of another name or with no id', async () => {
		const h = start([
			ok([`id: ${RUN}.0\nevent: other\ndata: x.y\n\nevent: frame\ndata: x.y\n\n${event(1)}`]),
		]);

		await vi.advanceTimersByTimeAsync(0);

		expect(h.events.map(e => e.id)).toEqual([`${RUN}.1`]);
		h.handle.stop();
	});

	it('sends the proof in a header and never in the URL', async () => {
		const h = start([ok([], { hold: true })]);

		await vi.advanceTimersByTimeAsync(0);

		const [url, init] = h.fetchImpl.mock.calls[0];
		expect(url).toBe(URL_42);
		expect(url).not.toContain(PROOF);
		expect(headersOf(h, 0).get('X-SenseAI-Stream-Proof')).toBe(PROOF);
		expect(headersOf(h, 0).get('Accept')).toBe('text/event-stream');
		expect(headersOf(h, 0).has('Last-Event-ID')).toBe(false);
		expect(init).toMatchObject({
			credentials: 'omit',
			cache: 'no-store',
			mode: 'cors',
			referrerPolicy: 'no-referrer',
		});
		h.handle.stop();
	});

	it('reconnects with Last-Event-ID after the server ends the response', async () => {
		const h = start([ok([event(0), event(1)]), ok([], { hold: true })]);

		// A response that delivered frames is followed at once (0 ms) by the next connection.
		await vi.advanceTimersByTimeAsync(0);

		expect(h.fetchImpl).toHaveBeenCalledTimes(2);
		expect(headersOf(h, 1).get('Last-Event-ID')).toBe(`${RUN}.1`);
		h.handle.stop();
	});

	it('waits the retry line before reconnecting after a response that carried no frame', async () => {
		const h = start([ok(['retry: 3000\n\n: ping\n\n']), ok([], { hold: true })]);
		await vi.advanceTimersByTimeAsync(0);

		// The server's retry line said 3 000 ms.
		await vi.advanceTimersByTimeAsync(2_999);
		expect(h.fetchImpl).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.fetchImpl).toHaveBeenCalledTimes(2);
		h.handle.stop();
	});

	it.each([
		[404, '2', 2_000],
		[429, '5', 5_000],
		[503, '10', 10_000],
	])('retries a %i after its Retry-After of %s s', async (status, retryAfter, waitMs) => {
		const h = start([refusal(status, retryAfter), ok([], { hold: true })]);
		await vi.advanceTimersByTimeAsync(0);

		// Retry-After is in seconds: the next request goes exactly waitMs later, not before.
		await vi.advanceTimersByTimeAsync(waitMs - 1);
		expect(h.fetchImpl).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.fetchImpl).toHaveBeenCalledTimes(2);
		h.handle.stop();
	});

	it.each([
		[404, 'a refusal that is retried'],
		[403, 'a refusal that stops the stream'],
		[500, 'a status the contract does not name'],
	])('discards the body of a %i (%s), so the connection is released', async status => {
		const cancel = vi.fn(async () => undefined);
		const refused: StreamResponse = {
			status,
			headers: new Headers(),
			body: { cancel } as unknown as ReadableStream<Uint8Array>,
		};
		const h = start([refused, ok([], { hold: true })]);
		await vi.advanceTimersByTimeAsync(0);

		expect(cancel).toHaveBeenCalledTimes(1);
		h.handle.stop();
	});

	it('still retries when discarding a refused body fails', async () => {
		const refused: StreamResponse = {
			status: 404,
			headers: new Headers({ 'Retry-After': '2' }),
			body: {
				cancel: async () => {
					throw new Error('locked');
				},
			} as unknown as ReadableStream<Uint8Array>,
		};
		const h = start([refused, ok([], { hold: true })]);
		await vi.advanceTimersByTimeAsync(2_000);

		expect(h.fetchImpl).toHaveBeenCalledTimes(2);
		h.handle.stop();
	});

	it('never retries sooner than the 1 s floor, whatever Retry-After says', async () => {
		const h = start([refusal(503, '0'), ok([], { hold: true })]);
		await vi.advanceTimersByTimeAsync(0);

		await vi.advanceTimersByTimeAsync(MIN_RETRY_MS - 1);
		expect(h.fetchImpl).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.fetchImpl).toHaveBeenCalledTimes(2);
		expect(MIN_RETRY_MS).toBe(1_000);
		h.handle.stop();
	});

	it('backs off after a network failure, doubling from 1 s', async () => {
		const h = start([new TypeError('Failed to fetch'), new TypeError('Failed to fetch')]);
		await vi.advanceTimersByTimeAsync(0);

		// With no jitter (random = 0): 1 000 ms after the first failure, 2 000 ms after the second.
		await vi.advanceTimersByTimeAsync(1_000);
		expect(h.fetchImpl).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1_999);
		expect(h.fetchImpl).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.fetchImpl).toHaveBeenCalledTimes(3);
		h.handle.stop();
	});

	it.each([
		[403, 'proof-refused'],
		[410, 'finished'],
		[400, 'bad-request'],
	])('stops on a %i and asks no more', async (status, reason) => {
		const h = start([refusal(status)]);
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(60_000);

		expect(h.stops).toEqual([reason]);
		expect(h.fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('aborts the open request when stopped and asks no more', async () => {
		const h = start([ok([], { hold: true })]);
		await vi.advanceTimersByTimeAsync(0);
		const { signal } = h.fetchImpl.mock.calls[0][1] as StreamRequestInit;

		h.handle.stop();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(signal?.aborted).toBe(true);
		expect(h.fetchImpl).toHaveBeenCalledTimes(1);
		expect(h.stops).toEqual([]);
	});

	it('reconnects with no cursor when asked for a fresh connection', async () => {
		const h = start([ok([event(0)], { hold: true }), ok([], { hold: true })]);
		await vi.advanceTimersByTimeAsync(0);
		expect(h.cursor.value).toBe(`${RUN}.0`);

		h.handle.reconnect(true);
		await vi.advanceTimersByTimeAsync(0);

		expect(h.fetchImpl).toHaveBeenCalledTimes(2);
		expect(headersOf(h, 1).has('Last-Event-ID')).toBe(false);
		h.handle.stop();
	});

	it('reconnects from the cursor when asked to', async () => {
		const h = start([ok([event(0)], { hold: true }), ok([], { hold: true })]);
		await vi.advanceTimersByTimeAsync(0);

		h.handle.reconnect(false);
		await vi.advanceTimersByTimeAsync(0);

		expect(headersOf(h, 1).get('Last-Event-ID')).toBe(`${RUN}.0`);
		h.handle.stop();
	});

	it('gives up after 10 minutes without a frame', async () => {
		const h = start([]);
		await vi.advanceTimersByTimeAsync(0);

		// IDLE_GIVE_UP_MS = 10 min = 600 000 ms, counted from the start with no frame since.
		await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS - 1);
		expect(h.stops).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);

		expect(IDLE_GIVE_UP_MS).toBe(600_000);
		expect(h.stops).toEqual(['idle']);
	});

	describe('a quiet connection the server held open', () => {
		/** The server's connection lifetime under the proxy's 30 s limit. */
		const LIFETIME_MS = 25_000;
		const QUIET = ['retry: 2000\n\n: ping\n\n'];

		it('reconnects at once when the server ends it at its lifetime', async () => {
			const h = start([held(QUIET, LIFETIME_MS), ok([], { hold: true })]);
			await vi.advanceTimersByTimeAsync(LIFETIME_MS - 1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(1);
			// No wait for the retry line: a frame made in that wait would be shown that much late.
			// The retry line said 2 000 ms; the next request is made before that has passed.
			await vi.advanceTimersByTimeAsync(STREAM_RETRY_MS - 1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			h.handle.stop();
		});

		it('still waits the retry line when the response ended sooner than a held connection does', async () => {
			const h = start([held(QUIET, HELD_OPEN_MS - 1), ok([], { hold: true })]);
			await vi.advanceTimersByTimeAsync(HELD_OPEN_MS - 1);
			await vi.advanceTimersByTimeAsync(STREAM_RETRY_MS - 1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			h.handle.stop();
		});

		it('asks at most once per held connection, however long the answer stays quiet', async () => {
			const h = start([], { repeat: () => held(QUIET, LIFETIME_MS) });
			// 10 lifetimes of 25 s: the first request and one more as each connection ends (a 2 s
			// wait after each would make it 10, and a storm far more).
			await vi.advanceTimersByTimeAsync(10 * LIFETIME_MS + STREAM_RETRY_MS - 1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(11);
			h.handle.stop();
		});

		it('waits the first backoff step, and no longer, each time a proxy cuts it', async () => {
			const h = start([], { repeat: () => held(QUIET, LIFETIME_MS, { cut: true }) });
			await vi.advanceTimersByTimeAsync(0);
			// Six cuts in a row: each is followed by MIN_RETRY_MS (random is 0, so no jitter), never
			// by a doubled wait, since a connection that was held is not a failing server.
			const cutOnce = async (cuts: number) => {
				await vi.advanceTimersByTimeAsync(LIFETIME_MS + MIN_RETRY_MS - 1);
				expect(h.fetchImpl).toHaveBeenCalledTimes(cuts);
				await vi.advanceTimersByTimeAsync(1);
				expect(h.fetchImpl).toHaveBeenCalledTimes(cuts + 1);
			};
			await [1, 2, 3, 4, 5, 6].reduce(
				(before, cuts) => before.then(() => cutOnce(cuts)),
				Promise.resolve(),
			);
			h.handle.stop();
		});
	});

	describe('progress is the cursor moving, not a frame arriving', () => {
		const LONG_LINE = `data: ${'x'.repeat(MAX_LINE_CHARS + 1)}`;
		const LONG_SPAN_MS = 30 * 60 * 1000;

		it.each([
			['a frame that is never applied, replayed on every connection', () => ok([event(1)])],
			['an over-long line', () => ok([LONG_LINE])],
			['a frame that is never applied, then an over-long line', () => ok([event(1), LONG_LINE])],
		])('%s: a bounded number of requests, then it stops as stalled', async (_case, respond) => {
			const h = start([], { applies: false, repeat: respond });

			await vi.advanceTimersByTimeAsync(LONG_SPAN_MS);

			expect(h.fetchImpl).toHaveBeenCalledTimes(MAX_STALLED_CONNECTIONS);
			expect(h.stops).toEqual(['stalled']);
		});

		it('backs off between connections that made no progress, doubling from 1 s', async () => {
			const h = start([], { applies: false, repeat: () => ok([event(1)]) });
			await vi.advanceTimersByTimeAsync(0);
			expect(h.fetchImpl).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(MIN_RETRY_MS - 1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			await vi.advanceTimersByTimeAsync(2 * MIN_RETRY_MS - 1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			await vi.advanceTimersByTimeAsync(1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(3);
			h.handle.stop();
		});

		it('reconnects at once after each response that moved the cursor, a frame per poll', async () => {
			const polls = [1, 2, 3, 4, 5, 6, 7, 8].map(seq => ok([event(seq)]));
			const h = start(polls);

			// Any wait after a response without progress is at least the 1 s floor.
			await vi.advanceTimersByTimeAsync(MIN_RETRY_MS - 1);

			expect(h.fetchImpl).toHaveBeenCalledTimes(polls.length + 1);
			expect(headersOf(h, polls.length).get('Last-Event-ID')).toBe(`${RUN}.8`);
			expect(h.stops).toEqual([]);
			h.handle.stop();
		});

		it('waits for frames still being applied before judging the response', async () => {
			const polls = [1, 2, 3, 4, 5, 6, 7, 8].map(seq => ok([event(seq)]));
			const h = start(polls, { appliesLater: true });

			await vi.advanceTimersByTimeAsync(MIN_RETRY_MS - 1);

			expect(h.fetchImpl).toHaveBeenCalledTimes(polls.length + 1);
			expect(headersOf(h, polls.length).get('Last-Event-ID')).toBe(`${RUN}.8`);
			h.handle.stop();
		});

		it('reconnects at once after a response that ended once its frames were applied', async () => {
			const h = start([ok([event(0), event(1), event(2)])], { appliesLater: true });

			await vi.advanceTimersByTimeAsync(MIN_RETRY_MS - 1);

			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			h.handle.stop();
		});

		it('counts again from nothing after any progress', async () => {
			const stuck = () => ok([event(1)]);
			const responses = [
				...Array.from({ length: MAX_STALLED_CONNECTIONS - 1 }, stuck),
				ok([event(0)]),
				...Array.from({ length: MAX_STALLED_CONNECTIONS - 1 }, stuck),
			];
			let applied = false;
			// Only the frame with seq 0 is applied; the replayed seq 1 never is.
			const fetchImpl = vi.fn(async () => responses.shift() ?? ok([], { hold: true }));
			const cursor = { value: null as string | null };
			const stops: string[] = [];
			const handle = startFrameStream({
				url: URL_42,
				proof: PROOF,
				onEvent: e => {
					if (e.id === `${RUN}.0`) {
						cursor.value = e.id;
						applied = true;
					}
				},
				getCursor: () => cursor.value,
				onStop: reason => stops.push(reason),
				fetchImpl: fetchImpl as unknown as StreamFetch,
				random: () => 0,
			});

			// Shorter than the idle limit, which the held-open last connection would reach.
			await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS / 2);

			expect(applied).toBe(true);
			expect(stops).toEqual([]);
			// 2N - 1 connections answered as listed, then one held open: never stopped.
			expect(fetchImpl).toHaveBeenCalledTimes(2 * MAX_STALLED_CONNECTIONS);
			handle.stop();
		});

		it('keeps polling through quiet responses that carry no frame, at the server pace', async () => {
			const quiet = () => ok([`retry: ${STREAM_RETRY_MS}\n\n: ping\n\n`]);
			const responses = [...Array.from({ length: 25 }, quiet), ok([event(0)])];
			const h = start(responses);

			// Each quiet response is followed after the server's retry line, never stopped for it.
			await vi.advanceTimersByTimeAsync(25 * STREAM_RETRY_MS + MIN_RETRY_MS - 1);

			expect(h.stops).toEqual([]);
			expect(h.events.map(e => e.id)).toEqual([`${RUN}.0`]);
			expect(h.fetchImpl).toHaveBeenCalledTimes(27);
			h.handle.stop();
		});
	});

	describe('timers and limits', () => {
		it('starts the idle wait again on each applied frame, so a flowing stream is never idle', async () => {
			const h = start([ok([event(0)], { hold: true })]);
			await vi.advanceTimersByTimeAsync(0);
			const fiveMinutes = 5 * 60 * 1000;

			// A frame every five minutes for twenty minutes, each on a fresh connection.
			for (let seq = 1; seq <= 4; seq += 1) {
				// eslint-disable-next-line no-await-in-loop
				await vi.advanceTimersByTimeAsync(fiveMinutes);
				h.fetchImpl.mockResolvedValueOnce(ok([event(seq)], { hold: true }));
				h.handle.reconnect(false);
			}
			await vi.advanceTimersByTimeAsync(fiveMinutes);

			expect(h.stops).toEqual([]);
			await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS);
			expect(h.stops).toEqual(['idle']);
		});

		it('ends a response that never ends once what it delivers has moved the cursor nowhere for a while', async () => {
			// One held-open connection that receives an unappliable frame every 10 s.
			const chunks = Array.from({ length: 60 }, () => event(1));
			// Typed by assertion: it is set inside the reader below, which narrowing cannot see.
			let push = null as (() => void) | null;
			const encoder = new TextEncoder();
			const trickle: StreamResponse = {
				status: 200,
				headers: new Headers(),
				body: {
					getReader: () => ({
						read: () =>
							new Promise(resolve => {
								push = () => resolve({ done: false, value: encoder.encode(chunks.shift() ?? '') });
							}),
						cancel: async () => undefined,
					}),
				} as unknown as ReadableStream<Uint8Array>,
			};
			const h = start([trickle], { applies: false });
			await vi.advanceTimersByTimeAsync(0);

			// Judged from the first frame that moved nothing, not from each one after it.
			for (let s = 0; s < STALLED_RESPONSE_MS - 10_000; s += 10_000) {
				push?.();
				// eslint-disable-next-line no-await-in-loop
				await vi.advanceTimersByTimeAsync(10_000);
			}
			expect(h.fetchImpl).toHaveBeenCalledTimes(1);
			push?.();
			await vi.advanceTimersByTimeAsync(10_000 + MIN_RETRY_MS);

			// Judged stalled: the next connection comes after the backoff, not after 10 minutes.
			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			expect(h.stops).toEqual([]);
			h.handle.stop();
		});

		it('keeps a held-open response that brings only heartbeats, at the server pace', async () => {
			const h = start([ok([': ping\n\n'], { hold: true })]);

			await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS - 1);

			expect(h.fetchImpl).toHaveBeenCalledTimes(1);
			expect(h.stops).toEqual([]);
			await vi.advanceTimersByTimeAsync(1);
			expect(h.stops).toEqual(['idle']);
		});

		it('backs off from 1 s again after progress, not from where the failures left off', async () => {
			const fail = () => new TypeError('Failed to fetch');
			const h = start([fail(), fail(), ok([event(0)]), fail(), ok([], { hold: true })]);
			await vi.advanceTimersByTimeAsync(0);
			// Failures at 0 and 1 s; the response with a frame at 3 s; the next request at once.
			await vi.advanceTimersByTimeAsync(3_000 + 1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(4);

			// That request failed: the next comes 1 s later, not 4 s.
			await vi.advanceTimersByTimeAsync(MIN_RETRY_MS);
			expect(h.fetchImpl).toHaveBeenCalledTimes(5);
			h.handle.stop();
		});

		it('never waits less than the 1 s floor, whatever the retry line says', async () => {
			const h = start([ok(['retry: 0\n\n: ping\n\n']), ok([], { hold: true })]);
			await vi.advanceTimersByTimeAsync(0);

			await vi.advanceTimersByTimeAsync(MIN_RETRY_MS - 1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			h.handle.stop();
		});

		it('uses the backoff when Retry-After is not a short whole number of seconds', async () => {
			const h = start([refusal(503, '999999'), ok([], { hold: true })]);
			await vi.advanceTimersByTimeAsync(0);

			await vi.advanceTimersByTimeAsync(MIN_RETRY_MS);

			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			h.handle.stop();
		});

		it('takes a CRLF split across two chunks as one line end', async () => {
			const h = start([
				ok([`id: ${RUN}.0\r`, `\nevent: frame\r\ndata: iv.ct\r\n\r\n`], { hold: true }),
			]);

			await vi.advanceTimersByTimeAsync(0);

			expect(h.events).toEqual([{ id: `${RUN}.0`, data: 'iv.ct' }]);
			h.handle.stop();
		});
	});

	describe('what a response may hold', () => {
		it('follows no redirect, so the proof header never reaches another origin', async () => {
			const h = start([ok([], { hold: true })]);

			await vi.advanceTimersByTimeAsync(0);

			expect(h.fetchImpl.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
			h.handle.stop();
		});

		it('carries the largest frame the contract allows, in one data line', async () => {
			const data = `${'A'.repeat(16)}.${'B'.repeat(MAX_SEALED_FRAME_CHARS - 17)}`;
			const h = start([ok([event(0, data)], { hold: true })]);

			await vi.advanceTimersByTimeAsync(0);

			expect(data).toHaveLength(MAX_SEALED_FRAME_CHARS);
			expect(h.events).toEqual([{ id: `${RUN}.0`, data }]);
			h.handle.stop();
		});

		it('holds a data line of exactly the line cap across chunks, and refuses one longer', async () => {
			const largest = `${'A'.repeat(16)}.${'B'.repeat(MAX_SEALED_FRAME_CHARS - 17)}`;
			const head = `id: ${RUN}.0\nevent: frame\n`;
			const kept = start([ok([`${head}data: ${largest}`, '\n\n'], { hold: true })]);
			const refused = start([ok([`${head}data: ${largest}B`, '\n\n'], { hold: true })]);

			await vi.advanceTimersByTimeAsync(0);

			expect(`data: ${largest}`).toHaveLength(MAX_LINE_CHARS);
			expect(kept.events).toEqual([{ id: `${RUN}.0`, data: largest }]);
			expect(refused.events).toEqual([]);
			kept.handle.stop();
			refused.handle.stop();
		});

		it.each([
			['a comment', `: ${'x'.repeat(MAX_LINE_CHARS)}`],
			['an id', `id: ${'x'.repeat(MAX_LINE_CHARS)}`],
		])(
			'refuses %s line over the line cap that arrives whole in one chunk, as one split across chunks',
			async (_case, line) => {
				const h = start([], { repeat: () => ok([`${line}\n`]) });

				await vi.advanceTimersByTimeAsync(30 * 60 * 1000);

				expect(line.length).toBeGreaterThan(MAX_LINE_CHARS);
				expect(h.fetchImpl).toHaveBeenCalledTimes(MAX_STALLED_CONNECTIONS);
				expect(h.stops).toEqual(['stalled']);
			},
		);

		it('carries the largest frame when its CRLF is split across two chunks', async () => {
			// The held CR ends the line; it is not a character of it.
			const data = `${'A'.repeat(16)}.${'B'.repeat(MAX_SEALED_FRAME_CHARS - 17)}`;
			const h = start([
				ok([`id: ${RUN}.0\r\nevent: frame\r\ndata: ${data}\r`, '\n\r\n'], { hold: true }),
			]);

			await vi.advanceTimersByTimeAsync(0);

			expect(h.events).toEqual([{ id: `${RUN}.0`, data }]);
			h.handle.stop();
		});

		it('sizes its line and event caps from the largest sealed frame, and no larger', () => {
			expect(MAX_LINE_CHARS).toBe('data: '.length + MAX_SEALED_FRAME_CHARS);
			expect(MAX_EVENT_CHARS).toBe(MAX_SEALED_FRAME_CHARS + 1);
		});

		it("takes its caps from the contract's constant and holds no copy of the figure", () => {
			const source = readFileSync(
				resolvePath(process.cwd(), 'src/lib/liveReasoning/frameTransport.ts'),
				'utf8',
			).replace(/(\d)_(?=\d)/g, '$1');
			const figures = [
				MAX_SEALED_FRAME_CHARS,
				MAX_LINE_CHARS,
				MAX_EVENT_CHARS,
				LIMITS.answerFramePlaintextBytes,
			];

			expect(source).toMatch(/MAX_LINE_CHARS = 'data: '\.length \+ MAX_SEALED_FRAME_CHARS;/);
			expect(source).toMatch(/MAX_EVENT_CHARS = MAX_SEALED_FRAME_CHARS \+ 1;/);
			figures.forEach(n => expect(source).not.toMatch(new RegExp(`\\b${n}\\b`)));
			expect(source).not.toMatch(/\d\s*\*\s*1024/);
		});

		it('takes data lines that add up past the event cap as no frame, and stops after a few', async () => {
			const line = `data: ${'x'.repeat(1024)}\n`;
			const lines = Array.from({ length: Math.ceil(MAX_EVENT_CHARS / 1024) + 1 }, () => line);
			const h = start([], { repeat: () => ok([`id: ${RUN}.0\nevent: frame\n`, ...lines]) });

			await vi.advanceTimersByTimeAsync(30 * 60 * 1000);

			expect(h.events).toEqual([]);
			expect(h.fetchImpl).toHaveBeenCalledTimes(MAX_STALLED_CONNECTIONS);
			expect(h.stops).toEqual(['stalled']);
		});
	});

	describe('a hostile response', () => {
		it('takes an event with more than one data line as no frame: a sealed frame is one line', async () => {
			const twoLines = `id: ${RUN}.0\nevent: frame\ndata: aXY=\ndata: Y3Q=\n\n`;
			const h = start([], { repeat: () => ok([twoLines]) });

			await vi.advanceTimersByTimeAsync(30 * 60 * 1000);

			expect(MAX_DATA_LINES_PER_EVENT).toBe(1);
			expect(h.events).toEqual([]);
			expect(h.fetchImpl).toHaveBeenCalledTimes(MAX_STALLED_CONNECTIONS);
			expect(h.stops).toEqual(['stalled']);
		});

		it('refuses an event of many empty data lines at its second line', async () => {
			const head = `id: ${RUN}.0\nevent: frame\n`;
			const h = start([], { repeat: () => ok([head, 'data:\n'.repeat(200_000)]) });

			await vi.advanceTimersByTimeAsync(30 * 60 * 1000);

			expect(h.events).toEqual([]);
			expect(h.stops).toEqual(['stalled']);
		});

		it('reads a line that arrives a few characters at a time in time that grows with its length only', async () => {
			// About the longest line allowed, in chunks of 64 characters: rescanning what is
			// pending on each chunk would take minutes here.
			const data = `${'A'.repeat(16)}.${'B'.repeat(MAX_SEALED_FRAME_CHARS - 17)}`;
			const whole = event(0, data);
			const chunks = Array.from({ length: Math.ceil(whole.length / 64) }, (_, i) =>
				whole.slice(i * 64, (i + 1) * 64),
			);
			const began = process.hrtime.bigint();
			const h = start([ok(chunks, { hold: true })]);

			await vi.advanceTimersByTimeAsync(0);

			const elapsedMs = Number(process.hrtime.bigint() - began) / 1e6;
			expect(h.events).toEqual([{ id: `${RUN}.0`, data }]);
			expect(elapsedMs).toBeLessThan(3_000);
			h.handle.stop();
		});

		it('ends a connection that floods it with refused frames and counts it as stalled', async () => {
			const flood = Array.from({ length: 2_000 }, (_, i) => event(i, 'aXY=.Y3Q=')).join('');
			const h = start([], { refuses: true, repeat: () => ok([flood], { hold: true }) });

			await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

			// Each connection hands on no frame past the cap, then is ended; a few such end it all.
			expect(h.events.length).toBe(MAX_STALLED_CONNECTIONS * MAX_REFUSED_FRAMES_PER_CONNECTION);
			expect(h.fetchImpl).toHaveBeenCalledTimes(MAX_STALLED_CONNECTIONS);
			expect(h.stops).toEqual(['stalled']);
		});

		it('hands on the frames of a chunk one at a time, each once the one before has settled', async () => {
			const two = `${event(0)}${event(1)}`;
			let inFlight = 0;
			let most = 0;
			const fetchImpl = vi.fn(async () => ok([two], { hold: true }));
			const handle = startFrameStream({
				url: URL_42,
				proof: PROOF,
				onEvent: () => {
					inFlight += 1;
					most = Math.max(most, inFlight);
					return new Promise<void>(resolve => {
						setTimeout(() => {
							inFlight -= 1;
							resolve();
						}, APPLY_DELAY_MS);
					});
				},
				getCursor: () => null,
				onStop: () => undefined,
				fetchImpl: fetchImpl as unknown as StreamFetch,
				random: () => 0,
			});

			await vi.advanceTimersByTimeAsync(APPLY_DELAY_MS * 4);

			expect(most).toBe(1);
			handle.stop();
		});
	});

	describe('a hidden tab', () => {
		function startWithVisibility(responses: StreamResponse[]) {
			const visibility = { hidden: false };
			const queue = [...responses];
			const fetchImpl = vi.fn(async () => queue.shift() ?? ok([], { hold: true }));
			const cursor = { value: null as string | null };
			const stops: string[] = [];
			const handle = startFrameStream({
				url: URL_42,
				proof: PROOF,
				onEvent: e => {
					cursor.value = e.id;
				},
				getCursor: () => cursor.value,
				onStop: reason => stops.push(reason),
				fetchImpl: fetchImpl as unknown as StreamFetch,
				random: () => 0,
				isHidden: () => visibility.hidden,
			});
			return { visibility, fetchImpl, stops, handle };
		}

		it('opens no connection while hidden, never goes idle for it, and resumes from the cursor when woken', async () => {
			const h = startWithVisibility([ok([event(0)])]);
			h.visibility.hidden = true;
			await vi.advanceTimersByTimeAsync(0);
			expect(h.fetchImpl).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(2 * IDLE_GIVE_UP_MS);
			expect(h.fetchImpl).toHaveBeenCalledTimes(1);
			expect(h.stops).toEqual([]);

			h.visibility.hidden = false;
			h.handle.wake();
			await vi.advanceTimersByTimeAsync(0);

			expect(h.fetchImpl).toHaveBeenCalledTimes(2);
			const init = h.fetchImpl.mock.calls[1] as unknown as [string, StreamRequestInit];
			expect(
				new Headers(init[1].headers as ConstructorParameters<typeof Headers>[0]).get(
					'Last-Event-ID',
				),
			).toBe(`${RUN}.0`);
			h.handle.stop();
		});

		it('connects nothing on a wake when no connection was skipped', async () => {
			const h = startWithVisibility([]);
			await vi.advanceTimersByTimeAsync(0);

			h.handle.wake();
			await vi.advanceTimersByTimeAsync(0);

			expect(h.fetchImpl).toHaveBeenCalledTimes(1);
			h.handle.stop();
		});

		it.each([false, true])(
			'opens no request for a reconnect asked for while hidden, and makes it when woken (fresh: %s)',
			async fresh => {
				const h = startWithVisibility([ok([event(0)])]);
				h.visibility.hidden = true;
				await vi.advanceTimersByTimeAsync(0);
				expect(h.fetchImpl).toHaveBeenCalledTimes(1);

				// A gap's reconnect, asked for by the session while the tab is hidden.
				h.handle.reconnect(fresh);
				await vi.advanceTimersByTimeAsync(2 * IDLE_GIVE_UP_MS);
				expect(h.fetchImpl).toHaveBeenCalledTimes(1);
				expect(h.stops).toEqual([]);

				h.visibility.hidden = false;
				h.handle.wake();
				await vi.advanceTimersByTimeAsync(0);

				expect(h.fetchImpl).toHaveBeenCalledTimes(2);
				const init = h.fetchImpl.mock.calls[1] as unknown as [string, StreamRequestInit];
				expect(
					new Headers(init[1].headers as ConstructorParameters<typeof Headers>[0]).get(
						'Last-Event-ID',
					),
				).toBe(fresh ? null : `${RUN}.0`);
				h.handle.stop();
			},
		);

		it('keeps one open request when a reconnect made while hidden is followed by a wake', async () => {
			const h = startWithVisibility([ok([event(0)])]);
			h.visibility.hidden = true;
			await vi.advanceTimersByTimeAsync(0);
			// A gap's reconnect while hidden opens nothing; the wake makes the one request.
			h.handle.reconnect(false);
			await vi.advanceTimersByTimeAsync(0);

			h.visibility.hidden = false;
			h.handle.wake();
			await vi.advanceTimersByTimeAsync(0);

			const signals = h.fetchImpl.mock.calls.map(
				call => (call as unknown as [string, StreamRequestInit])[1].signal,
			);
			expect(signals).toHaveLength(2);
			expect(signals.filter(signal => !signal?.aborted)).toHaveLength(1);
			h.handle.stop();
		});
	});
});

// A run the server no longer holds frames for is answered 503 until it ends: the live view
// cannot follow it. The transport tells that apart from a stream that is merely quiet.
describe('a stream the server keeps answering as unavailable', () => {
	it('gives up as unavailable, not idle, when only 503s came before the give-up', async () => {
		const h = start([], { repeat: () => refusal(503, '5') });

		await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS);

		expect(h.stops).toEqual(['unavailable']);
		expect(h.handle.isUnavailable()).toBe(true);
	});

	it('says so after the set number of 503s in a row, and not before', async () => {
		const h = start([], { repeat: () => refusal(503, '5') });
		await vi.advanceTimersByTimeAsync(0);

		for (let n = 1; n < UNAVAILABLE_RESPONSES_TO_REPORT; n += 1) {
			expect(h.handle.isUnavailable()).toBe(false);
			// eslint-disable-next-line no-await-in-loop
			await vi.advanceTimersByTimeAsync(5_000);
		}
		expect(h.fetchImpl).toHaveBeenCalledTimes(UNAVAILABLE_RESPONSES_TO_REPORT);
		expect(h.handle.isUnavailable()).toBe(true);
		expect(UNAVAILABLE_RESPONSES_TO_REPORT).toBe(3);
		h.handle.stop();
	});

	it('gives up as idle when a response other than 503 came after them', async () => {
		const h = start([refusal(503, '1'), refusal(503, '1'), refusal(503, '1')]);

		await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS);

		expect(h.handle.isUnavailable()).toBe(false);
		expect(h.stops).toEqual(['idle']);
	});

	it.each([
		[404, 'not open yet'],
		[429, 'busy'],
	])('counts a %i (%s) as no 503', async status => {
		const h = start([], { repeat: () => refusal(status, '5') });

		await vi.advanceTimersByTimeAsync(IDLE_GIVE_UP_MS);

		expect(h.handle.isUnavailable()).toBe(false);
		expect(h.stops).toEqual(['idle']);
	});
});

describe('what counts toward a stream the server cannot serve', () => {
	// A network failure brings no response: it says nothing about whether the server holds the run.
	it('counts 503s on either side of a network failure as in a row', async () => {
		const h = start(
			[refusal(503, '1'), new TypeError('network error'), refusal(503, '1'), refusal(503, '1')],
			{ repeat: () => refusal(404, '60') },
		);

		for (let n = 0; n < 10 && h.fetchImpl.mock.calls.length < 4; n += 1) {
			// eslint-disable-next-line no-await-in-loop
			await vi.advanceTimersByTimeAsync(1_000);
		}

		expect(h.fetchImpl).toHaveBeenCalledTimes(4);
		expect(h.handle.isUnavailable()).toBe(true);
		h.handle.stop();
	});

	// A reconnect leaves the connection it replaced behind: what that one is answered says
	// nothing about the stream now.
	it('does not count a 503 that answers a connection already replaced', async () => {
		let answerStale: (_r: StreamResponse) => void = () => undefined;
		const answers: Array<() => Promise<StreamResponse>> = [
			async () => refusal(503, '1'),
			async () => refusal(503, '1'),
			() =>
				new Promise<StreamResponse>(resolve => {
					answerStale = resolve;
				}),
		];
		// Each request after those stays unanswered, so nothing else moves the count.
		const fetchImpl = vi.fn(
			(_url: string, _init: StreamRequestInit) =>
				answers.shift()?.() ?? new Promise<StreamResponse>(() => {}),
		);
		const handle = startFrameStream({
			url: URL_42,
			proof: PROOF,
			onEvent: () => undefined,
			getCursor: () => null,
			onStop: () => undefined,
			fetchImpl: fetchImpl as unknown as StreamFetch,
			random: () => 0,
		});
		await vi.advanceTimersByTimeAsync(2_000);
		expect(fetchImpl).toHaveBeenCalledTimes(3);

		handle.reconnect(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchImpl).toHaveBeenCalledTimes(4);
		answerStale(refusal(503, '1'));
		await vi.advanceTimersByTimeAsync(0);

		expect(handle.isUnavailable()).toBe(false);
		handle.stop();
	});
});
