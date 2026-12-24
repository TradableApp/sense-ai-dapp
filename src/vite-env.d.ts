/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/react" />

interface ImportMetaEnv {
	readonly VITE_AGENT_CONTRACT_ADDRESS: string;
	readonly VITE_API_KEY: string;
	readonly VITE_APP_CHECK_DEBUG_TOKEN: string | undefined;
	readonly VITE_APP_DEBUG: string;
	readonly VITE_APP_ID: string;
	readonly VITE_APP_VERSION: string;
	readonly VITE_AUTH_DOMAIN: string;
	readonly VITE_AUTONOMYS_NETWORK: string;
	readonly VITE_BLOCK_EXPLORER_API_URL: string;
	readonly VITE_BLOCK_EXPLORER_NAME: string;
	readonly VITE_BLOCK_EXPLORER_URL: string;
	readonly VITE_CHAIN_ID: string;
	readonly VITE_CHAIN_NAME: string;
	readonly VITE_CHAIN_NATIVE_CURRENCY_DECIMALS: string;
	readonly VITE_CHAIN_NATIVE_CURRENCY_NAME: string;
	readonly VITE_CHAIN_NATIVE_CURRENCY_SYMBOL: string;
	readonly VITE_CHAIN_RPC_URL: string;
	readonly VITE_CHAIN_SLUG: string;
	readonly VITE_DATABASE_URL: string;
	readonly VITE_ESCROW_CONTRACT_ADDRESS: string;
	/** `SENSE` or `ABLE`: which token pays the fees. Unset stops every build, localnet's included (only unit tests use `SENSE`); any other value stops every build. */
	readonly VITE_FEE_TOKEN: string | undefined;
	readonly VITE_MEASUREMENT_ID: string;
	readonly VITE_MESSAGING_SENDER_ID: string;
	readonly VITE_ORACLE_PUBLIC_KEY: string;
	/** Public build label for filtering internal traffic. Inlined into the bundle — never a secret. */
	readonly VITE_POSTHOG_DEBUG_LABEL: string;
	readonly VITE_PROJECT_ID: string;
	readonly VITE_PUBLIC_POSTHOG_HOST: string;
	readonly VITE_PUBLIC_POSTHOG_KEY: string;
	/** Live reasoning stream base: an https origin with an optional path and no trailing slash
	 *  (plain http only for a loopback host on localnet). Unset = the stream is off and the
	 *  chat works as before. Checked by shape in `vite.config.ts`; read only in
	 *  `src/config/reasoningStream.ts`. */
	readonly VITE_REASONING_STREAM_URL: string | undefined;
	/** `sse` (the default when unset) or `poll`: how the live reasoning stream is read. */
	readonly VITE_REASONING_STREAM_MODE: string | undefined;
	readonly VITE_RECAPTCHA_SITE_KEY: string | undefined;
	readonly VITE_SENTRY_DSN: string | undefined;
	readonly VITE_SENTRY_ENVIRONMENT: string | undefined;
	readonly VITE_STORAGE_BUCKET: string;
	/** Localnet only: IPFS gateway base (e.g. http://127.0.0.1:8080/ipfs/) the dApp
	 *  fetches answer content from instead of the public Autonomys/Irys gateways.
	 *  Unset on testnet/mainnet — see src/lib/syncService.ts. */
	readonly VITE_STORAGE_GATEWAY_URL: string | undefined;
	readonly VITE_PAYLOAD_MIRROR_URL: string | undefined;
	/** The subgraph's query address: an https URL with a path and no user name, password, query
	 *  or fragment, and nothing in the path left to fill in (plain http only for a loopback host,
	 *  on localnet and in the unit tests' mode). Unset or malformed stops
	 *  every build and dev server, but localnet and the unit tests may leave it unset; a mainnet
	 *  one also refuses a Subgraph Studio address. Checked in `vite.config.ts`
	 *  (`src/config/graphUrlConfig.ts`). Inlined into the bundle, any key in its path included. */
	readonly VITE_THE_GRAPH_API_URL: string;
	readonly VITE_THIRDWEB_CLIENT_ID: string;
	readonly VITE_TOKEN_CONTRACT_ADDRESS: string;
}

// eslint-disable-next-line no-unused-vars
interface ImportMeta {
	readonly env: ImportMetaEnv;
}

declare module '*.css' {
	const content: Record<string, string>;
	export default content;
}

declare module '*.svg?react' {
	import type { FunctionComponent, SVGProps } from 'react';

	const content: FunctionComponent<SVGProps<SVGSVGElement> & { title?: string }>;
	export default content;
}

declare module 'stopword' {
	export function removeStopwords(_words: string[], _stopwords?: string[]): string[];
	export const eng: string[];
}

/** The release this build reports to Sentry under (`sense-ai-dapp@<commit>`), set by
 *  `vite.config.ts`; `null` when the build could not read its commit. Vitest runs with no such
 *  replacement, where the bare name throws: read it only behind `typeof`, as `sentry.ts` does. */
// eslint-disable-next-line no-unused-vars, no-underscore-dangle
declare const __SENTRY_RELEASE__: string | null;
