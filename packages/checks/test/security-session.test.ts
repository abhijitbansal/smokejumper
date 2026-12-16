/**
 * What a real browser cannot be made to do on demand: a header read that fails, one that never settles, and two that
 * settle in the reverse of the order the responses arrived in. A fake page stands for Playwright's here.
 */
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildReport, type CheckContext, type RawFinding } from '@smokejumper/core';
import { HEADER_SETTLE_MS, security } from '../src/security';

type Headers = Array<{ name: string; value: string }>;

const mainFrame = {};

interface Fake {
  page: Page;
  respond(headers: Promise<Headers>): void;
  /** A response of another URL, and the request of it that the browser reports. */
  load(from: string, headers: Headers): void;
}

function fakePage(url = 'http://app.test/a'): Fake {
  const handlers: Record<string, (event: unknown) => void> = {};
  const onResponse = (response: unknown) => handlers['response']?.(response);
  const page = {
    on: (event: string, handler: (event: unknown) => void) => {
      handlers[event] = handler;
    },
    url: () => url,
    mainFrame: () => mainFrame,
    evaluate: () => Promise.resolve({ html: '', truncated: false, ignoredText: '', metaCsp: false, metaReferrer: false, subresources: [], formActions: [] }),
  } as unknown as Page;
  return {
    page,
    respond: (headers) =>
      onResponse({
        url: () => url,
        status: () => 200,
        request: () => ({ isNavigationRequest: () => true, frame: () => mainFrame }),
        headersArray: () => headers,
      }),
    load: (from, headers) => {
      handlers['request']?.({ url: () => from, isNavigationRequest: () => false, frame: () => mainFrame });
      onResponse({
        url: () => from,
        status: () => 200,
        request: () => ({ isNavigationRequest: () => false, frame: () => mainFrame }),
        headersArray: () => Promise.resolve(headers),
      });
    },
  };
}

const session = (origin = 'http://app.test', apiOrigins: string[] = []) =>
  security.create({ origin, apiOrigins, devServer: false, suppressions: [] } as unknown as CheckContext);
/** The report rows one session gives: what a fingerprint or a group key could merge is merged here. */
const reportRows = (findings: RawFinding[]) =>
  buildReport(
    {
      pages: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-15T12:00:00.000Z', durationMs: 1, budgetExhausted: false,
      findings: findings.map((f) => ({ ...f, route: '/a', url: 'https://app.test/a', viewport: 1440, evidence: {} })),
    },
    { toolVersion: '1.2.3', runId: 'r1', mode: 'crawl', baseURL: 'https://app.test', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 },
    { baseline: null, specs: [] },
  ).findings.filter((f) => f.source === 'security');
const COMPLETE: Headers = [
  { name: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { name: 'X-Content-Type-Options', value: 'nosniff' },
  { name: 'Referrer-Policy', value: 'no-referrer' },
];

afterEach(() => void vi.useRealTimers());

describe('security session', () => {
  it('turns a header read that fails into a warning without the error text, and keeps what it did read', async () => {
    const { page, respond } = fakePage();
    const check = session();
    await check.setup(page);
    respond(Promise.resolve([{ name: 'X-Powered-By', value: 'x' }, ...COMPLETE]));
    respond(Promise.reject(new Error('Target closed while reading https://app.test/?token=abc')));
    await check.collect(page);
    expect((await check.evaluate()).map((f) => f.target)).toEqual(['server-disclosure x-powered-by']);
    expect(check.warnings?.()).toEqual(['security: response headers of 1 response(s) could not be read']);
  });

  it(`gives up on a header read after ${HEADER_SETTLE_MS} ms, claims nothing about that document and says so`, async () => {
    vi.useFakeTimers();
    const { page, respond } = fakePage();
    const check = session();
    await check.setup(page);
    respond(new Promise<Headers>(() => undefined));
    let done = false;
    const collected = check.collect(page).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(HEADER_SETTLE_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await collected;
    expect(await check.evaluate()).toEqual([]);
    expect(check.warnings?.()).toEqual(['security: response headers of 1 response(s) could not be read']);
  });

  it.each([
    ['https', ['cookie-flags: the cookie "theme" is set without Secure', 'missing-headers: the document response has no Strict-Transport-Security']],
    ['http', []],
  ])('asks for Secure and HSTS by the scheme of the page it ended on: %s', async (scheme, expected) => {
    const { page, respond } = fakePage(`${scheme}://app.test/a`);
    const check = session(`${scheme}://app.test`);
    await check.setup(page);
    respond(Promise.resolve([...COMPLETE, { name: 'set-cookie', value: 'theme=dark' }]));
    await check.collect(page);
    expect((await check.evaluate()).map((f) => f.message)).toEqual(expected);
  });

  // a fingerprint holds no rule, so the target has to: else one finding replaces the other
  it('keeps two rules apart in the report when they name the same thing', async () => {
    const { page, respond, load } = fakePage('https://app.test/a');
    const check = session('https://app.test', ['http://api.test']);
    await check.setup(page);
    respond(Promise.resolve([...COMPLETE, { name: 'Strict-Transport-Security', value: 'max-age=1' }, { name: 'set-cookie', value: 'server=x' }, { name: 'Server', value: 'nginx/1.2' }]));
    load('http://api.test/v1/x', [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Credentials', value: 'true' }]);
    await check.collect(page);
    expect(reportRows(await check.evaluate()).map((f) => [f.details?.ruleId, f.details?.subject]).sort()).toEqual([
      ['cookie-flags', 'server'],
      ['mixed-content', 'api.test'],
      ['open-cors', 'api.test'],
      ['server-disclosure', 'server'],
    ]);
  });

  it('takes the document that arrived last, whatever order the header reads settle in', async () => {
    const { page, respond } = fakePage();
    const check = session();
    await check.setup(page);
    let settleFirst: (headers: Headers) => void = () => undefined;
    respond(new Promise<Headers>((resolve) => (settleFirst = resolve))); // the first document, with no security header
    respond(Promise.resolve(COMPLETE)); // the document the page ended on
    await Promise.resolve();
    settleFirst([]);
    await check.collect(page);
    expect(await check.evaluate()).toEqual([]);
    expect(check.warnings?.()).toEqual([]);
  });
});
