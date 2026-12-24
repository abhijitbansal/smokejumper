/**
 * A slow page or request is reported only when a second load is slow too. A fake page stands for Playwright's: its
 * second page answers each request after the time the test plans, on a fake clock. What a real browser does with the
 * second load is in perf-second-load.browser.test.ts.
 */
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckContext, RawFinding, RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_EXCLUDE_QUERY } from '@smokejumper/spec';
import { perf } from '../src/perf';
import { maySend } from '../src/perf-load';

const APP = 'http://app.test';
const PAGE = `${APP}/report`;

/** One request of the second load: it starts with the load and ends after `ms`, or never. */
interface Planned {
  url: string;
  ms: number | 'never';
  method?: string;
  status?: number;
  type?: string;
  /** how long after the load starts the page asks for it */
  after?: number;
}

interface Run {
  /** the request log of the first load */
  log?: RequestLogEntry[];
  /** `loadEventEnd` of the first load and of the second */
  loadMs?: number;
  secondLoadMs?: number | 'fails';
  second?: Planned[];
  /** what the first load waited for, and for how long */
  during?: Array<{ name: string; ms: number }>;
  apiOrigins?: string[];
}

interface Result {
  findings: RawFinding[];
  /** how many second loads were opened */
  loads: number;
  /** the requests of the second load that its guard aborted */
  aborted: string[];
}

const read = (loadMs: number, during: Array<{ name: string; ms: number }> = []) => ({ loadMs, document: PAGE, status: 200, during });

async function run({ log = [], loadMs = 800, secondLoadMs = 800, second = [], during = [], apiOrigins = [] }: Run): Promise<Result> {
  let loads = 0;
  const aborted: string[] = [];
  const secondPage = () => {
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const emit = (event: string, value: unknown) => listeners.get(event)?.forEach((listener) => listener(value));
    let guard: ((route: unknown) => unknown) | undefined;
    const send = (planned: Planned) => {
      const request = { method: () => planned.method ?? 'GET', url: () => planned.url, resourceType: () => planned.type ?? 'fetch', failure: () => ({ errorText: 'net::ERR_ABORTED' }) };
      emit('request', request);
      let isAborted = false;
      guard?.({ request: () => request, fallback: () => undefined, abort: () => void (isAborted = true) });
      if (isAborted) {
        aborted.push(planned.url);
        emit('requestfailed', request);
        return;
      }
      if (planned.ms === 'never') return;
      setTimeout(() => {
        emit('response', { request: () => request, status: () => planned.status ?? 200, headers: () => ({}) });
        emit('requestfinished', request);
      }, planned.ms);
    };
    return {
      on: (event: string, listener: (event: unknown) => void) => listeners.set(event, [...(listeners.get(event) ?? []), listener]),
      route: async (_glob: string, handler: (route: unknown) => unknown) => void (guard = handler),
      addInitScript: async () => undefined,
      routeWebSocket: async () => undefined,
      goto: async () => {
        if (secondLoadMs === 'fails') throw new Error('Timeout');
        for (const planned of second) {
          if (planned.after === undefined) send(planned);
          else setTimeout(() => send(planned), planned.after);
        }
        await new Promise((resolve) => setTimeout(resolve, secondLoadMs));
      },
      evaluate: async () => read(secondLoadMs === 'fails' ? 0 : secondLoadMs),
      close: async () => undefined,
    };
  };
  const page = {
    evaluate: async (expression: string) => (expression.includes('function readNavigation') ? read(loadMs, during) :{ images: [], viewportHeight: 800, devicePixelRatio: 1 }),
    context: () => ({
      newPage: async () => {
        loads += 1;
        return secondPage();
      },
    }),
  } as unknown as Page;
  const ctx = { url: PAGE, origin: APP, apiOrigins,suppressions: [], devServer: false, phase: () => 'load', requests: () => log } as unknown as CheckContext;
  const check = perf.create(ctx);
  const collected = check.collect(page);
  await vi.runAllTimersAsync();
  await collected;
  return { findings: await check.evaluate(), loads, aborted };
}

