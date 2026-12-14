import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { recordRequests, REQUEST_LOG_KEYS, runPagePass, type LinkStatusCache, type PagePassResult, type RequestLogEntry } from '../src/index';

const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };

const KEYS_WRITTEN_OUT = [
  'method', 'url', 'status', 'resourceType', 'failure', 'phase', 'ms', 'transferBytes', 'bodyBytes',
  'contentType', 'contentEncoding', 'cacheControl', 'fromCache', 'timing', 'initiatorType', 'renderBlocking',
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
  ): Promise<{ result: PagePassResult; log: RequestLogEntry[]; text: string; server: TestServer }> {
    const server = await startServer({ routes });
    try {
      const runDir = await makeTempDir('sj-reqlog-');
      const result = await runPagePass({
        browser,
        route: '/page',
        url: `${server.url}/page`,
        width: 1440,
        checks: [],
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

  it('keeps the old fields and adds none for a request that never finishes', async () => {
    const { result, log, server } = await pass(
      {
        '/page': respond.html(html('', `<main><h1>Page</h1></main><script>fetch('/hang');</script>`)),
        '/hang': () => {},
      },
      { networkIdleMs: 300, settleMs: 100 },
    );
    const hung = log.find((e) => e.url.endsWith('/hang'));
    expect(hung && Object.keys(hung)).toEqual(['method', 'url', 'resourceType', 'phase']);
    expect(result.warnings).toEqual([`network did not go idle within 300 ms on ${server.url}/page; continuing`]);
    expect(result.page.incomplete).toBeUndefined();
    // positive control: the document of the same pass did get the new fields
    expect(log.find((e) => e.resourceType === 'document')?.transferBytes).toBeGreaterThan(0);
  });
});
