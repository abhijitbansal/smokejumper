// Checks a new sign-in before it is saved (D277): one visit of baseURL in the bundled Chromium, with the state held in
// memory. Nothing thrown by the browser leaves this module (D276): Playwright's error for a bad state quotes its cookie.
import type { Browser, BrowserContext, Page } from 'playwright';
import { classifyLanding, httpContextOptions, sendAccessTo, type StorageState } from '@smokejumper/core';
import { matchesPathGlobs, type HttpOptions } from '@smokejumper/spec';

export type VerifyOutcome =
  | { kind: 'ok' }
  | { kind: 'skipped' }
  | { kind: 'refused'; why: 'login' | 'offsite' }
  | { kind: 'unloadable' }
  | { kind: 'unconfirmed'; why: 'did-not-load' | 'no-browser' };

/** The same bound a page pass puts on network idle. */
const NETWORK_IDLE_MS = 5000;

/** False when baseURL's own path is a login path (any letter case, trailing slash ignored): the check would refuse by design. */
export function shouldVerify(baseURL: string, loginPaths: readonly string[]): boolean {
  const path = new URL(baseURL).pathname.replace(/\/+$/, '') || '/';
  return !matchesPathGlobs(loginPaths, path, { nocase: true });
}

/** One visit of baseURL in a fresh context of `browser` that holds `state`. */
export async function verifySignIn(input: {
  browser: Browser;
  baseURL: string;
  state: StorageState;
  loginPaths: readonly string[];
  http?: HttpOptions;
  timeouts?: { navigationMs?: number; networkIdleMs?: number };
}): Promise<VerifyOutcome> {
  const { browser, baseURL, state, loginPaths, http, timeouts } = input;
  let context: BrowserContext | undefined;
  try {
    let page: Page;
    try {
      context = await browser.newContext({ storageState: state, ...httpContextOptions(http) });
      await sendAccessTo(context, http, new URL(baseURL).origin);
      page = await context.newPage();
    } catch {
      // the state itself could not be loaded: it is not saved (D277)
      return { kind: 'unloadable' };
    }
    try {
      await page.goto(baseURL, { waitUntil: 'load', timeout: timeouts?.navigationMs });
    } catch {
      return { kind: 'unconfirmed', why: 'did-not-load' };
    }
    // no `signedIn`: a canonical redirect (`/` to `/dashboard`) is not a refusal
    const classify = () => classifyLanding(baseURL, page.url(), { loginPaths });
    let landing = classify();
    if (landing === null) {
      // a page that never goes idle is checked as it is
      await page.waitForLoadState('networkidle', { timeout: timeouts?.networkIdleMs ?? NETWORK_IDLE_MS }).catch(() => {});
      // a script (a client-side auth guard) may send the page on after load
      landing = classify();
    }
    if (landing === 'redirected-to-login') return { kind: 'refused', why: 'login' };
    if (landing === 'redirected-offsite') return { kind: 'refused', why: 'offsite' };
    return { kind: 'ok' };
  } finally {
    await context?.close().catch(() => {});
  }
}

/** shouldVerify, then launch, verifySignIn and close. A launch that fails is `unconfirmed: no-browser`. */
export async function verifyBeforeSave(input: {
  launch: () => Promise<Browser>;
  baseURL: string;
  state: StorageState;
  loginPaths: readonly string[];
  http?: HttpOptions;
}): Promise<VerifyOutcome> {
  const { launch, ...visit } = input;
  if (!shouldVerify(visit.baseURL, visit.loginPaths)) return { kind: 'skipped' };
  let browser: Browser;
  try {
    browser = await launch();
  } catch {
    return { kind: 'unconfirmed', why: 'no-browser' };
  }
  try {
    return await verifySignIn({ browser, ...visit });
  } finally {
    await browser.close().catch(() => {});
  }
}

const AFTER = {
  login: 'it still goes to its login page',
  offsite: 'it goes to another origin, likely a sign-in there',
} as const;

export function refusalSentence(source: 'chrome' | 'window', why: 'login' | 'offsite', origin: string): string {
  return source === 'chrome'
    ? `not signed in to ${origin}: with the sign-in copied from Chrome ${AFTER[why]}. Sign in to it in Chrome, then run this again`
    : `not signed in to ${origin}: after the window closed ${AFTER[why]}. Sign in before you close the window, then run this again`;
}

export const unloadableSentence = (origin: string): string =>
  `could not check the sign-in for ${origin}: the browser for the check did not accept the saved state`;

export function warningSentence(why:'did-not-load' | 'no-browser', origin: string): string {
  return why === 'did-not-load'
    ? `saved, but could not confirm the sign-in: ${origin} did not load`
    : `saved, but could not confirm the sign-in at ${origin}: the browser for the check did not start (npx playwright install chromium)`;
}
