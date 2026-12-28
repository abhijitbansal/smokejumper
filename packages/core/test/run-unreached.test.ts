import { describe, expect, it } from 'vitest';
import { PoolFailure } from '../src/run-pool';
import type { RunSession } from '../src/run-session';
import { newRefusals } from '../src/refusal';
import { silentLogger } from '../src/index';
import { lostPage, settleLinks, settleUnreached, type Unreached } from '../src/run-unreached';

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
  function passes(urls: string[], again: (url: string) => Promise<number | null>) {
    const done: string[] = [];
    const read = { links: [], guarded: false };
    const list = urls.map((url): Unreached => ({
      url,
      error: 'net::ERR_CONNECTION_RESET',
      at: Date.now(),
      again: async () => {
        done.push(`again ${url}`);
        const status = await again(url);
        return { status, record: (note) => (done.push(`second ${url}${note === undefined ? '' : ': ' + note}`), read) };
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

  it('says that a page answered later only when it did', async () => {
    const { list, done } = passes(['/a', '/b'], (url) => Promise.resolve(url === '/a' ? 200 : null));
    await settleUnreached(session(list), true);
    expect(done).toEqual(['again /a', 'second /a: did not load at first, and answered when it was asked for again: net::ERR_CONNECTION_RESET', 'again /b', 'second /b']);
  });

  it.each<[string, boolean, Record<string, unknown>]>([
    ['the run broke off', false, {}],
    ['no page of the run loaded', true, { pages: [{ status: null }] }],
    ['the site asked for fewer requests', true, { rateLimited: true }],
    ['no time is left for the rest', true, { plan: { mode: 'run', deadline: Date.now() + 5_000, lostWaitMs: 30_000 } }],
    ['the time is up', true, { plan: { mode: 'run', deadline: Date.now() - 1 } }],
    ['three addresses of the run stayed lost', true, { stayedLost: new Set(['/x', '/y', '/z']) }],
  ])('asks for nothing again when %s, and records each page once', async (_why, again, over) => {
    const { list, done } = passes(['/a', '/b'], () => Promise.resolve(200));
    const s = session(list, over);
    await settleUnreached(s, again);
    await settleUnreached(s, false);
    expect(done).toEqual(['first /a', 'first /b']);
  });
});

describe('settleLinks', () => {
  type Answer = { status: number | null; error?: string; skipped?: true };
  const LOST = 'apiRequestContext.fetch: read ECONNRESET';
  const lost = (path: string, specId?: string) => ({ checkId: 'broken-links', severity: 'medium', gating: true, message: `Link to ${path} could not be reached (${LOST})`, target: `link:${path}`, route: '/', ...(specId ? { specId } : {}), details: { url: `http://a.test${path}`, status: null, error: LOST } });

  async function settled(findings: Array<ReturnType<typeof lost>>, answers: Record<string, Answer>, specs: Array<{ id: string; frontmatter: { auth?: string } }> = []) {
    const asked: string[] = [];
    const cache = (name: string) => ({ links: { check: (url: string) => (asked.push(`${name} ${new URL(url).pathname}`), Promise.resolve(answers[`${name} ${new URL(url).pathname}`] ?? answers[new URL(url).pathname]!)) } });
    const s = {
      findings, warnings: [], stayedLost: new Set(), refusals: newRefusals(), rateLimited: false, pages: [{ status: 200 }],
      caches: new Map(['none', 'user', 'admin'].map((name) => [name, Promise.resolve(cache(name))])),
      plan: { mode: 'run', specs, deadline: Date.now() + 60_000, lostWaitMs: 0 }, deps: { log: silentLogger },
    } as unknown as RunSession;
    await settleLinks(s);
    return { asked, warnings: s.warnings, said: s.findings.map((f) => [f.message, f.severity, f.gating, f.details?.['status']]) };
  }

  it.each<[string, Answer, unknown[]]>([
    ['answers', { status: 200 }, []],
    ['asks for a sign-in', { status: 401 }, []],
    ['leads to a logout path', { status: null, skipped: true }, []],
    ['is not there', { status: 404 }, [['Link to /x returns 404', 'medium', true, 404]]],
  ])('judges a link that %s as the check does', async (_what, answer, said) => {
    const r = await settled([lost('/x')], { '/x': answer });
    expect(r.said).toEqual(said);
    expect(r.warnings).toEqual(['1 link was not reached at first, and answered when asked again']);
  });

  it('stops when the site asks for fewer requests, and no longer calls that link broken', async () => {
    const r = await settled([lost('/x'), lost('/y')], { '/x': { status: 429 }, '/y': { status: 200 } });
    expect(r.asked).toEqual(['none /x']);
    expect(r.said.map(([, severity, gating, status]) => [severity, gating, status])).toEqual([['low', false, 429], ['medium', true, null]]);
  });

  it('asks with each sign-in the link was asked with, and lets each answer speak for its own finding', async () => {
    const specs = [{ id: 'u', frontmatter: { auth: 'user' } }, { id: 'a', frontmatter: { auth: 'admin' } }];
    const r = await settled([lost('/x', 'u'), lost('/x', 'a')], { 'user /x': { status: 500 }, 'admin /x': { status: 200 } }, specs);
    expect(r.asked).toEqual(['user /x', 'admin /x']);
    expect(r.said).toEqual([['Link to /x returns 500', 'medium', true, 500]]);
  });

  it('asks for no more than three addresses that stay lost', async () => {
    const paths = ['/1', '/2', '/3', '/4'];
    const r = await settled(paths.map((path) => lost(path)), Object.fromEntries(paths.map((path) => [path, { status: null, error: LOST }])));
    expect(r.asked).toEqual(['none /1', 'none /2', 'none /3']);
    expect(r.said).toHaveLength(4);
    expect(r.warnings).toEqual([]);
  });
});
