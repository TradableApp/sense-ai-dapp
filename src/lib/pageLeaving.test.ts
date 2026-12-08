import { afterEach, describe, expect, it } from 'vitest';

import { isPageLeaving } from './pageLeaving';

afterEach(() => {
	window.dispatchEvent(new Event('pageshow'));
});

describe('isPageLeaving', () => {
	it('is false while the page is shown', () => {
		expect(isPageLeaving()).toBe(false);
	});

	it('is true once the page is being hidden for good (reload, close, navigation)', () => {
		window.dispatchEvent(new Event('pagehide'));

		expect(isPageLeaving()).toBe(true);
	});

	it('is false again once the page is shown again, as from the back/forward cache', () => {
		window.dispatchEvent(new Event('pagehide'));

		window.dispatchEvent(new Event('pageshow'));

		expect(isPageLeaving()).toBe(false);
	});

	// beforeunload also fires for a navigation that is then cancelled (a download, a mailto:
	// link), after which the page stays and nothing would ever clear the flag.
	it('is not set by beforeunload alone', () => {
		window.dispatchEvent(new Event('beforeunload'));

		expect(isPageLeaving()).toBe(false);
	});
});
