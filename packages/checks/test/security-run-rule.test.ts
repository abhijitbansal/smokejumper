/**
 * The header findings are a run's: they go only when every page of it was read and has nothing to protect. A page says so
 * with `nothing-to-protect`, and says nothing otherwise. A made-up page stands for Playwright's here, with the facts of a
 * sign-in page and of the answer that signs in; the browser tests have real pages.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { applyRunRules, type CheckContext } from '@smokejumper/core';
import { security } from '../src/security';

const EMPTY_DOM = { html: '', truncated: false, ignoredText: '', metaCsp: false, metaUpgrades: false, metaReferrer: false, subresources: [], formActions: [], protects: false };
const mainFrame = {};

interface Facts {
  /** What the read of the page says; null when that part of it failed. */
  protects?: boolean | null;
  cookie?: string;
  from?: string;
  /** A cookie the browser already holds for the page, as after a sign-in. */
  held?: { name: string; value: string; httpOnly: boolean };
  /** The pass has a saved sign-in or `http` access. */
  signedIn?: boolean;
  /** What the page's own document answered. */
  status?: number;
  /** The address asked for, and the one the page ended on when it is another. */
  asked?: string;
  landed?: string;
  /** Config `loginPaths`. */
  loginPaths?: string[];
  /** The read of the page, or of the browser's cookies, throws. */
  fails?: 'dom' | 'cookies';
}

async function factsOf({ protects = false, cookie, from = 'http://app.test/api/login', held, signedIn = false, fails, status, asked = 'http://app.test/about', landed = asked, loginPaths }: Facts): Promise<string[]> {
  const handlers: Record<string, (event: unknown) => void> = {};
  const page = {
    on: (event: string, handler: (event: unknown) => void) => void (handlers[event] = handler),
    url: () => landed,
    mainFrame: () => mainFrame,
    evaluate: async () => {
      if (fails === 'dom') throw new Error('Execution context was destroyed');
      return { ...EMPTY_DOM, protects };
    },
    context: () => ({
      cookies: async (url: string) => {
        if (fails === 'cookies') throw new Error('Target closed');
        return held && url === landed ? [held] : [];
      },
    }),
  } as unknown as Page;
  const ctx = { url: asked, origin: 'http://app.test', apiOrigins: ['http://api.test'], devServer: false, suppressions: [], ...(signedIn ? {} : { anonymous: true }), ...(loginPaths ? { loginPaths } : {}) };
  const check = security.create(ctx as unknown as CheckContext);
  await check.setup(page);
  if (status !== undefined) {
    handlers['response']?.({
      url: () => landed,
      status: () => status,
      request: () => ({ isNavigationRequest: () => true, frame: () => mainFrame }),
      headersArray: async () => [],
    });
  }
  if (cookie !== undefined) {
    handlers['response']?.({
      url: () => from,
      status: () => 200,
      request: () => ({ isNavigationRequest: () => false, frame: () => mainFrame }),
      headersArray: async () => [{ name: 'Set-Cookie', value: cookie }],
    });
  }
  await check.collect(page);
  await check.evaluate();
  return check.runFacts?.() ?? [];
}

