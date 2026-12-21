import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { DEFAULT_PERF } from '@smokejumper/spec';
import {
  isStream,
  recordRequests,
  REQUEST_LOG_KEYS,
  runPagePass,
  type CheckPlugin,
  type LinkStatusCache,
  type PagePassResult,
  type PerfContext,
  type RequestLogEntry,
  type RequestRecorder,
} from '../src/index';

const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };

const KEYS_WRITTEN_OUT = [
  'method', 'url', 'status', 'resourceType', 'failure', 'phase', 'ms', 'transferBytes', 'bodyBytes',
  'contentType', 'contentEncoding', 'cacheControl', 'fromCache', 'timing', 'initiatorType', 'renderBlocking', 'pendingMs',
];

const html = (head: string, body = '<main><h1>Page</h1></main>'): string =>
  `<!doctype html><html lang="en"><head><title>t</title>${head}</head><body>${body}</body></html>`;

const script = (code: string): RouteHandler => respond.text(200, code, 'text/javascript; charset=utf-8');

describe('request log fields', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser.close();
  });

  async function pass(
    routes: Record<string, RouteHandler>,
    timeouts = { networkIdleMs: 2000, settleMs: 100 },
    extra: { checks?: CheckPlugin[]; perf?: PerfContext } = {},
  ): Promise<{ result: PagePassResult; log: RequestLogEntry[]; text: string; server: TestServer }> {
    const server = await startServer({ routes });
    try {
      const runDir = await makeTempDir('sj-reqlog-');
      const result = await runPagePass({
        browser,
        route: '/page',
        url: `${server.url}/page`,
        width: 1440,
        checks: extra.checks ?? [],
        ...(extra.perf ? { perf: extra.perf } : {}),
        devServer: false,
        links,
        excludes: [],
        runDir,
        key: 'page@1440',
        onContext: blockNonLoopback,
        timeouts,
      });
      const text = readFileSync(join(runDir, 'requests/page@1440.json'), 'utf8');
      return { result, log: JSON.parse(text) as RequestLogEntry[], text, server };
    } finally {
      await server.close();
    }
  }

  it('writes transferBytes, bodyBytes and the three named headers for a gzip response', async () => {
    const payload = gzipSync(JSON.stringify({ filler: 'x'.repeat(19_980) }).padEnd(20_000, ' '));
    const { log } = await pass({
      '/page': respond.html(html('<script src="/boot.js"></script>')),
      '/boot.js': script("fetch('/data.json');"),
      '/data.json': (_req, res) => {
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'cache-control': 'max-age=60',
          'content-length': String(payload.length),
        });
        res.end(payload);
      },
    });
    const entry = log.find((e) => e.url.endsWith('/data.json'));
    expect(entry).toMatchObject({
      status: 200,
      contentEncoding: 'gzip',
      cacheControl: 'max-age=60',
      contentType: 'application/json',
      bodyBytes: payload.length,
    });
    expect(entry?.transferBytes).toBeGreaterThan(payload.length);
    expect(entry?.timing?.ttfbMs).toBeGreaterThanOrEqual(0);
    expect(entry?.timing?.downloadMs).toBeGreaterThanOrEqual(0);
  });

  it('writes no cookie, set-cookie or authorization value and no key outside REQUEST_LOG_KEYS', async () => {
    const { log, text } = await pass({
      '/page': respond.html(
        html(`<script>document.cookie = 'c=SECRET-COOKIE'; fetch('/api', { headers: { authorization: 'Bearer SECRET-TOKEN' } });</script>`),
      ),
      '/api': respond.json(200, { ok: true }, { 'set-cookie': 'sid=SECRET-SID; Path=/' }),
    });
    expect(text).not.toContain('SECRET');
    for (const entry of log) {
      expect(Object.keys(entry).filter((k) => !KEYS_WRITTEN_OUT.includes(k))).toEqual([]);
    }
    // positive control: the /api request was logged and its allowed header was read
    const api = log.find((e) => e.url.endsWith('/api'));
    expect(api).toMatchObject({ status: 200, contentType: 'application/json' });
    // the list in this file is the one the code exports
    expect([...REQUEST_LOG_KEYS]).toEqual(KEYS_WRITTEN_OUT);
  });

  it('pairs Resource Timing by the raw URL and writes the redacted URL', async () => {
    const { log, text } = await pass({
      '/page': respond.html(html('<script src="/app.js?token=abc123"></script><script async src="/late.js"></script>')),
      '/app.js': script('window.app = 1;'),
      '/late.js': script('window.late = 1;'),
    });
    const app = log.find((e) => e.url.includes('/app.js'));
    expect(app?.url.endsWith('/app.js?token=REDACTED')).toBe(true);
    expect(app).toMatchObject({ initiatorType: 'script', renderBlocking: true, fromCache: false });
    expect(log.find((e) => e.url.endsWith('/late.js'))).toMatchObject({ initiatorType: 'script', renderBlocking: false });
    expect(text).not.toContain('abc123');
  });

  it('attachResourceTiming on a closed page resolves and adds no field', async () => {
    const server = await startServer({
      routes: { '/page': respond.html(html('<script src="/app.js"></script>')), '/app.js': script('window.app = 1;') },
    });
    const context = await browser.newContext();
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      const recorder = recordRequests(page);
      await page.goto(`${server.url}/page`, { waitUntil: 'load' });
      await page.close();
      await expect(recorder.attachResourceTiming(page)).resolves.toBeUndefined();
      await expect(recorder.settle()).resolves.toBeUndefined();
      expect(recorder.entries.filter((e) => e.initiatorType !== undefined)).toEqual([]);
      // positive control: both requests were recorded
      expect(recorder.entries).toHaveLength(2);
    } finally {
      await context.close();
      await server.close();
    }
  });

  it('keeps the old fields and adds only pendingMs for a request that never finishes', async () => {
    const { result, log, server } = await pass(
      {
        '/page': respond.html(html('', `<main><h1>Page</h1></main><script>fetch('/hang');</script>`)),
        '/hang': () => {},
      },
      { networkIdleMs: 300, settleMs: 100 },
    );
    const hung = log.find((e) => e.url.endsWith('/hang'));
    // the old fields, and `pendingMs`: the request has neither finished nor failed, and has no response to read headers from
    expect(hung && Object.keys(hung)).toEqual(['method', 'url', 'resourceType', 'phase', 'pendingMs']);
    expect(hung?.pendingMs).toBeGreaterThanOrEqual(0);
    expect(result.warnings).toEqual([`${server.url}/page was still loading after 0.3 s; it was measured while busy`]);
    expect(result.page.incomplete).toBeUndefined();
    // positive control: the document of the same pass did get the new fields
    expect(log.find((e) => e.resourceType === 'document')?.transferBytes).toBeGreaterThan(0);
  });

  describe('the page pass waits for requests that are still open (only when the idle wait timed out and perf is a check)', () => {
    // a `perf` check that holds nothing: the pass only asks whether one with that id is among its checks
    const perfCheck: CheckPlugin = {
      id: 'perf',
      listener: false,
      needsPage: false,
      create: () => ({ setup: async () => {}, collect: async () => {}, evaluate: async () => [] }),
    };
    const pageWith = (path: string): Record<string, RouteHandler> => ({
      '/page': respond.html(html('', `<main><h1>Page</h1></main><script>fetch('${path}');</script>`)),
      [path]: () => {},
    });
    const routes = pageWith('/hold');
    const idle = { networkIdleMs: 300, settleMs: 100 };
    // the limit is 1000 ms, so a request that is waited for is open for 2000 ms (limit and margin) before the log is read
    const perf = (longRequests: string[]): PerfContext => ({ thresholds: { ...DEFAULT_PERF, slowFailMs: 1000 }, widest: true, longRequests });
    const pendingOf = (log: RequestLogEntry[], path: string): number | undefined => log.find((e) => e.url.endsWith(path))?.pendingMs;

    it('waits for a request that is open, until it has been open for the limit and the margin', async () => {
      const { log } = await pass(routes, idle, { checks: [perfCheck], perf: perf([]) });
      expect(pendingOf(log, '/hold')).toBeGreaterThanOrEqual(2000);
      expect(pendingOf(log, '/hold')).toBeLessThan(8000);
    });

    it('does not wait for a request on a path of perf.longRequests', async () => {
      const { log } = await pass(pageWith('/poll/1'), idle, { checks: [perfCheck], perf: perf(['/poll/**']) });
      expect(pendingOf(log, '/poll/1')).toBeLessThan(2000);
      // positive control: the same page with no list is waited for
      const control = await pass(pageWith('/poll/1'), idle, { checks: [perfCheck], perf: perf([]) });
      expect(pendingOf(control.log, '/poll/1')).toBeGreaterThanOrEqual(2000);
    });

    it('does not wait when the pass has no perf check', async () => {
      const { log } = await pass(routes, idle, { checks: [], perf: perf([]) });
      expect(pendingOf(log, '/hold')).toBeLessThan(2000);
    });

    it('does not wait when the network went idle', async () => {
      const { log } = await pass({ ...routes, '/page': respond.html(html('', '<main><h1>Page</h1></main>')) }, { networkIdleMs: 2000, settleMs: 100 }, { checks: [perfCheck], perf: perf([]) });
      expect(log.map((e) => e.pendingMs)).toEqual(log.map(() => undefined));
      expect(log.some((e) => e.resourceType === 'document')).toBe(true); // positive control: the pass recorded its requests
    });
  });
});

