/**
 * The header findings are a run's: they stay when some page of it has something to protect. A made-up page stands for
 * Playwright's here, with the facts of a sign-in page and of the answer that signs in; the browser tests have real pages.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { applyRunRules, type CheckContext } from '@smokejumper/core';
import { security } from '../src/security';

const EMPTY_DOM = { html: '', truncated: false, ignoredText: '', metaCsp: false, metaUpgrades: false, metaReferrer: false, subresources: [], formActions: [], protects: false };
const mainFrame = {};

interface Facts {
  protects?: boolean;
  cookie?: string;
  from?: string;
  /** A cookie the browser already holds for the page, as after a sign-in. */
  held?: { name: string; value: string; httpOnly: boolean };
}

async function factsOf({ protects = false, cookie, from = 'http://app.test/api/login', held }: Facts): Promise<string[]> {
  const handlers: Record<string, (event: unknown) => void> = {};
  const page = {
    on: (event: string, handler: (event: unknown) => void) => void (handlers[event] = handler),
    url: () => 'http://app.test/login',
    mainFrame: () => mainFrame,
    evaluate: async () => ({ ...EMPTY_DOM, protects }),
    context: () => ({ cookies: async (url: string) => (held && url === 'http://app.test/login' ? [held] : []) }),
  } as unknown as Page;
  const check = security.create({ origin: 'http://app.test', apiOrigins: ['http://api.test'], devServer: false, suppressions: [] } as unknown as CheckContext);
  await check.setup(page);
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
  it.each<[string, Parameters<typeof factsOf>[0]]>([
    ['a sign-in form', { protects: true }],
    ['the session cookie of an answer of its own origin', { cookie: 'sid=1; Path=/; HttpOnly' }],
    ['a cookie whose value is a token', { cookie: `v=${'0f'.repeat(20)}; Path=/` }],
    ['the session cookie a signed-in page was loaded with', { held: { name: 'sid', value: '1', httpOnly: true } }],
  ])('something to protect, with %s', async (_name, page) => {
    expect(await factsOf(page)).toEqual(['something-to-protect']);
  });

  it.each<[string, Parameters<typeof factsOf>[0]]>([
    ['neither', {}],
    ['a preference cookie', { cookie: 'theme=dark' }],
    ['a CSRF cookie', { cookie: 'XSRF-TOKEN=abc' }],
    ['a session cookie that is deleted', { cookie: 'sid=; Max-Age=0' }],
    ['a load balancer\'s cookie', { cookie: `AWSALB=${'aB3'.repeat(14)}` }],
    ['the session cookie of an API on another origin', { cookie: 'sid=1', from: 'http://api.test/login' }],
    ['a held cookie a script could have set', { held: { name: 'sid', value: '0f'.repeat(20), httpOnly: false } }],
    ['a held preference cookie', { held: { name: 'theme', value: 'dark', httpOnly: true } }],
  ])('nothing to protect, with %s', async (_name, page) => {
    expect(await factsOf(page)).toEqual([]);
  });
});

describe('the run\'s rule for the header findings', () => {
  const headerFinding = { checkId: 'security' as const, details: { ruleId: 'missing-headers' } };
  const looked = { checks: ['security'], rulesOff: [] };

  it('keeps them for a run that holds the sign-in page', async () => {
    const facts = new Set(await factsOf({ protects: true }));
    expect(applyRunRules([security], facts, [headerFinding], looked)).toEqual({ findings: [headerFinding], looked, warnings: [] });
  });

  it('leaves them out of a run with nothing to protect, and says why', () => {
    expect(applyRunRules([security], new Set(), [headerFinding], looked)).toEqual({
      findings: [],
      looked: { checks: ['security'], rulesOff: ['missing-headers'] },
      warnings: ['security: no header was judged: no page of this run had a password field, a form that sends more than a search, or a sign-in cookie'],
    });
  });
});
