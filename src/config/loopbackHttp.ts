// Kept free of imports: `vite.config.ts` loads this file, through the checks of the settings that
// hold an address, before the `@/` alias exists.

/** Modes whose services may be plain http on a loopback host: the e2e stack's and the unit tests'. */
const MODES_WITH_LOOPBACK_HTTP = ['localnet', 'test'];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** True for `https:`, and for plain `http:` on a loopback host in the modes that allow it. */
export default function hasAllowedScheme(url: URL, mode: string): boolean {
	if (url.protocol === 'https:') return true;
	return (
		url.protocol === 'http:' &&
		MODES_WITH_LOOPBACK_HTTP.includes(mode) &&
		LOOPBACK_HOSTS.includes(url.hostname)
	);
}
