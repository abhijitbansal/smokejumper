import { describe, expect, it } from 'vitest';
import { PoolFailure } from '../src/run-pool';
import type { RunSession } from '../src/run-session';
import { newRefusals } from '../src/refusal';
import { silentLogger } from '../src/index';
import { lostPage, settleUnreached, type Unreached } from '../src/run-unreached';

const failed = (message: string) => ({ warnings: [], findings: [{ checkId: 'page', target: 'unreachable', message: `Page did not load: ${message}` }] });

describe('lostPage', () => {
  it.each(['page.goto: net::ERR_CONNECTION_TIMED_OUT at https://a.test/', 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://a.test/', 'page.goto: Timeout 30000ms exceeded.', 'its chain (apiRequestContext.fetch: connect ECONNREFUSED 127.0.0.1:1)'])('takes %s for a lost connection', (message) => {
    expect(lostPage(failed(message))).toBe(message);
  });
  it.each(['page.goto: net::ERR_CERT_DATE_INVALID at https://a.test/', 'page.goto: net::ERR_TOO_MANY_REDIRECTS at https://a.test/', 'page.goto: net::ERR_ABORTED at https://a.test/'])('leaves %s as it is', (message) => {
    expect(lostPage(failed(message))).toBeNull();
  });
});

describe('settleUnreached', () => {
  const session = (unreached: Unreached[], over: Record<string, unknown> = {}) =>
    ({ unreached, stayedLost: new Set(), refusals: newRefusals(), rateLimited: false, findings: [], pages: [{ status: 200 }], plan: { mode: 'run', deadline: Date.now() + 60_000, lostWaitMs: 0 }, deps: { log: silentLogger }, ...over }) as unknown as RunSession;

  /** Passes that note what is done with them, in order. */
  function passes(urls: string[], again: (url: string) => Promise<boolean>) {
    const done: string[] = [];
    const read = { links: [], guarded: false };
    const list = urls.map((url): Unreached => ({
      url,
      error: 'net::ERR_CONNECTION_RESET',
      at: Date.now(),
      again: async () => {
        done.push(`again ${url}`);
        const loaded = await again(url);
        return { loaded, record: (note) => (done.push(`second ${url}${note === undefined ? '' : ': ' + note}`), read) };
      },
      record: () => (done.push(`first ${url}`), read),
    }));
    return { list, done };
  }

  it('records what the first tries said when the browser is gone at the second, and ends as a run that broke off', async () => {
    const { list, done } = passes(['/a', '/b'], () => Promise.reject(new Error('the browser is gone')));
    await expect(settleUnreached(session(list), true)).rejects.toBeInstanceOf(PoolFailure);
    expect(done).toEqual(['again /a', 'first /a', 'first /b']);
  });

  it('says that a page loaded later only when it did', async () => {
    const { list, done } = passes(['/a', '/b'], (url) => Promise.resolve(url === '/a'));
    await settleUnreached(session(list), true);
    expect(done).toEqual(['again /a', 'second /a: did not load at first, and loaded when it was asked for again: net::ERR_CONNECTION_RESET', 'again /b', 'second /b']);
  });

  it.each<[string, boolean, Record<string, unknown>]>([
    ['the run broke off', false, {}],
    ['no page of the run loaded', true, { pages: [{ status: null }] }],
    ['the site asked for fewer requests', true, { rateLimited: true }],
    ['the time is up', true, { plan: { mode: 'run', deadline: Date.now() - 1 } }],
    ['three addresses of the run stayed lost', true, { stayedLost: new Set(['/x', '/y', '/z']) }],
  ])('asks for nothing again when %s, and records each page once', async (_why, again, over) => {
    const { list, done } = passes(['/a', '/b'], () => Promise.resolve(true));
    const s = session(list, over);
    await settleUnreached(s, again);
    await settleUnreached(s, false);
    expect(done).toEqual(['first /a', 'first /b']);
  });
});
