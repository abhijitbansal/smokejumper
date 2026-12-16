/**
 * What a real browser cannot be made to do on demand: a header read that fails, one that never settles, and two that
 * settle in the reverse of the order the responses arrived in. A fake page stands for Playwright's here.
 */
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { HEADER_SETTLE_MS, security } from '../src/security';

type Headers = Array<{ name: string; value: string }>;

const mainFrame = {};

function fakePage(url = 'http://app.test/a'): { page: Page; respond(headers: Promise<Headers>): void } {
  let onResponse: (response: unknown) => void = () => undefined;
  const page = {
    on: (event: string, handler: (response: unknown) => void) => {
      if (event === 'response') onResponse = handler;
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
  };
}

const session = (origin = 'http://app.test') => security.create({ origin, devServer: false, suppressions: [] } as unknown as CheckContext);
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
    expect((await check.evaluate()).map((f) => f.target)).toEqual(['x-powered-by']);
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
