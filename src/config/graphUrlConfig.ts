// Relative imports: `vite.config.ts` loads this file before the `@/` alias exists.
import hasAllowedScheme from './loopbackHttp';
import describeShape from '../lib/settingShape';

/** The build names no subgraph address, or one it cannot use. */
export class GraphUrlConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'GraphUrlConfigError';
	}
}

/** Modes that may run with no subgraph: browser tests with no local stack, and the unit tests. */
const MODES_WITHOUT_ADDRESS = ['localnet', 'test'];
/** The build users load. */
const MAINNET_MODE = 'mainnet';
/** Subgraph Studio's query endpoints are rate-limited and meant for development. */
const STUDIO_HOST = 'api.studio.thegraph.com';

function parseUrl(value: string): URL | null {
	try {
		return new URL(value);
	} catch {
		return null;
	}
}

/** The host is compared as the browser reads it (lower case), less any trailing dot. */
function isStudioAddress(url: URL): boolean {
	const host = url.hostname.replace(/\.+$/, '');
	return host === STUDIO_HOST || host.endsWith(`.${STUDIO_HOST}`);
}

/**
 * True for an origin and a path and nothing else: no user or password, no query, no fragment,
 * and written as the browser would write it.
 */
function isGraphUrl(value: string, url: URL, mode: string): boolean {
	return (
		hasAllowedScheme(url, mode) && url.pathname !== '/' && value === `${url.origin}${url.pathname}`
	);
}

/**
 * Stops a build or dev server whose subgraph address (`VITE_THE_GRAPH_API_URL`) is missing or
 * malformed, and a mainnet one that names a Subgraph Studio address. Called from
 * `vite.config.ts`: found in the browser, the same fault is a history that never loads.
 *
 * The address can hold an API key in its path, so the message describes a refused value by its
 * shape and never repeats any of it: it is printed to a terminal or a CI log.
 */
export function assertGraphUrlConfig(mode: string, env: Record<string, string | undefined>): void {
	const value = env.VITE_THE_GRAPH_API_URL ?? '';
	if (value === '' && MODES_WITHOUT_ADDRESS.includes(mode)) return;

	const url = parseUrl(value);
	if (mode === MAINNET_MODE && url !== null && isStudioAddress(url)) {
		throw new GraphUrlConfigError(
			`VITE_THE_GRAPH_API_URL must not be a Subgraph Studio address (${STUDIO_HOST}) for a ${mode} build, since Studio's endpoints are rate-limited and for development. Use The Graph Network's gateway, https://gateway.thegraph.com/api/…/subgraphs/id/…; got ${describeShape(
				value,
			)}.`,
		);
	}
	if (url === null || !isGraphUrl(value, url, mode)) {
		throw new GraphUrlConfigError(
			`VITE_THE_GRAPH_API_URL must be an https URL with a path and no user name, password, query or fragment, its host in lower case with no default port (plain http only for a loopback host on localnet), for a ${mode} build; got ${describeShape(
				value,
			)}.`,
		);
	}
}
