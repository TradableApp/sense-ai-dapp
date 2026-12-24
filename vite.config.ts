import { execFileSync } from 'child_process';
import path from 'path';

import { sentryVitePlugin } from '@sentry/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { VitePWA } from 'vite-plugin-pwa';
import svgr from 'vite-plugin-svgr';

import { assertFeeTokenConfig } from './src/config/feeTokenConfig';
import { assertGraphUrlConfig } from './src/config/graphUrlConfig';
import { assertReasoningStreamConfig } from './src/config/reasoningStreamConfig';
import { assertSentryReleaseConfig, sentryReleaseFor } from './src/config/sentryRelease';
import { assertLocalStoreConfig } from './src/lib/localStoreName';

/** The checkout's own commit; none on a machine with no git or in a folder that is not a checkout. */
function checkoutCommit(): string | undefined {
	try {
		return execFileSync('git', ['rev-parse', 'HEAD'], {
			cwd: __dirname,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		});
	} catch {
		return undefined;
	}
}

/**
 * The release this build names: from the commit CI builds, else from the checkout's own. With
 * neither a mainnet build or dev server stops (when `checked`, as for the other build checks);
 * any other build goes through, names none, and says so: the page then sends no session and its
 * errors are grouped under no release.
 */
function buildRelease(mode: string, checked: boolean): string | undefined {
	const release = sentryReleaseFor(process.env.GITHUB_SHA) ?? sentryReleaseFor(checkoutCommit());
	if (checked) assertSentryReleaseConfig(mode, release);
	if (release === undefined) {
		console.warn(
			'No Sentry release for this build: GITHUB_SHA names no commit and git gave none. The page will send no session.',
		);
	}
	return release;
}

// https://vitejs.dev/config/
export default defineConfig(({ mode, isPreview }) => {
	// A build or dev server that cannot name its local store stops here, with the reason.
	// `vite preview` only serves a bundle that already passed this.
	// So does one that does not name the token that pays its fees, and one whose live reasoning
	// stream setting is malformed (unset is allowed: the stream is then off). So does one whose
	// subgraph address is missing (localnet and the unit tests' mode aside) or malformed, or, on
	// mainnet, a Subgraph Studio address. A mainnet one that names no Sentry release stops in
	// `buildRelease`, below.
	if (!isPreview) {
		const env = loadEnv(mode, process.cwd(), 'VITE_');
		assertLocalStoreConfig(mode, env);
		assertFeeTokenConfig(mode, env);
		assertReasoningStreamConfig(mode, env);
		assertGraphUrlConfig(mode, env);
	}

	const isProduction = mode === 'mainnet' || mode === 'testnet' || mode === 'production';
	const sentryActive =
		isProduction &&
		Boolean(process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT);

	const sentryRelease = buildRelease(mode, !isPreview);

	return {
		// Read in `src/config/sentry.ts`. `null` when the commit is not known.
		define: { __SENTRY_RELEASE__: JSON.stringify(sentryRelease ?? null) },
		plugins: [
			react(),
			svgr(),
			VitePWA({
				// The user chooses when to reload; the self-reloading mode is forbidden by the
				// pwa-prompt-mode guard (see src/components/UpdatePrompt.tsx).
				registerType: 'prompt',
				workbox: {
					// We are increasing the limit for files that can be precached by the service worker.
					// This allows our large-but-essential vendor chunks to be available offline.
					maximumFileSizeToCacheInBytes: 4 * 1024 * 1024, // 4 MiB
					runtimeCaching: [
						{
							urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
							handler: 'CacheFirst',
							options: {
								cacheName: 'google-fonts',
								expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
								cacheableResponse: { statuses: [0, 200] },
							},
						},
						{
							urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webm|mp4)$/i,
							handler: 'CacheFirst',
							options: {
								cacheName: 'media-cache',
								expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 30 },
								cacheableResponse: { statuses: [0, 200] },
							},
						},
					],
				},
				// This is the manifest configuration, aligned with your main project's manifest.json.
				manifest: {
					id: 'senseai.tradable.app',
					name: 'SenseAI Agent by Tradable',
					short_name: 'SenseAI',
					description: 'The dApp interface for the SenseAI tokenized AI agent.',
					start_url: '/?source=pwa',
					scope: '/',
					display: 'standalone',
					display_override: ['window-controls-overlay', 'standalone'],
					categories: [
						'finance',
						'productivity',
						'utilities',
						'trading',
						'cryptocurrency',
						'sentiment',
						'market',
						'insights',
					],
					background_color: '#020A3B',
					theme_color: '#020A3B',
					shortcuts: [
						{
							name: 'New Chat',
							short_name: 'Chat',
							description: 'Start a new conversation with the AI agent',
							url: '/chat?source=pwa_shortcut',
							icons: [{ src: '/icons/shortcut-chat-96x96.png', sizes: '96x96' }],
						},
						{
							name: 'Conversation History',
							short_name: 'History',
							description: 'View your past conversations',
							url: '/history?source=pwa_shortcut',
							icons: [{ src: '/icons/shortcut-history-96x96.png', sizes: '96x96' }],
						},
					],
					icons: [
						{ src: '/icons/icon-48x48.png', sizes: '48x48', type: 'image/png', purpose: 'any' },
						{ src: '/icons/icon-72x72.png', sizes: '72x72', type: 'image/png', purpose: 'any' },
						{ src: '/icons/icon-96x96.png', sizes: '96x96', type: 'image/png', purpose: 'any' },
						{ src: '/icons/icon-128x128.png', sizes: '128x128', type: 'image/png', purpose: 'any' },
						{ src: '/icons/icon-144x144.png', sizes: '144x144', type: 'image/png', purpose: 'any' },
						{ src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
						{ src: '/icons/icon-384x384.png', sizes: '384x384', type: 'image/png', purpose: 'any' },
						{ src: '/icons/icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
						{
							src: '/icons/icon-512x512-maskable.png',
							sizes: '512x512',
							type: 'image/png',
							purpose: 'maskable',
						},
					],
				},
			}),
			nodePolyfills({
				globals: {
					Buffer: true,
					global: true,
					process: true,
				},
				protocolImports: true,
			}),
			sentryActive
				? sentryVitePlugin({
						org: process.env.SENTRY_ORG,
						project: process.env.SENTRY_PROJECT,
						authToken: process.env.SENTRY_AUTH_TOKEN,
						// The name the page reports, so the uploaded source maps belong to it.
						...(sentryRelease !== undefined && { release: { name: sentryRelease } }),
						sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] },
						telemetry: false,
				  })
				: undefined,
		],
		resolve: {
			alias: { '@': path.resolve(__dirname, './src') },
		},
		build: {
			sourcemap: sentryActive ? 'hidden' : false,
			chunkSizeWarningLimit: 2500,
			minify: 'terser',
			terserOptions: {
				compress: {
					// Strips console.log/info/debug in production but keeps console.error/warn
					pure_funcs: isProduction
						? ['console.log', 'console.info', 'console.debug', 'console.table']
						: [],
				},
			},
			rollupOptions: {
				onwarn(warning, warn) {
					if (warning.code === 'INVALID_ANNOTATION' && warning.message.includes('__PURE__')) {
						return;
					}
					warn(warning);
				},
			},
		},
	};
});