describe('recordRequests: requests that are still running', () => {
  let browser: Browser;
  let server: TestServer;
  let context: BrowserContext;
  let page: Page;
  let recorder: RequestRecorder;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      routes: {
        '/': respond.html(html('')),
        // never answers
        '/hold': () => {},
        // answers after `ms` milliseconds
        '/late': (req, res) => {
          const ms = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('ms'));
          setTimeout(() => {
            res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
            res.end('late');
          }, ms);
        },
        // answers at once; `no-store`, so a page that does not read the body never sees the request end
        '/unread': (_req, res) => {
          res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
          res.end('answered');
        },
        // headers and the start of a body at once, then the body never ends (a stuck upstream behind a proxy that flushes headers)
        '/stall': (_req, res) => {
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.write('{"rows":[');
        },
        // one event at once, then the connection stays open
        '/events': (_req, res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
          res.write('data: 1\n\n');
        },
      },
    });
  });
  afterAll(async () => {
    await server.close();
    await browser.close();
  });
  beforeEach(async () => {
    context = await browser.newContext();
    await blockNonLoopback(context);
    page = await context.newPage();
    recorder = recordRequests(page);
    await page.goto(`${server.url}/`, { waitUntil: 'load' });
  });
  afterEach(async () => {
    await context.close();
  });

  /** Starts `fetch(path)` in the page and returns once the recorder has the request: its event can arrive after `evaluate` returns. */
  async function startFetch(path: string): Promise<void> {
    const seen = page.waitForRequest((r) => r.url().endsWith(path)); // listen first, then trigger; the recorder's listener ran first
    // The body is read, as an app reads it. Probed: in this Chromium a `cache-control: no-store` response whose body
    // is never read does not report `requestfinished` (3 s after its answer it was still open), while one without
    // `no-store` does; `/late` sends `no-store`, so a fetch that is not read would look pending for ever.
    await page.evaluate((p) => { void fetch(p).then((r) => r.text()); }, path);
    await seen;
  }

  it('settlePending waits for a pending request to pass the limit', async () => {
    await startFetch('/hold');
    await recorder.settlePending(2000);
    await recorder.settle();
    const entry = recorder.entries.find((e) => e.url.endsWith('/hold'))!;
    expect(entry.ms).toBeUndefined();
    expect(entry.status).toBeUndefined();
    expect(entry.pendingMs).toBeGreaterThanOrEqual(3000); // limit 2000 + margin 1000
    expect(entry.pendingMs).toBeLessThan(8000); // and it did not wait for ever
  });

  it('settlePending returns as soon as the pending request finishes', async () => {
    await startFetch('/late?ms=2000');
    await recorder.settlePending(60_000);
    await recorder.settle();
    const entry = recorder.entries.find((e) => e.url.includes('/late'))!;
    expect(entry.pendingMs).toBeUndefined();
    expect(entry.ms).toBeGreaterThanOrEqual(1000);
  });

  it('settlePending does not wait out the limit for a request that was answered and whose body nobody reads', async () => {
    const answered = page.waitForResponse((r) => r.url().endsWith('/unread')); // listen first, then trigger
    await page.evaluate(() => { void fetch('/unread'); }); // fire and forget: the body is never read
    await answered;
    const started = Date.now();
    await recorder.settlePending(10_000); // would take 11 s if it treated an answered request as hung
    expect(Date.now() - started).toBeLessThan(5000);
    await recorder.settle();
    const entry = recorder.entries.find((e) => e.url.endsWith('/unread'))!;
    expect(entry).toMatchObject({ status: 200, contentType: 'text/plain' });
    // positive control: the browser did not report this request finished, so the test is about the case it names
    expect(entry.ms).toBeUndefined();
  });

  // Known limit (D313): from outside, a body that stalls after its headers cannot be told from one nobody reads (neither
  // ends), so it is not waited for, has no `ms`, and is not a "did not finish" finding. Only a request with no answer is.
  it('settlePending does not wait out the limit for a body that stalls after its headers, even when the page reads it', async () => {
    const answered = page.waitForResponse((r) => r.url().endsWith('/stall'));
    await page.evaluate(() => { void fetch('/stall').then((r) => r.text()); }); // read, as an app reads it: it never ends
    await answered;
    const started = Date.now();
    await recorder.settlePending(10_000); // would take 11 s if a stalled body counted as pending
    expect(Date.now() - started).toBeLessThan(5000);
    await recorder.settle();
    const entry = recorder.entries.find((e) => e.url.endsWith('/stall'))!;
    expect(entry).toMatchObject({ status: 200, contentType: 'application/json' });
    expect(entry.ms).toBeUndefined();
  });

  it('settlePending resolves at once when nothing is pending', async () => {
    await expect(recorder.settlePending(60_000)).resolves.toBeUndefined();
  });

  it('an open event stream is not counted and not waited for', async () => {
    // a fetch-read stream and an EventSource: both stay open for the life of the page
    const answered = page.waitForResponse((r) => r.url().endsWith('/events')); // listen first, then trigger
    const eventSource = page.waitForRequest((r) => r.url().endsWith('/events?es=1'));
    await page.evaluate(() => { void fetch('/events'); new EventSource('/events?es=1'); });
    await Promise.all([answered, eventSource]);
    const started = Date.now();
    await recorder.settlePending(60_000); // would take 61 s if it waited for a stream
    expect(Date.now() - started).toBeLessThan(5000);
    await recorder.settle();
    const stream = recorder.entries.find((e) => e.url.endsWith('/events'))!;
    expect(stream.contentType).toBe('text/event-stream'); // recorded at the response event: the request never finished
    expect(stream.ms).toBeUndefined();
    const streams = recorder.entries.filter((e) => e.url.includes('/events'));
    expect(streams).toHaveLength(2); // positive control: both requests were logged
    expect(streams.every(isStream)).toBe(true);
  });

  it('a pending request that is not a stream is still waited for beside an open stream (positive control)', async () => {
    const answered = page.waitForResponse((r) => r.url().endsWith('/events'));
    await startFetch('/events');
    await answered;
    await startFetch('/hold');
    await recorder.settlePending(2000);
    await recorder.settle();
    const hold = recorder.entries.find((e) => e.url.endsWith('/hold'))!;
    expect(isStream(hold)).toBe(false);
    expect(hold.pendingMs).toBeGreaterThanOrEqual(3000);
  });

  it('settlePending does not wait for a request the caller names', async () => {
    await startFetch('/hold');
    const started = Date.now();
    await recorder.settlePending(60_000, (e) => new URL(e.url).pathname === '/hold');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('a finished request keeps the headers it had before this change', async () => {
    await page.evaluate(() => fetch('/late?ms=0').then((r) => r.text()));
    await recorder.settle();
    const entry = recorder.entries.find((e) => e.url.includes('/late'))!;
    expect(entry).toMatchObject({ status: 200, contentType: 'text/plain', cacheControl: 'no-store' });
    expect(entry.ms).toBeGreaterThanOrEqual(0);
  });
});
