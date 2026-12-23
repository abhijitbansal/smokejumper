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

/**
 * What the argument of a message says of the document it was written in: its address (of the top document only for the
 * app's page, unless said), no answer, no argument, or a worker of the named address: the question is then run where there
 * is a `location` and no `window`, as in a worker.
 */
type Writer = string | 'fails' | 'silent' | 'none' | { url: string; top: boolean } | { worker: string };

interface Act {
  log(text: string, at: { script: string; document: Writer }): void;
  throws(message: string, topFrame: string): void;
  frame(url: string): void;
  /** A child frame that fired no event and is on the page when it is read. */
  holds(url: string): void;
  /** A child frame is taken out, holding `url`. */
  detached(url: string): void;
}

const argsOf = (document: Writer) => {
  if (document === 'none') return [];
  if (typeof document === 'object' && 'worker' in document) {
    return [{ evaluate: async (ask: () => unknown) => new Function('location', `return (${String(ask)})();`)({ href: document.worker }) as unknown }];
  }
  const answer =typeof document === 'string' ? { url: document, top: document === APP_PAGE } : document;
  const evaluate = () => (document === 'silent' ? new Promise<never>(() => undefined) : document === 'fails' ? Promise.reject(new Error('frame was detached')) : Promise.resolve(answer));
  return [{ evaluate }];
};

