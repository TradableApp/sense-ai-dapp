import { describe, expect, it } from 'vitest';

import { carriesSession, isSentryUrl } from './sentryRequest';

describe('isSentryUrl', () => {
	it('knows Sentry by the host of the parsed address', () => {
		expect(isSentryUrl('https://sentry.io/api/1/envelope/')).toBe(true);
		expect(isSentryUrl('https://o123.ingest.us.sentry.io/api/1/envelope/')).toBe(true);
	});

	it('knows a local DSN, whose host is not Sentry, by `ingest` in its address', () => {
		expect(isSentryUrl('http://localhost:9000/ingest/api/1/envelope/')).toBe(true);
	});

	// The two `ingest` rules hold for any host: a label of the host name, or a whole segment of
	// the path, as a relay in front of Sentry is addressed.
	it('knows `ingest` as a label of the host or a segment of the path, wherever the host is', () => {
		expect(isSentryUrl('https://ingest.example.test/api/1/envelope/')).toBe(true);
		expect(isSentryUrl('https://relay.example.test/ingest/api/1/envelope/')).toBe(true);
	});

	it('does not take a page that only mentions the name in a path or a query for Sentry', () => {
		expect(isSentryUrl('https://example.test/sentry.io/collect')).toBe(false);
		expect(isSentryUrl('https://example.test/?next=https://sentry.io')).toBe(false);
		expect(isSentryUrl('https://sentry.io.example.test/api')).toBe(false);
	});

	it('does not take `ingest` in a query, or inside a longer word, for a local DSN', () => {
		expect(isSentryUrl('https://example.test/collect?source=ingest')).toBe(false);
		expect(isSentryUrl('https://example.test/ingestion/items')).toBe(false);
	});

	it('answers false for text that is not an address', () => {
		expect(isSentryUrl('not an address')).toBe(false);
	});
});

describe('carriesSession', () => {
	const header = JSON.stringify({ sent_at: '2026-01-01T00:00:00.000Z', sdk: { name: 'sdk' } });
	const envelope = (...items: [object, object][]) =>
		[header, ...items.flatMap(([itemHeader, item]) => [itemHeader, item].map(v => JSON.stringify(v)))].join(
			'\n',
		);

	it('knows an envelope whose item is a session', () => {
		expect(carriesSession(envelope([{ type: 'session' }, { sid: 'a', status: 'ok' }]))).toBe(true);
	});

	it('knows a session among other items', () => {
		const body = envelope(
			[{ type: 'transaction' }, { transaction: '/' }],
			[{ type: 'session' }, { sid: 'a', status: 'ok' }],
		);

		expect(carriesSession(body)).toBe(true);
	});

	it('does not take a page load transaction for a session', () => {
		expect(carriesSession(envelope([{ type: 'transaction' }, { transaction: '/' }]))).toBe(false);
	});

	it('does not take the word in an item for a session', () => {
		const body = envelope([{ type: 'event' }, { message: 'session', tags: { type: 'session ' } }]);

		expect(carriesSession(body)).toBe(false);
	});

	it('reads a request with no body, or a body that is not an envelope, as none', () => {
		expect(carriesSession(null)).toBe(false);
		expect(carriesSession('')).toBe(false);
		expect(carriesSession('type=session')).toBe(false);
	});
});
