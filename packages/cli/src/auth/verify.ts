// Checks a new sign-in before it is saved (D277): one visit of baseURL in the bundled Chromium, with the state held in
// memory. Nothing thrown by the browser leaves this module (D276): Playwright's error for a bad state quotes its cookie.
import type { Browser, BrowserContext, Page } from 'playwright';
import {
  classifyLanding,
  createSkippedPaths,
  destructiveRoute,
  guardDestructiveRequests,
  httpContextOptions,
  isSameSiteMove,
  NETWORK_IDLE_MS,
  refuseBeforeLoad,
  sendAccessTo,
  skipDestructiveHop,
  type StorageState,
} from '@smokejumper/core';
import { matchesPathGlobs, type HttpOptions } from '@smokejumper/spec';

/**
 * `landed` is the origin the visit ended at, for `offsite` and `moved`: never a path or a query. `via` says what saw it: the
 * probe of the redirect chain (the identity provider was never requested) or the page load (the browser went there).
 */
type Refused = { kind: 'refused'; why: 'login' | 'offsite' | 'denied' | 'moved'; landed?: string; via?: Via };
export type Via = 'probe' | 'load';

export type VerifyOutcome =
  /** `state` is what the context of the check held after the visit: a site may rotate its session on a visit */
  | { kind: 'ok'; state: StorageState }
  | { kind: 'skipped' }
  | Refused
  | { kind: 'unloadable' }
  /** the browser of the check was closed or crashed under it: no answer, and so nothing is saved, file or not */
  | { kind: 'lost' }
  | { kind: 'unconfirmed'; why: 'did-not-load' | 'error-status' | 'no-browser' | 'unreadable' | 'unsafe-redirect' | 'acting-redirect' };

/** The outcomes that neither pass nor refuse a sign-in. */
export type NotConfirmed = Extract<VerifyOutcome, { kind: 'skipped' | 'unconfirmed' }>;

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

/**
 * Null when baseURL's redirect chain, asked with `state` and `http`, ends on its own origin with no logout or delete hop;
 * else why the page is not loaded. A probe that cannot be made at all is `unseen`, as one that cannot see the chain's end.
 */
