/**
 * Whether an address is one the page sends Sentry reports to.
 *
 * The host is read from the parsed address, so a page that only mentions the name in a path or a
 * query is not taken for Sentry. A local DSN has another host and is known by `ingest` as a
 * label of its host or a segment of its path; a query that mentions the word is not.
 */
export function isSentryUrl(url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	const { hostname, pathname } = parsed;
	if (hostname === 'sentry.io' || hostname.endsWith('.sentry.io')) return true;
	return hostname.split('.').includes('ingest') || pathname.split('/').includes('ingest');
}

/**
 * Whether a request body is a Sentry envelope that carries a session.
 *
 * An envelope is lines of JSON: its own header, then for each item a header naming its type and
 * the item itself. A page load's session is an item of type `session`; a build that names no
 * release sends none, only (when sampled) the page load's transaction.
 */
export function carriesSession(body: string | null): boolean {
	if (body === null) return false;
	return body.split('\n').some(line => {
		try {
			const parsed: unknown = JSON.parse(line);
			return (
				typeof parsed === 'object' &&
				parsed !== null &&
				(parsed as { type?: unknown }).type === 'session'
			);
		} catch {
			return false;
		}
	});
}
