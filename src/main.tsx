import { StrictMode } from 'react';

import { PostHogProvider } from '@posthog/react';
import * as Sentry from '@sentry/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import posthog from 'posthog-js';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { BrowserRouter } from 'react-router-dom';
import { ThirdwebProvider } from 'thirdweb/react';

import { CrashDisplay } from '@/components/ErrorBoundary';
import PostHogPageViewTracker from '@/components/PostHogPageViewTracker';
import { ThemeProvider } from '@/components/ThemeProvider';
import { Toaster } from '@/components/ui/sonner';
import UpdatePrompt from '@/components/UpdatePrompt';
import { initPosthog } from '@/config/posthog';
import { initSentry } from '@/config/sentry';
import { installStaleChunkReload } from '@/lib/staleChunkReload';
import App from '@/pages/App';

import SessionProvider from './features/auth/SessionProvider';
import store from './store/store';
import './index.css';

// Initialize Sentry before render
initSentry();

// Recover from stale hashed chunks after a deploy (one guarded reload, only when the site
// serves another build) before any lazy route can fail; after Sentry so the breadcrumb lands
// in the right session.
installStaleChunkReload();

// Initialize PostHog before render
initPosthog();

const queryClient = new QueryClient();

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<Sentry.ErrorBoundary fallback={<CrashDisplay />}>
			<BrowserRouter>
				<ThirdwebProvider>
					<Provider store={store}>
						<QueryClientProvider client={queryClient}>
							<PostHogProvider client={posthog}>
								<ThemeProvider defaultTheme="system" storageKey="senseai-ui-theme">
									<SessionProvider>
										{/* Tracker goes inside Router but outside Routes */}
										<PostHogPageViewTracker />
										<App />
										<Toaster position="bottom-right" closeButton />
										{/* Offers service-worker updates; never reloads during a wallet flow */}
										<UpdatePrompt />
									</SessionProvider>
								</ThemeProvider>
							</PostHogProvider>
						</QueryClientProvider>
					</Provider>
				</ThirdwebProvider>
			</BrowserRouter>
		</Sentry.ErrorBoundary>
	</StrictMode>,
);