async function probeBeforeLoad(
  baseURL: string,
  state: StorageState,
  http: HttpOptions | undefined,
  timeoutMs: number | undefined,
  refuse: typeof refuseBeforeLoad,
  excludeQuery: readonly string[] | undefined,
): Promise<null | 'unsafe-redirect' | 'acting-redirect' | 'unseen' | { landed: string }> {
  try {
    const refusal = await refuse(baseURL, {
      ...(http ? { http } : {}),
      storageState: state,
      skip: skipDestructiveHop(baseURL, excludeQuery),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
    if (refusal === undefined) return null;
    // a hop that only its query stopped is no logout or delete path (D438)
    if (refusal.kind === 'stopped') return destructiveRoute(new URL(refusal.at)) === undefined ? 'acting-redirect' : 'unsafe-redirect';
    return refusal.kind === 'left-origin' ? { landed: refusal.landed } : 'unseen';
  } catch {
    return 'unseen';
  }
}

interface VisitInput {
  browser: Browser;
  baseURL: string;
  state: StorageState;
  loginPaths: readonly string[];
  http?: HttpOptions;
  /** `crawl.excludeQuery`: a redirect to a hash whose query holds one of these is not loaded, as in a run (D438) */
  excludeQuery?: readonly string[];
  /** whether the returned state carries IndexedDB, for a state that was read with it */
  indexedDB?: boolean;
  timeouts?: { navigationMs?: number; networkIdleMs?: number };
  /** The probe of the redirect chain (default `refuseBeforeLoad`): a unit test with a fake browser has no app to ask. */
  refuse?: typeof refuseBeforeLoad;
}

/** The outcome the redirect chain alone settles, before the page is loaded, or `null` when the chain was seen to its end inside the origin. */
async function outcomeBeforeLoad(input: VisitInput): Promise<VerifyOutcome | null> {
  const { browser, baseURL, state, http, timeouts, refuse = refuseBeforeLoad } = input;
  // The person's session goes only to a page whose redirect chain was seen to its end: asked by hand first, it never leaves the
  // origin and never reaches a logout or delete path (F4, D352). The browser would not hand a redirect hop to the guard.
  const before = await probeBeforeLoad(baseURL, state, http, timeouts?.navigationMs, refuse, input.excludeQuery);
  if (before === 'unsafe-redirect' || before === 'acting-redirect') return { kind: 'unconfirmed', why: before };
  if (before === 'unseen') return wentAway(browser, undefined) ? { kind: 'lost' } : { kind: 'unconfirmed', why: 'did-not-load' };
  if (before !== null) return { kind: 'refused', ...offsiteRefusal(baseURL, before.landed), via: 'probe' };
  return null;
}

/** Loads baseURL in `page` and says what the landing shows: the state is kept only for a page that took the person in. */
async function outcomeOfLanding(input: VisitInput, context: BrowserContext, page: Page): Promise<VerifyOutcome> {
  const { browser, baseURL, loginPaths, indexedDB = false, timeouts } = input;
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
  if (landing === 'redirected-offsite') return { kind: 'refused', ...offsiteRefusal(baseURL, page.url()), via: 'load' };
  if (status !== undefined && DENIED.has(status)) return { kind: 'refused', why: 'denied' };
  if (status !== undefined && status >= FIRST_ERROR_STATUS) return { kind: 'unconfirmed', why: 'error-status' };
  try {
    return { kind: 'ok', state: await context.storageState({ indexedDB }) };
  } catch (e) {
    return wentAway(browser, e) ? { kind: 'lost' } : { kind: 'unconfirmed', why: 'unreadable' };
  }
}

/** One visit of baseURL in a fresh context of `browser` that holds `state`. */
export async function verifySignIn(input: VisitInput): Promise<VerifyOutcome> {
  const { browser, baseURL, state, http } = input;
  let context: BrowserContext | undefined;
  try {
    let page: Page;
    try {
      context = await browser.newContext({ storageState: state, ...httpContextOptions(http) });
      await sendAccessTo(context, http, new URL(baseURL).origin);
      // the page loads with the person's own session: a prefetch or a script of it must not log that session out (D323)
      await guardDestructiveRequests(context, new URL(baseURL).origin, createSkippedPaths(), { allowNavigationTo: baseURL });
      page = await context.newPage();
    } catch {
      // the state itself could not be loaded: it is not saved (D277)
      return { kind: 'unloadable' };
    }
    return (await outcomeBeforeLoad(input)) ?? (await outcomeOfLanding(input, context, page));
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
  excludeQuery?: readonly string[];
  indexedDB?: boolean;
  refuse?: typeof refuseBeforeLoad;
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

/**
 * Where a visit that ended at another origin went: a same-site move (`www.` added or dropped, another scheme) or another
 * host. `landed` is an origin and nothing more: the landing URL of an identity provider carries state, nonce and client_id.
 */
export function offsiteRefusal(baseURL: string, landedUrl: string): { why: 'offsite' | 'moved'; landed: string } {
  return { why: isSameSiteMove(baseURL, landedUrl) ? 'moved' : 'offsite', landed: new URL(landedUrl).origin };
}

/**
 * A landing on another origin that `--origin` already keeps: another `--origin` is no cure (B5, D354). What is: for a landing
 * the browser went to (`load`), a login wall, so a sign-in. For the probe, which stops at the first hop that leaves the origin
 * and never requests the provider (F4, D352), a login wall and a silent single sign-on bounce look the same: both cures are named.
 */
const isThroughKeptOrigin = (why: Refused['why'], landed: string | undefined, kept: readonly string[]): boolean =>
  why === 'offsite' && landed !== undefined && kept.includes(landed);

/** The part of a refusal after its lead-in: what the visit did, and for another host or a move, the one flag or key that cures it. */
function afterLeadIn(why: Refused['why'], origin: string, landed: string | undefined, kept: readonly string[], via: Via): string {
  if (landed === undefined) return AFTER[why === 'moved' ? 'offsite' : why];
  if (isThroughKeptOrigin(why, landed, kept)) {
    const state = `it goes to ${landed}, which --origin already keeps: the session is missing or expired`;
    return via === 'load' ? state : `${state}, or the app signs in through it by a redirect the check never follows`;
  }
  if (why === 'offsite') {
    return `it goes to ${landed}, likely a sign-in there. If the user confirms that host is part of their sign-in, add --origin ${landed}`;
  }
  if (why !== 'moved') return AFTER[why];
  // `http://` as a baseURL would send http.headers in clear text (D198): no baseURL is suggested after a downgrade
  return new URL(origin).protocol === 'https:' && new URL(landed).protocol === 'http:'
    ? `the app answers at ${landed} over plain http: check the address`
    : `the app answers at ${landed}, not at ${origin}: set baseURL to ${landed}`;
}

/** `kept` are the origins the sign-in keeps (`--origin` and the origin of baseURL): a landing on one of them has another cure. */
export function refusalSentence(
  source: 'chrome' | 'window',
  why: Refused['why'],
  origin: string,
  landed?: string,
  kept: readonly string[] = [],
  via: Via = 'probe',
): string {
  const after = afterLeadIn(why, origin, landed, kept, via);
  const isKept = isThroughKeptOrigin(why, landed, kept);
  // a move is cured in the config, not by signing in again
  const isMove = why === 'moved' && landed !== undefined;
  // a probe that saw a kept provider may have seen a silent single sign-on bounce, which a sign-in does not change
  const baseUrlCure = isKept && via === 'probe' ? '. If that changes nothing, give --base-url a page of the app that does not redirect there' : '';
  const signIn =
    source === 'chrome'
      ? `. Sign in to ${isKept ? origin : 'it'} in Chrome, then run this again`
      : '. Sign in before you close the window, then run this again';
  const lead = source === 'chrome' ? 'with the sign-in copied from Chrome' : 'after the window closed';
  return `not signed in to ${origin}: ${lead} ${after}${isMove ? '' : signIn}${baseUrlCure}`;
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
    'unsafe-redirect': `saved, but the sign-in at ${origin} was NOT confirmed: baseURL redirects to a logout or delete path, which a check with a saved sign-in never requests`,
    'acting-redirect': `saved, but the sign-in at ${origin} was NOT confirmed: baseURL redirects to an address that crawl.excludeQuery names, which a check with a saved sign-in never requests`,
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
  'unsafe-redirect': ['baseURL redirects to a logout or delete path, which is never requested', 'give --base-url a page behind the sign-in that does not'],
  'acting-redirect': [
    'baseURL redirects to an address that crawl.excludeQuery names, which is never requested',
    'give --base-url a page behind the sign-in that does not',
  ],
} as const;

/** Why a state file that is there was not replaced. */
export function keptSentence(outcome: NotConfirmed, origin: string, file: string): string {
  const [reason, remedy] = NOT_CONFIRMED[outcome.kind === 'skipped' ? 'skipped' : outcome.why];
  return `could not confirm the sign-in for ${origin} (${reason}), so ${file} was left as it was: ${remedy}, or delete the file`;
}