const logged = (path: string, over: Partial<RequestLogEntry> = {}): RequestLogEntry => ({
  method: 'GET', url: `${APP}${path}`, status: 200, resourceType: 'fetch', phase: 'load', ms: 7000, ...over,
});
const answers = (path: string, ms: number | 'never', over: Partial<Planned> = {}): Planned => ({ url: `${APP}${path}`, ms, ...over });
const rows = ({ findings }: Result) => findings.map((f) => [f.target, f.gating]);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('perf: a slow request is reported only when a second load is slow too', () => {
  it('drops a request that was quick the second time', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 12_000 })], second: [answers('/api/x', 200)] });
    expect([rows(result), result.loads]).toEqual([[], 1]);
  });

  it('keeps and gates a request that was over the fail limit both times', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 12_000 })], second: [answers('/api/x', 12_000)] });
    expect(rows(result)).toEqual([['slow-request fail GET /api/x', true]]);
    expect(result.findings[0]!.message).toBe('GET /api/x took 12.0 s (over 10 s)');
  });

  it('warns, and says the second time, when a request over the fail limit was only over the warn limit the second time', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 12_000 })], second: [answers('/api/x', 7000)] });
    expect(rows(result)).toEqual([['slow-request warn GET /api/x', false]]);
    expect(result.findings[0]!.message).toBe('GET /api/x took 12.0 s (over 5 s; 7.0 s on a second load, so it does not fail the run)');
  });

  it('keeps a request that is still open over the fail limit on the second load', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 12_000 })], second: [answers('/api/x', 'never')] });
    expect(rows(result)).toEqual([['slow-request fail GET /api/x', true]]);
  });

  it('times a request that the page asks for late from when it asked, not from when the load started', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 12_000 })], second: [answers('/api/x', 'never', { after: 2000 })] });
    expect(rows(result)).toEqual([['slow-request fail GET /api/x', true]]);
  });

  it('waits for a request that the second load makes and that ends after its load event', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 7000 })], second: [answers('/api/x', 6000)] });
    expect(rows(result)).toEqual([['slow-request warn GET /api/x', false]]);
  });

  it.each<[string, Planned[]]>([
    ['the second load does not ask for it', []],
    ['the second answer has another status', [answers('/api/x', 100, { status: 500 })]],
  ])('reports the request as before when %s', async (_name, second) => {
    const result = await run({ log: [logged('/api/x', { ms: 12_000 })], second });
    expect(rows(result)).toEqual([['slow-request fail GET /api/x', true]]);
  });

  it('reports the request as before when the second load fails', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 12_000 })], secondLoadMs: 'fails' });
    expect(rows(result)).toEqual([['slow-request fail GET /api/x', true]]);
  });

  it('matches a request whose query changes on every load by its method and path', async () => {
    const result = await run({ log: [logged('/api/x?t=1', { ms: 7000 })], second: [answers('/api/x?t=2', 100)] });
    expect(rows(result)).toEqual([]);
  });

  it('does not load the page again for a slow POST, which a second load does not send', async () => {
    const result = await run({ log: [logged('/api/x', { method: 'POST' })] });
    expect([rows(result), result.loads]).toEqual([[['slow-request warn POST /api/x', false]], 0]);
  });

  it('does not let the second load send a request to a sign-out address, and reports that one as before', async () => {
    const result = await run({ log: [logged('/api/logout'), logged('/api/x')], second: [answers('/api/logout', 100), answers('/api/x', 100)] });
    expect(result.aborted).toEqual([`${APP}/api/logout`]);
    expect(rows(result)).toEqual([['slow-request warn GET /api/logout', false]]);
  });

  it('loads the page once when nothing was slow', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 300 })] });
    expect([rows(result), result.loads]).toEqual([[], 0]);
  });

  it('judges a slow-api call by the first load, and loads the page no second time for one', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 2500 })] });
    expect([rows(result), result.loads]).toEqual([[['slow-api GET /api/x', false]], 0]);
  });

  it('keeps a slow-api call as the first load saw it when the page is loaded again for something else', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 2500 })], loadMs: 7000, second: [answers('/api/x', 200)] });
    expect([rows(result), result.loads]).toEqual([[['slow-api GET /api/x', false]], 1]);
  });

  // the wait ends 15 s after the second load began: a request asked at 11 s has then been open for 4 s, under its limit
  it.each<[string, Planned[]]>([
    ['one that was asked late', [answers('/api/x', 'never', { after: 11_000 })]],
    ['one of two that was asked late, beside a quick one', [answers('/api/x', 100), answers('/api/x', 'never', { after: 11_000 })]],
  ])('judges a request by the first load when the second load has not waited its limit for %s', async (_name, second) => {
    const result = await run({ log: [logged('/api/x', { ms: 12_000 })], secondLoadMs: 11_500, second });
    expect(rows(result)).toEqual([['slow-request fail GET /api/x', true]]);
  });

  it('sends from the second load no request that acts by its query, and no script at a sign-out address', async () => {
    const script = (path: string) => answers(path, 100, { type: 'script' });
    const result = await run({
      log: [logged('/api/x', { ms: 7000 })],
      second: [answers('/api/x', 100), answers('/api/item?action=delete&id=1', 100), script('/logout?callback=done'), script('/assets/DeleteDialog.js')],
    });
    expect(result.aborted).toEqual([`${APP}/api/item?action=delete&id=1`, `${APP}/logout?callback=done`]);
  });
});