async function session(act: (page: Act) => void, apiOrigins: string[] = []) {
  const listeners = new Map<string, (event: unknown) => void>();
  const held: Array<{ url: () => string }> = [];
  const page = { on: (event: string, listener: (event: unknown) => void) => listeners.set(event, listener), mainFrame: () => null, frames: () => held } as unknown as Page;
  const check = consoleCheck.create({ origin: APP, apiOrigins, suppressions: [], phase: () => 'load' } as unknown as CheckContext);
  await check.setup(page);
  act({
    log: (text, { script, document }) =>
      listeners.get('console')?.({ type: () => 'error', text: () => text, location: () => ({ url: script, lineNumber: 1, columnNumber: 9 }), args: () => argsOf(document) }),
    throws: (message, topFrame) => listeners.get('pageerror')?.({ message, stack: `Error: ${message}\n    at f (${topFrame}:1:2)` }),
    frame: (url) => {
      listeners.get('response')?.({ url: () => url, status: () => 200, headers: () => ({ 'content-type': 'text/html' }), request: () => ({ resourceType: () => 'document' }) });
      listeners.get('framenavigated')?.({ url: () => url });
      held.push({ url: () => url });
    },
    holds: (url) => void held.push({ url: () => url }),
    detached: (url) => listeners.get('framedetached')?.({ url: () => url }),
  });
  await check.collect(page);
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
  // the page holds no frame of another site here, so what cannot be asked can only be its own
  it.each<[string, Writer]>([
    ['the page\'s own document, through a script of another site', APP_PAGE],
    ['a top document with an about: address', { url: 'about:blank', top: true }],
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

describe('a console.error at a script of another site that cannot be tied to the page\'s own document', () => {
  const AT = 'written at an address of https://cdn.vendor.test, another site';
  const BLANK = `console.error: failed (not gating: ${AT}, by an embedded document with no address of its own, as a srcdoc or blank frame)`;
  const UNTOLD = `console.error: failed (not gating: ${AT}, on a page with a frame of another site or a blank one; which document wrote it could not be told)`;
  const lost = { script: VENDOR_SCRIPT, document: 'fails' } as const;
  const own = { script: VENDOR_SCRIPT, document: APP_PAGE } as const;

  it.each(['about:srcdoc', 'about:blank'])('is reported and does not gate when an embedded %s document writes it', async (document) => {
    expect(rows(await evaluate((p) => p.log('failed', { script: VENDOR_SCRIPT, document })))).toEqual([[BLANK, false]]);
  });

  it.each<[string, Writer]>([
    ['whose document is gone', 'fails'],
    ['with no argument to ask', 'none'],
  ])('is reported and does not gate when it is one %s, on a page with a frame of another site', async (_name, document) => {
    const findings = await evaluate((p) => {
      p.frame(WIDGET);
      p.log('failed', { script: VENDOR_SCRIPT, document });
    });
    expect(rows(findings)).toEqual([[UNTOLD, false]]);
  });

  it('does not gate when the document gives no answer, on a page with a frame of another site', async () => {
    vi.useFakeTimers();
    const check = await session((p) => {
      p.frame(WIDGET);
      p.log('failed', { script: VENDOR_SCRIPT, document: 'silent' });
    });
    const findings = check.evaluate();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(rows(await findings)).toEqual([[UNTOLD, false]]);
  });

  it('counts a frame of another site that the page takes in only after the message', async () => {
    const findings = await evaluate((p) => {
      p.log('failed', lost);
      p.frame(WIDGET);
    });
    expect(rows(findings)).toEqual([[UNTOLD, false]]);
  });

  // an ad tag writes into a frame with no address of its own, and takes it out again
  it.each(['about:blank', 'about:srcdoc'])('does not gate when the only frame on the page is an %s one', async (frame) => {
    const findings = await evaluate((p) => {
      p.frame(frame);
      p.log('failed', lost);
    });
    expect(rows(findings)).toEqual([[UNTOLD, false]]);
  });

  it.each(['', 'about:blank'])('does not gate when a frame was taken out before it got an address (%j)', async (url) => {
    const findings = await evaluate((p) => {
      p.detached(url);
      p.log('failed', lost);
    });
    expect(rows(findings)).toEqual([[UNTOLD, false]]);
  });

  it.each(['', 'about:blank'])('does not gate when a blank frame that fired no event is on the page (%j)', async (url) => {
    const findings = await evaluate((p) => {
      p.holds(url);
      p.log('failed', lost);
    });
    expect(rows(findings)).toEqual([[UNTOLD, false]]);
  });

  // a frame of the site that failed to load, or was refused, holds the browser's own error page
  it.each([`${APP}/help`, `blob:${APP}/1f0c`, 'chrome-error://chromewebdata/'])('gates when the only frame that is on the page holds %s', async (url) => {
    const findings = await evaluate((p) => {
      p.holds(url);
      p.log('failed', lost);
    });
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  it('gates when the only frame that was taken out held a page of the site', async () => {
    const findings = await evaluate((p) => {
      p.detached(`${APP}/help`);
      p.log('failed', lost);
    });
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  it.each(['data:text/html,ad', 'blob:https://embed.vendor.test/1f0c', 'blob:null/1f0c'])(
    'does not gate when an embedded document of the address %s writes it',
    async (document) => {
      expect(rows(await evaluate((p) => p.log('failed', { script: VENDOR_SCRIPT, document })))).toEqual([[BLANK, false]]);
    },
  );

  it.each<[string, string, string[]]>([
    ['the page\'s own origin', `blob:${APP}/1f0c`, []],
    ['another host of the site', 'blob:https://help.shop.test/1f0c', []],
    ['an origin of apiOrigins', 'blob:https://api.example/1f0c', ['https://api.example']],
  ])('gates when a blob: frame of %s writes it', async (_name, document, apiOrigins) => {
    const findings = await evaluate((p) => {
      p.frame(WIDGET);
      p.log('failed', { script: VENDOR_SCRIPT, document });
    }, apiOrigins);
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  // a worker has no `window`: it is no embedded document, and it says its own address
  it.each([`${APP}/worker.js`, `blob:${APP}/1f0c`])('gates when a worker of the app at %s writes it, beside a frame of another site', async (worker) => {
    const findings = await evaluate((p) => {
      p.frame(WIDGET);
      p.log('failed', { script: VENDOR_SCRIPT, document: { worker } });
    });
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  // how an embedded page usually starts a worker of a script on another origin
  it.each(['data:text/javascript,importScripts()', 'blob:https://embed.vendor.test/1f0c', 'blob:null/1f0c'])(
    'does not gate when a worker of the address %s writes it',
    async (worker) => {
      const findings = await evaluate((p) => {
        p.frame(WIDGET);
        p.log('failed', { script: VENDOR_SCRIPT, document: { worker } });
      });
      expect(rows(findings)).toEqual([[BLANK, false]]);
    },
  );

  it('is left out when a worker of another site writes it', async () => {
    const findings = await evaluate((p) => {
      p.frame(WIDGET);
      p.log('failed', { script: VENDOR_SCRIPT, document: { worker: 'https://embed.vendor.test/worker.js' } });
    });
    expect(findings).toEqual([]);
  });

  it.each<[string, string, string[]]>([
    ['another host of the site', 'https://help.shop.test/widget', []],
    ['an origin of apiOrigins', WIDGET, ['https://embed.vendor.test']],
  ])('gates when the only frame on the page is of %s', async (_name, frame, apiOrigins) => {
    const findings = await evaluate((p) => {
      p.frame(frame);
      p.log('failed', lost);
    }, apiOrigins);
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  it.each<[string, string, string[]]>([
    ['the page\'s own origin', `${APP}/app.js`, []],
    ['another host of the site', 'https://static.shop.test/app.js', []],
    ['an origin of apiOrigins', VENDOR_SCRIPT, ['https://cdn.vendor.test']],
  ])('gates at an address of %s, whatever cannot be told', async (_name, script, apiOrigins) => {
    const findings = await evaluate((p) => {
      p.frame(WIDGET);
      p.log('failed', { script, document: 'fails' });
    }, apiOrigins);
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  it.each([
    ['before', [own, lost]],
    ['after', [lost, own]],
  ])('gates when the page writes the same text through the same script %s it', async (_name, messages) => {
    const findings = await evaluate((p) => {
      p.frame(WIDGET);
      for (const message of messages) p.log('failed', message);
    });
    expect(rows(findings)).toEqual([['console.error: failed', true]]);
  });

  // a blank frame's proof is never the app's own, so neither the limit of proofs nor that of frames changes it
  it('does not gate when blank frames write one text at more addresses than are told apart', async () => {
    const findings = await evaluate((p) => {
      for (let i = 0; i <= 10; i++) p.log('failed', { script: `https://cdn${i}.example/tag.js`, document: 'about:srcdoc' });
    });
    expect(findings.map((f) => f.gating)).toEqual([false]);
  });

  it('does not gate in a blank frame when frames held more addresses than are kept', async () => {
    const findings = await evaluate((p) => {
      for (let i = 0; i <= 200; i++) p.frame(`${WIDGET}/${i}`);
      p.log('failed', { script: VENDOR_SCRIPT, document: 'about:srcdoc' });
    });
    expect(rows(findings)).toEqual([[BLANK, false]]);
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
