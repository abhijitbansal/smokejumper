// Checks a new sign-in before it is saved (D277): one visit of baseURL in the bundled Chromium, with the state held in
// memory. Nothing thrown by the browser leaves this module (D276): Playwright's error for a bad state quotes its cookie.
import type { Browser, BrowserContext, Page } from 'playwright';
import { classifyLanding, httpContextOptions, sendAccessTo, type StorageState } from '@smokejumper/core';
import { matchesPathGlobs, type HttpOptions } from '@smokejumper/spec';

export type VerifyOutcome =
  /** `state` is what the context of the check held after the visit: a site may rotate its session on a visit */
  | { kind: 'ok'; state: StorageState }
  | { kind: 'skipped' }
  | { kind: 'refused'; why: 'login' | 'offsite' | 'denied' }
  | { kind: 'unloadable' }
  /** the browser of the check was closed or crashed under it: no answer, and so nothing is saved, file or not */
  | { kind: 'lost' }
  | { kind: 'unconfirmed'; why: 'did-not-load' | 'error-status' | 'no-browser' | 'unreadable' };

/** The outcomes that neither pass nor refuse a sign-in. */
export type NotConfirmed = Extract<VerifyOutcome, { kind: 'skipped' | 'unconfirmed' }>;

/** The same bound a page pass puts on network idle. */
const NETWORK_IDLE_MS = 5000;
/** HTTP statuses of the checked page that say the state does not sign in. */
const DENIED: ReadonlySet<number> = new Set([401, 403]);
/** From here on an answer is an error: it does not say whether the state signs in, so it passes nothing. */
const FIRST_ERROR_STATUS = 400;

/**
 * Whether the browser of the check is gone. Playwright fails the visit a moment before it reports the disconnect, so the
 * error is looked at too (its first words only; it is never printed): a net error of the page starts with `net::`.
 */
const CLOSED_ERROR = /^(?:[\w.]+: )?(?:Target page, context or browser has been closed|Browser has been closed|Target closed)/;
const wentAway = (browser: Browser, error: unknown): boolean =>
  !browser.isConnected() || CLOSED_ERROR.test(String((error as { message?: unknown } | null)?.message));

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
  /** whether the returned state carries IndexedDB, for a state that was read with it */
  indexedDB?: boolean;
  timeouts?: { navigationMs?: number; networkIdleMs?: number };
}): Promise<VerifyOutcome> {
  const { browser, baseURL, state, loginPaths, http, indexedDB = false, timeouts } = input;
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
    let status: number | undefined;
    try {
      status = (await page.goto(baseURL, { waitUntil: 'load', timeout: timeouts?.navigationMs }))?.status();
    } catch (e) {
      // a browser that went away fails the visit like a page that does not load, but says nothing of the page
      return wentAway(browser, e) ? { kind: 'lost' } : { kind: 'unconfirmed', why: 'did-not-load' };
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
    if (status !== undefined && DENIED.has(status)) return { kind: 'refused', why: 'denied' };
    if (status !== undefined && status >= FIRST_ERROR_STATUS) return { kind: 'unconfirmed', why: 'error-status' };
    try {
      return { kind: 'ok', state: await context.storageState({ indexedDB }) };
    } catch (e) {
      return wentAway(browser, e) ? { kind: 'lost' } : { kind: 'unconfirmed', why: 'unreadable' };
    }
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
  indexedDB?: boolean;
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
  denied: 'it answers 401 or 403',
} as const;

export function refusalSentence(source: 'chrome' | 'window', why: keyof typeof AFTER, origin: string): string {
  return source === 'chrome'
    ? `not signed in to ${origin}: with the sign-in copied from Chrome ${AFTER[why]}. Sign in to it in Chrome, then run this again`
    : `not signed in to ${origin}: after the window closed ${AFTER[why]}. Sign in before you close the window, then run this again`;
}

export const lostSentence = (origin: string): string =>
  `could not check the sign-in for ${origin}: the browser for the check was closed before it finished`;

export const unloadableSentence = (origin: string): string =>
  `could not check the sign-in for ${origin}: the browser for the check did not accept the saved state`;

/** Printed after a save that no check confirmed: there was no file to lose. The sentence says so in capitals: an agent reads the exit code. */
export function warningSentence(outcome: NotConfirmed, origin: string): string {
  if (outcome.kind === 'skipped') {
    return `saved, but did not check the sign-in: baseURL is itself a login page, so ${origin} was not visited`;
  }
  const why = {
    'did-not-load': `saved, but the sign-in was NOT confirmed: ${origin} did not load`,
    'error-status': `saved, but the sign-in was NOT confirmed: ${origin} answered with an HTTP error`,
    'no-browser': `saved, but the sign-in at ${origin} was NOT confirmed: the browser for the check did not start (npx playwright install chromium)`,
    unreadable: `saved, but the sign-in at ${origin} was NOT confirmed: it could not be read back after the check`,
  };
  return why[outcome.why];
}

const NOT_CONFIRMED = {
  skipped: ['baseURL is itself a login page, so it was not visited', 'give --base-url a page behind the sign-in'],
  'did-not-load': ['it did not load', 'start the app and run this again'],
  'error-status': [
    'it answered with an HTTP error, a status of 400 or more',
    'run this again once the page answers, give --base-url a page that does',
  ],
  'no-browser': ['the browser for the check did not start', 'install it with: npx playwright install chromium'],
  unreadable: ['the sign-in could not be read back', 'run this again'],
} as const;

/** Why a state file that is there was not replaced. */
export function keptSentence(outcome: NotConfirmed, origin: string, file: string): string {
  const [reason, remedy] = NOT_CONFIRMED[outcome.kind === 'skipped' ? 'skipped' : outcome.why];
  return `could not confirm the sign-in for ${origin} (${reason}), so ${file} was left as it was: ${remedy}, or delete the file`;
}
