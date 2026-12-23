// The visit of baseURL with no cookie, before `auth from-chrome` asks Chrome for anything (D306). It is advice for the
// person and the agent, never a gate: nothing thrown by the browser leaves this module, and nothing here changes what is saved.
import type { Browser } from 'playwright';
import {
  classifyLanding,
  createSkippedPaths,
  guardDestructiveRequests,
  hasHttpAccess,
  httpContextOptions,
  NETWORK_IDLE_MS,
  refuseBeforeLoad,
  sendAccessTo,
  skipDestructiveHop,
} from '@smokejumper/core';
import type { HttpOptions } from '@smokejumper/spec';
import { offsiteRefusal } from './verify';

/**
 * What baseURL does for a visitor with no sign-in. `landed` is an origin and nothing more: the landing URL of an
 * identity provider carries state, nonce and client_id.
 */
export type Preflight =
  | { kind: 'asks' }
  | { kind: 'open' }
  | { kind: 'elsewhere'; landed: string }
  | { kind: 'moved'; landed: string }
  | { kind: 'unreachable' };

/** How long the first load of baseURL may take. */
export const PREFLIGHT_NAVIGATION_MS = 15_000;
/** HTTP statuses of the document that say the page asks for a sign-in. */
const DENIED: ReadonlySet<number> = new Set([401, 403]);
/** From here on an answer is an error that says nothing of a sign-in. */
const FIRST_ERROR_STATUS = 400;

/** The kind a landing on another path or origin has, or null for a landing on baseURL's own page. */
function fromLanding(baseURL: string, landedUrl: string, loginPaths: readonly string[]): Preflight | null {
  const problem = classifyLanding(baseURL, landedUrl, { loginPaths });
  if (problem === 'redirected-to-login') return { kind: 'asks' };
  if (problem !== 'redirected-offsite') return null;
  const { why, landed } = offsiteRefusal(baseURL, landedUrl);
  return { kind: why === 'moved' ? 'moved' : 'elsewhere', landed };
}

/**
 * One visit of `baseURL` in a new context with no storage state and no cookie. It carries the config's `http.headers` and
 * `http.credentials` for the origin of `baseURL` only (`sendAccessTo`), so a protected preview answers. It classifies after
 * `load` and again once the network is idle, as the check after the copy does: an app that loads and then sends the
 * browser to its identity provider by script is `elsewhere`, not `open`. A 401 or 403 is `asks`. Never throws; the browser
 * it launched is closed.
 */
export async function preflightSignIn(input: {
  baseURL: string;
  loginPaths: readonly string[];
  http?: HttpOptions;
  /** `crawl.excludeQuery`, as the check after the copy takes it */
  excludeQuery?: readonly string[];
  launch: () => Promise<Browser>;
  timeoutMs?: number;
  /** The probe of the redirect chain (default `refuseBeforeLoad`): a unit test with a fake browser has no app to ask. */
  refuse?: typeof refuseBeforeLoad;
}): Promise<Preflight> {
  const { baseURL, loginPaths, http, launch, timeoutMs = PREFLIGHT_NAVIGATION_MS, refuse = refuseBeforeLoad } = input;
  let browser: Browser | undefined;
  try {
    // With the config's headers or credentials the visit carries access: asked by hand first, as a run asks its pages (F4, D352).
    // A chain that leaves the origin is where the sign-in page is, and it is not loaded; one that touches a logout or delete
    // path, or cannot be followed to its end, says nothing, as an unreachable page does.
    if (hasHttpAccess(http)) {
      const refusal = await refuse(baseURL, { ...(http ? { http } : {}), skip: skipDestructiveHop(baseURL, input.excludeQuery), timeoutMs });
      if (refusal?.kind === 'left-origin') {
        const { why, landed } = offsiteRefusal(baseURL, refusal.landed);
        return { kind: why === 'moved' ? 'moved' : 'elsewhere', landed };
      }
      if (refusal !== undefined) return { kind: 'unreachable' };
    }
    browser = await launch();
    const context = await browser.newContext(httpContextOptions(http));
    try {
      await sendAccessTo(context, http, new URL(baseURL).origin);
      // no cookie here, but the config's headers go with every request to baseURL: the same guard as the check after the copy
      await guardDestructiveRequests(context, new URL(baseURL).origin, createSkippedPaths(), { allowNavigationTo: baseURL });
      const page = await context.newPage();
      const response = await page.goto(baseURL, { waitUntil: 'load', timeout: timeoutMs });
      const status = response?.status();
      const afterLoad = fromLanding(baseURL, page.url(), loginPaths);
      if (afterLoad !== null) return afterLoad;
      if (status !== undefined && DENIED.has(status)) return { kind: 'asks' };
      // an error that is no sign-in prompt says nothing of whether baseURL asks for one
      if (status !== undefined && status >= FIRST_ERROR_STATUS) return { kind: 'unreachable' };
      // a page that never goes idle is looked at as it is
      await page.waitForLoadState('networkidle', { timeout: NETWORK_IDLE_MS }).catch(() => {});
      return fromLanding(baseURL, page.url(), loginPaths) ?? { kind: 'open' };
    } finally {
      await context.close().catch(() => {});
    }
  } catch {
    return { kind: 'unreachable' };
  } finally {
    await browser?.close().catch(() => {});
  }
}

/**
 * The one line said before the Allow prompt for what the visit found. `kept` are the origins the copy keeps: a sign-in page
 * on one of them is no question for the user, who has already said yes to it.
 */
export function preflightLine(found: Preflight, baseURL: string, kept: readonly string[]): string {
  switch (found.kind) {
    case 'asks':
      return 'baseURL asks for a sign-in: the copy can be checked';
    case 'open':
      return 'baseURL opens without a sign-in: the check after the copy cannot prove the sign-in works';
    case 'elsewhere':
      if (kept.includes(found.landed)) return `the sign-in page is on ${found.landed}, which --origin already keeps`;
      return `the sign-in page is on ${found.landed}: ask the user whether to add --origin ${found.landed}`;
    case 'moved':
      // `http://` as a baseURL would send http.headers in clear text (D198): no baseURL is suggested after a downgrade
      return new URL(baseURL).protocol === 'https:' && new URL(found.landed).protocol === 'http:'
        ? `baseURL answers at ${found.landed} over plain http: check the address`
        : `baseURL answers at ${found.landed}: set baseURL to it`;
    case 'unreachable':
      return 'baseURL did not answer; continuing';
  }
}