describe('what a page shows the run', () => {
  it.each<[string, Facts]>([
    ['no field, no form and no cookie', {}],
    ['a preference cookie', { cookie: 'theme=dark' }],
    ['a consent cookie that no script can read', { cookie: 'cookie_consent=all; HttpOnly' }],
    ['a language cookie that no script can read', { cookie: 'NEXT_LOCALE=en; HttpOnly' }],
    ['a theme cookie whose value looks like a token', { cookie: `theme=${'0f'.repeat(20)}` }],
    ['such a cookie whose name only holds the letters of "session" inside a word', { cookie: `theme_possession=${'0f'.repeat(20)}` }],
    ['the HttpOnly cookie of a bot wall', { cookie: 'ak_bmsc=1; HttpOnly' }],
    ['a cookie of no known use that no script can read, which a CDN or a counter sets too', { cookie: 'k=1; Path=/; HttpOnly' }],
    ['such a cookie the browser already holds', { held: { name: 'k', value: '1', httpOnly: true } }],
    ['a session cookie that is deleted', { cookie: 'sid=; Max-Age=0' }],
    ['a load balancer\'s cookie', { cookie: `AWSALB=${'aB3'.repeat(14)}` }],
    ['the session cookie of an API on another origin', { cookie: 'sid=1', from: 'http://api.test/login' }],
    ['a held cookie a script could have set, with no sign-in of the pass', { held: { name: 'sid', value: '0f'.repeat(20), httpOnly: false } }],
    ['a held preference cookie', { held: { name: 'theme', value: 'dark', httpOnly: true } }],
    ['a document that is there', { status: 200 }],
    ['a page that is not found, which is how some apps answer their own routes', { status: 404 }],
    ['a page that is gone', { status: 410 }],
  ])('has nothing to protect, with %s', async (_name, page) => {
    expect(await factsOf(page)).toEqual(['nothing-to-protect']);
  });

  it.each<[string, Facts]>([
    ['a sign-in form', { protects: true }],
    ['the session cookie of an answer of its own origin', { cookie: 'sid=1; Path=/; HttpOnly' }],
    ['a cookie whose value is a token', { cookie: `v=${'0f'.repeat(20)}; Path=/` }],
    ['a CSRF cookie, which a site that takes writes sets', { cookie: 'XSRF-TOKEN=abc' }],
    ['a cookie named for a session', { cookie: '_app_sess=1' }],
    ['a cookie that holds a session and names its language', { cookie: 'lang_session=1' }],
    ['a session id cookie that names a preference', { cookie: 'theme_sessionid=1' }],
    ['the session cookie a signed-in page was loaded with', { held: { name: 'sid', value: '1', httpOnly: true } }],
    ['a sign-in of the pass, whose session no cookie shows', { signedIn: true }],
    ['a sign-in of the pass, whose session a script can read', { signedIn: true, held: { name: 'sid', value: '0f'.repeat(20), httpOnly: false } }],
  ])('is not clear, with %s', async (_name, page) => {
    expect(await factsOf(page)).toEqual([]);
  });

  it.each<[string, Facts]>([
    ['the page could not be read', { fails: 'dom' }],
    ['what it takes from a visitor could not be read', { protects: null }],
    ['the cookies of the browser could not be read', { fails: 'cookies' }],
    ['the document answered 400', { status: 400 }],
    ['the document answered 401', { status: 401 }],
    ['the document answered 500', { status: 500 }],
    ['the document answered 503', { status: 503 }],
  ])('cannot tell when %s', async (_name, page) => {
    expect(await factsOf(page)).toEqual([]);
  });

  // such a page may hold links to identity providers only, and no field
  it.each<[string, Facts]>([
    ['the page asked for', { asked: 'http://app.test/login' }],
    ['the page it was sent to', { asked: 'http://app.test/account', landed: 'http://app.test/sso/start' }],
    ['the page asked for, which moved on', { asked: 'http://app.test/register', landed: 'http://app.test/welcome' }],
    ['a path of the config', { asked: 'http://app.test/members/enter', loginPaths: ['/members/enter'] }],
  ])('is not clear when %s is a sign-in by its address, though it shows no field', async (_name, page) => {
    expect(await factsOf(page)).toEqual([]);
  });

  it('is clear at an address that only speaks of signing in', async () => {
    expect(await factsOf({ asked: 'http://app.test/docs/authentication-guide' })).toEqual(['nothing-to-protect']);
  });
});

describe('the run\'s rule for the header findings', () => {
  const headerFinding = { checkId: 'security' as const, details: { ruleId: 'missing-headers' } };
  const looked = { checks: ['security'], rulesOff: [] };

  it('keeps them for a run that holds the sign-in page', async () => {
    const pages = [{ facts: await factsOf({}) }, { facts: await factsOf({ protects: true }) }];
    expect(applyRunRules([security], pages, [headerFinding], looked)).toEqual({ findings: [headerFinding], looked, warnings: [] });
  });

  it('leaves them out of a run whose every page is clear, and says why', async () => {
    const pages = [{ facts: await factsOf({}) }, { facts: await factsOf({}) }];
    expect(applyRunRules([security], pages, [headerFinding], looked)).toEqual({
      findings: [],
      looked: { checks: ['security'], rulesOff: ['missing-headers'] },
      warnings: ['security: no header was judged: no page of this run, as it loaded, had a password field, a field for personal or payment data, a form that posts more than a search or a newsletter sign-up, or a session or sign-in cookie, outside frames, or the address of a sign-in'],
    });
  });

  it('keeps them for a run of which no page was read', () => {
    expect(applyRunRules([security], [], [headerFinding], looked)).toEqual({ findings: [headerFinding], looked, warnings: [] });
  });
});
