/**
 * A `console.error` written inside a frame of another site is left out; what the page's own document writes is not,
 * whatever host the script came from, and no exception is. A made-up page and message stand for Playwright's: the
 * argument of a message answers for the document it was written in. console.browser.test.ts has the pages.
 */
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckContext, RawFinding } from '@smokejumper/core';
import { consoleCheck } from '../src/console';

const APP = 'https://www.shop.test';
const APP_PAGE = `${APP}/basket`;
const WIDGET = 'https://embed.vendor.test/widget';
const VENDOR_SCRIPT = 'https://cdn.vendor.test/tag.js';

/** What the argument of a message says of the document it was written in: its address, no answer, or no argument. */
type Writer = string | 'fails' | 'silent' | 'none';

interface Act {
  log(text: string, at: { script: string; document: Writer }): void;
  throws(message: string, topFrame: string): void;
  frame(url: string): void;
}

const argsOf = (document: Writer) => {
  if (document === 'none') return [];
  const evaluate = () => (document === 'silent' ? new Promise<never>(() => undefined) : document === 'fails' ? Promise.reject(new Error('frame was detached')) : Promise.resolve(document));
  return [{ evaluate }];
};

async function session(act: (page: Act) => void, apiOrigins: string[] = []) {
  const listeners = new Map<string, (event: unknown) => void>();
  const page = { on: (event: string, listener: (event: unknown) => void) => listeners.set(event, listener), mainFrame: () => null } as unknown as Page;
  const check = consoleCheck.create({ origin: APP, apiOrigins, suppressions: [], phase: () => 'load' } as unknown as CheckContext);
  await check.setup(page);
  act({
    log: (text, { script, document }) =>
      listeners.get('console')?.({ type: () => 'error', text: () => text, location: () => ({ url: script, lineNumber: 1, columnNumber: 9 }), args: () => argsOf(document) }),
    throws: (message, topFrame) => listeners.get('pageerror')?.({ message, stack: `Error: ${message}\n    at f (${topFrame}:1:2)` }),
    frame: (url) => {
      listeners.get('response')?.({ url: () => url, status: () => 200, headers: () => ({ 'content-type': 'text/html' }), request: () => ({ resourceType: () => 'document' }) });
      listeners.get('framenavigated')?.({ url: () => url });
    },
  });
  return check;
}

const evaluate = async (act: (page: Act) => void, apiOrigins?: string[]): Promise<RawFinding[]> => (await session(act, apiOrigins)).evaluate();
const rows = (findings: RawFinding[]) => findings.map((f) => [f.message, f.gating]);

afterEach(() => void vi.useRealTimers());

describe('a console.error written inside a frame of another site', () => {
  it.each<[string, string]>([
    ['the frame\'s own document', WIDGET],
    ['a script that the frame loads', VENDOR_SCRIPT],
  ])('is left out when it is written by %s', async (_name, script) => {
    const findings = await evaluate((p) => {
      p.frame(WIDGET);
      p.log('inner failed', { script, document: WIDGET });
    });
    expect(findings).toEqual([]);
  });

  it('leaves the text that the page writes too, counted once', async () => {
    const [finding] = await evaluate((p) => {
      p.log('failed', { script: VENDOR_SCRIPT, document: WIDGET });
      p.log('failed', { script: `${APP}/app.js`, document: APP_PAGE });
    });
    expect(finding).toMatchObject({ gating: true, details: { count: 1 } });
  });
});

describe('a console.error of the page is reported as before', () => {
  it.each<[string, Writer]>([
    ['the page\'s own document, through a script of another site', APP_PAGE],
    ['a document that does not say its address', 'about:srcdoc'],
    ['a document that is gone', 'fails'],
    ['a message with no argument to ask', 'none'],
  ])('gates when it is written by %s', async (_name, document) => {
    expect(rows(await evaluate((p) => p.log('failed', { script: VENDOR_SCRIPT, document })))).toEqual([['console.error: failed', true]]);
  });

  it('gates when the document gives no answer, after 2 seconds', async () => {
    vi.useFakeTimers();
    const check = await session((p) => p.log('failed', { script: VENDOR_SCRIPT, document: 'silent' }));
    const findings = check.evaluate();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(rows(await findings)).toEqual([['console.error: failed', true]]);
  });

  it('gates for a frame whose origin apiOrigins lists', async () => {
    const findings = await evaluate((p) => p.log('failed', { script: VENDOR_SCRIPT, document: WIDGET }), ['https://embed.vendor.test']);
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  it('keeps an error of a frame on another host of the site as advisory (D454)', async () => {
    const frame = 'https://help.shop.test/widget';
    const [finding] = await evaluate((p) => {
      p.frame(frame);
      p.log('denied', { script: frame, document: frame });
    });
    expect(finding).toMatchObject({ gating: false, message: expect.stringContaining('(not gating: written by an embedded frame of') });
  });

  it('keeps the address of the first time a text was written', async () => {
    const [finding] = await evaluate((p) => {
      p.log('failed', { script: VENDOR_SCRIPT, document: APP_PAGE });
      p.log('failed', { script: `${APP}/app.js`, document: APP_PAGE });
    });
    expect(finding!.details).toMatchObject({ count: 2, location: VENDOR_SCRIPT });
  });
});

describe('an exception that a script of another site throws', () => {
  it('is reported as before, in a frame too: medium and advisory', async () => {
    const [finding] = await evaluate((p) => {
      p.frame(WIDGET);
      p.throws('vendor boom', VENDOR_SCRIPT);
    });
    expect(finding).toMatchObject({ severity: 'medium', gating: false, details: { scriptOrigin: 'https://cdn.vendor.test' } });
  });
});
