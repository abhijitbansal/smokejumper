/**
 * What the script of another site throws or writes to the console is left out. A made-up page stands for Playwright's, with
 * the source text of its `console.error` as the check reads it; console.browser.test.ts has the pages.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext, RawFinding } from '@smokejumper/core';
import { consoleCheck } from '../src/console';

const APP = 'https://www.shop.test';
const VENDOR = 'https://cdn.vendor.test/tag.js';
const NATIVE = 'function error() { [native code] }';

interface Act {
  /** `console.error` called by the script at `url`; 0 and 0 stand for a message no script wrote. */
  log(text: string, url: string, line?: number, column?: number): void;
  throws(message: string, topFrame: string): void;
  frame(url: string): void;
}

async function evaluate(act: (page: Act) => void, { consoleSource = NATIVE as string | null, apiOrigins = [] as string[] } = {}): Promise<RawFinding[]> {
  const listeners = new Map<string, (event: unknown) => void>();
  const page = {
    on: (event: string, listener: (event: unknown) => void) => listeners.set(event, listener),
    mainFrame: () => null,
    evaluate: async () => {
      if (consoleSource === null) throw new Error('no page');
      return consoleSource;
    },
  } as unknown as Page;
  const check = consoleCheck.create({ origin: APP, apiOrigins, suppressions: [], phase: () => 'load' } as unknown as CheckContext);
  await check.setup(page);
  act({
    log: (text, url, line = 1, column = 9) => listeners.get('console')?.({ type: () => 'error', text: () => text, location: () => ({ url, lineNumber: line, columnNumber: column }) }),
    throws: (message, topFrame) => listeners.get('pageerror')?.({ message, stack: `Error: ${message}\n    at f (${topFrame}:1:2)` }),
    frame: (url) => {
      listeners.get('response')?.({ url: () => url, status: () => 200, headers: () => ({ 'content-type': 'text/html' }), request: () => ({ resourceType: () => 'document' }) });
      listeners.get('framenavigated')?.({ url: () => url });
    },
  });
  await check.collect(page);
  return check.evaluate();
}

const rows = (findings: RawFinding[]) => findings.map((f) => [f.message, f.gating]);

describe('what the script of another site throws', () => {
  it('is left out', async () => {
    expect(await evaluate((p) => p.throws('vendor boom', VENDOR))).toEqual([]);
  });

  it('is reported as before when the script is of the same site: advisory, with its origin and address', async () => {
    const [finding] = await evaluate((p) => p.throws('cdn boom', 'https://cdn.shop.test/app.js'));
    expect(finding).toMatchObject({
      severity: 'medium',
      gating: false,
      details: { scriptOrigin: 'https://cdn.shop.test', location: 'https://cdn.shop.test/app.js' },
    });
  });

  it('gates when the script is of a named origin of another site, and names its address', async () => {
    const [finding] = await evaluate((p) => p.throws('cdn boom', 'https://cdn.host.test/app.js'), { apiOrigins: ['https://cdn.host.test'] });
    expect(finding).toMatchObject({ severity: 'high', gating: true, details: { location: 'https://cdn.host.test/app.js' } });
    expect(finding!.details).not.toHaveProperty('scriptOrigin');
  });

  it('leaves the finding to the app\'s own throw of the same text', async () => {
    const [finding] = await evaluate((p) => {
      p.throws('boom', VENDOR);
      p.throws('boom', `${APP}/app.js`);
    });
    expect(finding).toMatchObject({ severity: 'high', gating: true, details: { count: 1 } });
  });
});

describe('a console.error written by the script of another site', () => {
  it('is left out', async () => {
    expect(await evaluate((p) => p.log('vendor failed', VENDOR))).toEqual([]);
  });

  it.each<[string, string]>([
    ['a script of the same site', 'https://cdn.shop.test/app.js'],
    ['a script of the page', `${APP}/app.js`],
    ['code with no address', ''],
  ])('is not what %s writes, which gates as before', async (_name, url) => {
    expect(rows(await evaluate((p) => p.log('failed', url)))).toEqual([['console.error: failed', true]]);
  });

  it('gates for a named origin', async () => {
    expect(rows(await evaluate((p) => p.log('failed', VENDOR), { apiOrigins: ['https://cdn.vendor.test'] }))).toEqual([['console.error: failed', true]]);
  });

  // a script that wraps `console.error`, as error trackers do, is where the browser then places every call: the app's too
  it.each<[string, string | null]>([
    ['a function of a script', 'function (...args) { send(args); original.apply(console, args); }'],
    ['a bound function', 'function () { [native code] }'],
    ['unreadable', null],
  ])('is kept when console.error is %s', async (_name, consoleSource) => {
    expect(rows(await evaluate((p) => p.log('failed', VENDOR), { consoleSource }))).toEqual([['console.error: failed', true]]);
  });

  it('keeps a text that the app writes too', async () => {
    const findings = await evaluate((p) => {
      p.log('failed', VENDOR);
      p.log('failed', `${APP}/app.js`);
    });
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  it('leaves out one text of a finding that folds it with the app\'s', async () => {
    const [finding] = await evaluate((p) => {
      p.log('failed for item 1', VENDOR);
      p.log('failed for item 2', `${APP}/app.js`);
    });
    expect([finding!.message, finding!.gating, finding!.alsoSeen]).toEqual(['console.error: failed for item 2', true, undefined]);
  });

  it('still reports, as advisory, what the document of a frame of another site writes (D454)', async () => {
    const [finding] = await evaluate((p) => {
      p.frame('https://embed.vendor.test/widget');
      p.log('denied', 'https://embed.vendor.test/widget');
    });
    expect(finding).toMatchObject({ gating: false, message: expect.stringContaining('(not gating: written by an embedded frame of') });
  });

  it('leaves out what a script of another site writes inside a frame', async () => {
    expect(
      await evaluate((p) => {
        p.frame('https://embed.vendor.test/widget');
        p.log('inner failed', 'https://embed.vendor.test/inner.js');
      }),
    ).toEqual([]);
  });

  it('keeps a message that no script wrote', async () => {
    expect(rows(await evaluate((p) => p.log('refused', VENDOR, 0, 0)))).toEqual([['console.error: refused', true]]);
  });
});