// a load that did not send what held up the first one is no measure of it
describe('perf: a second load that refused a request the first load waited for', () => {
  const script = (path: string) => answers(path, 100, { type: 'script' });
  const waited = (path: string, ms: number) => ({ name: `${APP}${path}`, ms });
  const loadRows = (result: Result) => rows(result).filter(([target]) => String(target).startsWith('slow-load'));

  it.each<[string, Planned, Array<{ name: string; ms: number }>]>([
    ['a script that acts by its query', script('/w.js?action=remove'), [waited('/w.js?action=remove', 11_000)]],
    ['one with another query this time', script('/w.js?action=remove&t=2'), [waited('/w.js?action=remove&t=1', 11_000)]],
    ['a request that writes', answers('/api/save', 100, { method: 'POST' }), [waited('/api/save', 1300)]],
  ])('says nothing when that was %s: the page is judged by the first load', async (_name, refused, during) => {
    const result = await run({ loadMs: 12_000, secondLoadMs: 800, second: [refused], during });
    expect([loadRows(result), result.loads]).toEqual([[['slow-load fail', true]], 1]);
    expect(result.findings.at(-1)!.message).toBe('Page took 12.0 s to load, and a second load could not be compared (over 10 s)');
  });

  it.each<[string, Array<{ name: string; ms: number }>]>([
    ['took a tenth of the load at most', [waited('/w.js?action=remove', 1200)]],
    ['was no part of the load', []],
  ])('is still a measure when what it refused %s', async (_name, during) => {
    const result = await run({ loadMs: 12_000, secondLoadMs: 800, second: [script('/w.js?action=remove')], during });
    expect([loadRows(result), result.loads]).toEqual([[], 1]);
  });

  // a quick script that acts may be what adds the slow one: refused, the slow one is never asked
  it('says nothing when a request that held the first load was not asked, after it refused one', async () => {
    const result = await run({
      log: [logged('/slow.js', { ms: 12_000, resourceType: 'script' })],
      loadMs: 12_400,
      second: [script('/boot.js?action=remove')],
      during: [waited('/boot.js?action=remove', 100), waited('/slow.js', 12_000)],
    });
    // the log entry also has no cache headers, which is another rule's matter
    expect(rows(result).filter(([target]) => String(target).startsWith('slow-')).sort()).toEqual([
      ['slow-load fail', true],
      ['slow-request fail GET /slow.js', true],
    ]);
  });

  it.each<[string, number, unknown[]]>([
    ['a tenth of the load is still a measure', 600, []],
    ['more than a tenth says nothing', 601, [['slow-load fail', true]]],
  ])('judges the refused requests together: %s', async (_name, secondMs, expected) => {
    const result = await run({
      loadMs: 12_000,
      second: [script('/a.js?action=remove'), script('/b.js?action=remove')],
      during: [waited('/a.js?action=remove', 600), waited('/b.js?action=remove', secondMs)],
    });
    expect(loadRows(result)).toEqual(expected);
  });

  it('says nothing when many refused requests, each under a tenth, held the load one after another', async () => {
    const paths = Array.from({ length: 12 }, (_, i) => `/step${i}.js?action=remove`);
    const result = await run({ loadMs: 12_400, second: paths.map(script), during: paths.map((path) => waited(path, 1000)) });
    expect(loadRows(result)).toEqual([['slow-load fail', true]]);
  });

  it.each<[string, Planned[], Array<{ name: string; ms: number }>]>([
    ['what held the first load was asked again, beside a refused request', [script('/w.js?action=remove'), script('/slow.js')], [waited('/slow.js', 11_000)]],
    ['it refused nothing, and did not ask what held the first load', [], [waited('/slow.js', 11_000)]],
    ['what it did not ask took a tenth of the load, beside a refused request', [script('/w.js?action=remove')], [waited('/slow.js', 1200)]],
  ])('is still a measure when %s', async (_name, second, during) => {
    const result = await run({ loadMs: 12_000, secondLoadMs: 800, second, during });
    expect([loadRows(result), result.loads]).toEqual([[], 1]);
  });

  // the refused script adds twelve more, one after another: none is a tenth of the load, and together they are the load
  it('says nothing when many requests it did not ask, each under a tenth, held the load after a refusal', async () => {
    const steps = Array.from({ length: 12 }, (_, i) => waited(`/step${i}.js`, 1000));
    const result = await run({ loadMs: 12_400, second: [script('/boot.js?action=remove')], during: [waited('/boot.js?action=remove', 100), ...steps] });
    expect(loadRows(result)).toEqual([['slow-load fail', true]]);
  });

  it.each<[string, number, unknown[]]>([
    ['a tenth of the load is still a measure', 600, []],
    ['more than a tenth says nothing', 601, [['slow-load fail', true]]],
  ])('judges a refused request and one it did not ask together: %s', async (_name, unasked, expected) => {
    const result = await run({
      loadMs: 12_000,
      second: [script('/a.js?action=remove')],
      during: [waited('/a.js?action=remove', 600), waited('/b.js', unasked)],
    });
    expect(loadRows(result)).toEqual(expected);
  });

  const elsewhere = (name: string, ms: number) => ({ name, ms });

  // an ad's address is another on every load
  it.each<[string, string]>([
    ['for another address', 'https://ads.example/creative-2.js'],
    ['on another host of its domain', 'https://img.ads.example/creative-2.js'],
  ])('is still a measure when what it did not ask is of another site that it asked %s', async (_name, asked) => {
    const result = await run({
      loadMs: 12_000,
      second: [script('/w.js?action=remove'), { url: asked, ms: 100 }],
      during: [elsewhere('https://ads.example/creative-1.js', 1300)],
    });
    expect([loadRows(result), result.loads]).toEqual([[], 1]);
  });

  // what a refused request leads to may be an API or a CDN on a domain of its own, and then nothing of it is asked
  it('says nothing when it asked nothing at all of the site of what it did not ask', async () => {
    const items = 'https://api.vendor.example/items';
    const result = await run({
      log: [logged('/items', { url: items, ms: 12_000 })],
      loadMs: 12_400,
      second: [answers('/api/session', 100, { method: 'POST' }), { url: 'https://ads.example/creative-2.js', ms: 100 }],
      during: [waited('/api/session', 100), elsewhere(items, 12_000)],
      apiOrigins: ['https://api.vendor.example'],
    });
    expect(rows(result).filter(([target]) => String(target).startsWith('slow-')).sort()).toEqual([
      ['slow-load fail', true],
      ['slow-request fail GET api.vendor.example/items', true],
    ]);
  });

  it('says nothing when what it did not ask is of another host of the site', async () => {
    const result = await run({ loadMs: 12_000, second: [script('/w.js?action=remove')], during: [elsewhere('http://cdn.app.test/late.js', 1300)] });
    expect(loadRows(result)).toEqual([['slow-load fail', true]]);
  });

  it('counts a refused request to another site', async () => {
    const result = await run({
      loadMs: 12_000,
      second: [answers('/api/save', 100, { method: 'POST', url: 'https://ads.example/beacon' })],
      during: [elsewhere('https://ads.example/beacon', 1300)],
    });
    expect(loadRows(result)).toEqual([['slow-load fail', true]]);
  });

  // one address, asked with two methods: the log of the first load says how long each took
  const twice = (getMs: number, postMs: number) => ({
    log: [logged('/api/items', { ms: getMs }), logged('/api/items', { method: 'POST', ms: postMs })],
    loadMs: 12_000,
    second: [answers('/api/items', 60), answers('/api/items', 60, { method: 'POST' })],
    during: [waited('/api/items', getMs), waited('/api/items', postMs)],
  });

  it('lets a refused POST say nothing about a slow GET of the same address', async () => {
    const result = await run(twice(11_000, 100));
    expect(rows(result).filter(([target]) => String(target).startsWith('slow-'))).toEqual([]);
  });

  it('says nothing when the refused POST was the slow one of the two', async () => {
    const result = await run(twice(100, 11_000));
    expect(loadRows(result)).toEqual([['slow-load fail', true]]);
  });

  it('judges a slow request by the first load as well', async () => {
    const result = await run({ log: [logged('/api/x', { ms: 7000 })], loadMs: 12_000, second: [answers('/api/x', 100), script('/w.js?action=remove')], during: [waited('/w.js?action=remove', 11_000)] });
    expect(rows(result)).toContainEqual(['slow-request warn GET /api/x', false]);
  });
});

