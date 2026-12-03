/**
 * The browser locale every e2e context runs in. The app formats amounts with the browser's
 * locale (`new Intl.NumberFormat()` with none given), and the specs read those amounts back as
 * numbers: pinned, "0.5" is read as 0.5 on any host, where a host whose locale writes a decimal
 * comma would show "0,5".
 *
 * Set once in `playwright.config.ts`'s top-level `use`, which every project (localnet and
 * testnet) inherits and which Playwright Test also applies to contexts opened from the `browser`
 * fixture (the fixtures' relative `goto('/')` relies on the same for `baseURL`).
 * `createWalletContext` passes it explicitly as well, since the multi-device specs read amounts
 * from the contexts it opens.
 */
export const E2E_LOCALE = 'en-US';