// a server answers a script too (JSONP, a sign-out pixel): a file name is no proof when it is the word itself
describe('maySend: a file at an address with a sign-out or delete word', () => {
  it.each<[string, string]>([
    ['script', '/session/logout.js?callback=x'],
    ['script', '/items/1/delete.js'],
    ['script', '/delete/1.js'],
    ['stylesheet', '/logout.css'],
    ['image', '/logout.gif'],
    ['image', '/logout-pixel.gif'],
    ['image', '/unsubscribe_1x1.gif'],
    ['image', '/logout/pixel.gif'],
  ])('is not asked for again: %s %s', (type, path) => {
    expect(maySend('GET', APP + path, type, DEFAULT_EXCLUDE_QUERY)).toBe(false);
  });

  it.each<[string, string]>([
    ['script', '/assets/DeleteDialog.js'],
    ['script', '/assets/delete-B3xK9a.js'],
    ['stylesheet', '/assets/logout-button.css'],
    ['image', '/images/lamp.png'],
  ])('is asked for again when its name holds more than the word, or none: %s %s', (type, path) => {
    expect(maySend('GET', APP + path, type, DEFAULT_EXCLUDE_QUERY)).toBe(true);
  });
});

describe('perf: a slow page is reported only when a second load is slow too', () => {
  it.each<[string, number, number, unknown[]]>([
    ['over the warn limit, then quick', 7000, 800, []],
    ['over the fail limit, then quick', 12_000, 800, []],
    ['over the warn limit both times', 7000, 6000, [['slow-load warn', false]]],
    ['over the fail limit, then over the warn limit', 12_000, 6000, [['slow-load warn', false]]],
    ['over the fail limit both times', 12_000, 11_000, [['slow-load fail', true]]],
  ])('%s', async (_name, loadMs, secondLoadMs, expected) => {
    const result = await run({ loadMs, secondLoadMs });
    expect([rows(result), result.loads]).toEqual([expected, 1]);
  });

  it('says both times for a page over the warn limit both times', async () => {
    const { findings } = await run({ loadMs: 7000, secondLoadMs: 6000 });
    expect(findings[0]!.message).toBe('Page took 7.0 s, then 6.0 s on a second load (over 5 s)');
    expect(findings[0]!.details).toMatchObject({ actual: 7000, secondMs: 6000, threshold: 5000 });
  });

  it('reports a page over the warn limit as before when the second load fails', async () => {
    const { findings } = await run({ loadMs: 7000, secondLoadMs: 'fails' });
    expect(findings.map((f) => f.message)).toEqual(['Page took 7.0 s to load (over 5 s)']);
  });
});
