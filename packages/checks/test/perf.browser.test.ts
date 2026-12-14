import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { viewportFor, type PerfContext, type RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF } from '@smokejumper/spec';
import { blockNonLoopback } from '../../../test/helpers/browser';
import { respond, type RouteHandler } from '../../../test/helpers/static-server';
import { perf } from '../src/index';
import { createEnv, type Env } from './helpers';

/** A small seeded generator (mulberry32): the payloads are the same on every run and nothing large is committed. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `bytes` characters drawn from printable ASCII, minus `except`: about 6.5 bits each, so gzip leaves about 80 percent. */
function noise(bytes: number, seed: number, except = ''): string {
  const next = seeded(seed);
  const alphabet = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).filter((c) => !except.includes(c));
  let out = '';
  while (out.length < bytes) out += alphabet[Math.floor(next() * alphabet.length)];
  return out;
}

const jsonOfBytes = (bytes: number): string => `{"d":"${'x'.repeat(bytes - 8)}"}`;
/** Valid JavaScript: one comment per line, so no byte of the noise can end a comment early. */
const jsOfBytes = (bytes: number, seed: number): string => {
  const lines = Array.from({ length: Math.ceil(bytes / 100) }, (_, i) => `//${noise(97, seed + i)}`);
  return lines.join('\n').slice(0, bytes);
};
const cssOfBytes = (bytes: number, seed: number): string => `/*${noise(bytes - 4, seed, '*/')}*/`;

const RAW_JSON = jsonOfBytes(20_000);
const BIG_JS = gzipSync(jsOfBytes(400_000, 1));
const BIG_CSS = gzipSync(cssOfBytes(30_000, 2));
const BLOB = Buffer.from(noise(60_000, 3), 'latin1');
const CACHED = 'max-age=600';

/** A 1x1 24-bit BMP. */
const BMP = Buffer.from('424d3a000000000000003600000028000000010000000100000001001800000000000400000000000000000000000000000000000000ffffff00', 'hex');

const send =
  (headers: Record<string, string>, body: string | Buffer, status = 200): RouteHandler =>
  (_req: IncomingMessage, res: ServerResponse) => {
    // an explicit length keeps the response out of chunked encoding, whose framing bytes Chromium counts in the body size
    res.writeHead(status, { ...headers, 'content-length': String(Buffer.byteLength(body)) });
    res.end(body);
  };
const js = { 'content-type': 'text/javascript; charset=utf-8' };
const jsonType = { 'content-type': 'application/json' };

const routes: Record<string, RouteHandler> = {
  '/perf/raw.json': send(jsonType, RAW_JSON),
  '/perf/gz.json': send({ ...jsonType, 'content-encoding': 'gzip' }, gzipSync(RAW_JSON)),
  '/perf/small.json': send(jsonType, jsonOfBytes(5000)),
  '/perf/nocache.js': send(js, '/* no cache-control */'),
  '/perf/nostore.bmp': send({ 'content-type': 'image/bmp', 'cache-control': 'no-store' }, BMP),
  '/perf/cached.js': send({ ...js, 'cache-control': CACHED }, '/* cached */'),
  '/perf/api.json': send(jsonType, '{"ok":true}'),
  '/perf/big.js': send({ ...js, 'content-encoding': 'gzip', 'cache-control': CACHED }, BIG_JS),
  '/perf/blob-1.bin': send({ 'content-type': 'application/octet-stream' }, BLOB),
  '/perf/blob-2.bin': send({ 'content-type': 'application/octet-stream' }, BLOB),
  '/perf/blob-3.bin': send({ 'content-type': 'application/octet-stream' }, BLOB),
  '/perf/slow': respond.delay(1500, respond.json(200, { ok: true })),
  '/perf/block.js': send({ ...js, 'cache-control': CACHED }, '/* blocks the parser */'),
  '/perf/big.css': send({ 'content-type': 'text/css; charset=utf-8', 'content-encoding': 'gzip', 'cache-control': CACHED }, BIG_CSS),
  '/perf/defer.js': send({ ...js, 'cache-control': CACHED }, '/* defer */'),
  '/perf/async.js': send({ ...js, 'cache-control': CACHED }, '/* async */'),
  '/perf/module.js': send({ ...js, 'cache-control': CACHED }, 'export {};'),
  '/perf/small.css': send({ 'content-type': 'text/css; charset=utf-8', 'cache-control': CACHED }, cssOfBytes(1000, 4)),
};

type Result = Awaited<ReturnType<Env['run']>>;
const rules = (r: Result): unknown[] => r.findings.map((f) => f.details?.ruleId);
const ofRule = (r: Result, id: string) => r.findings.filter((f) => f.details?.ruleId === id);
const withThresholds = (over: Partial<typeof DEFAULT_PERF>): PerfContext => ({ thresholds: { ...DEFAULT_PERF, ...over }, widest: false });
const SLOW = { networkIdleMs: 5000, settleMs: 100 };

async function requestLog(r: Result): Promise<RequestLogEntry[]> {
  return JSON.parse(await readFile(join(r.runDir, r.page.requestLog as string), 'utf8')) as RequestLogEntry[];
}

describe('perf check', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({ routes });
  });
  afterAll(() => env.close());

  const run = (page: string, extra: Partial<Parameters<Env['run']>[0]> = {}) => env.run({ path: `/perf/${page}.html`, checks: [perf], ...extra });

  it('the payloads are as incompressible as the pages need (precondition of the large-js and render-blocking rows)', () => {
    expect(BIG_JS.length).toBeGreaterThan(310_000);
    expect(BIG_CSS.length).toBeGreaterThan(22_000);
    expect(RAW_JSON.length).toBe(20_000);
  });

  it('flags 20,000 bytes of JSON sent with no content-encoding', async () => {
    const r = await run('trigger-uncompressed-text');
    expect(r.warnings).toEqual([]);
    expect(rules(r)).toEqual(['uncompressed-text']);
    const [finding] = r.findings;
    expect(finding).toMatchObject({ checkId: 'perf', severity: 'low', gating: false, target: 'uncompressed-text /perf/raw.json' });
    expect(finding?.details).toEqual({
      ruleId: 'uncompressed-text',
      actual: 20000,
      threshold: 10240,
      unit: 'bytes',
      url: `${env.server.url}/perf/raw.json`,
      devServer: false,
    });
  });

  it('raises nothing for a gzipped response and a 5,000-byte raw one, and the log shows both were read', async () => {
    const r = await run('clean-compressed-text');
    const log = await requestLog(r);
    const gz = log.find((e) => e.url.endsWith('/perf/gz.json'));
    const small = log.find((e) => e.url.endsWith('/perf/small.json'));
    expect(gz).toMatchObject({ contentEncoding: 'gzip', status: 200 });
    expect(gz?.bodyBytes).toBeLessThan(1000);
    expect(small).toMatchObject({ bodyBytes: 5000, status: 200 });
    expect(r.findings).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.page.incomplete).toBeUndefined();
  });

  it('flags a script with no Cache-Control and an image with no-store, at severity info', async () => {
    const r = await run('trigger-no-cache-static');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.target, f.severity, f.gating, f.message])).toEqual([
      ['no-cache-static /perf/nocache.js', 'info', false, '/perf/nocache.js has no Cache-Control header'],
      ['no-cache-static /perf/nostore.bmp', 'info', false, '/perf/nostore.bmp is served with Cache-Control: no-store'],
    ]);
  });

  it('raises nothing for a cached script and for an API fetch that has no Cache-Control', async () => {
    const r = await run('clean-cached-static');
    const log = await requestLog(r);
    const entry = (suffix: string) => log.find((e) => e.url.endsWith(suffix));
    expect([entry('/perf/cached.js'), entry('/perf/api.json')].map((e) => [e?.resourceType, e?.cacheControl])).toEqual([
      ['script', CACHED],
      ['fetch', undefined],
    ]);
    expect(r.findings).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.page.incomplete).toBeUndefined();
  });

  it('flags a script that transfers over 300 KB', async () => {
    const r = await run('trigger-large-js');
    expect(r.warnings).toEqual([]);
    expect(ofRule(r, 'large-js').map((f) => f.target)).toEqual(['large-js /perf/big.js']);
    expect(ofRule(r, 'large-js')[0]?.details).toMatchObject({ unit: 'bytes', threshold: 307200 });
    expect(Number(ofRule(r, 'large-js')[0]?.details?.actual)).toBeGreaterThan(310_000);
  });

  it('flags a page of three 60,000-byte fetches under a 100 KB budget, and not under the default 3 MB', async () => {
    const over = await run('trigger-heavy-page', { perf: withThresholds({ heavyPageKb: 100 }) });
    expect(over.warnings).toEqual([]);
    expect(rules(over)).toEqual(['heavy-page']);
    expect(over.findings[0]).toMatchObject({ target: 'heavy-page', severity: 'low', gating: false });
    expect(over.findings[0]?.details).toMatchObject({ threshold: 102_400, unit: 'bytes', devServer: false });
    expect(Number(over.findings[0]?.details?.actual)).toBeGreaterThan(180_000);

    const under = await run('trigger-heavy-page');
    expect((await requestLog(under)).filter((e) => e.url.includes('/perf/blob-')).map((e) => e.bodyBytes)).toEqual([60_000, 60_000, 60_000]);
    expect(under.findings).toEqual([]);
    expect(under.warnings).toEqual([]);
    expect(under.page.incomplete).toBeUndefined();
  });

  it('flags a fetch that takes 1.5 s under a 200 ms limit, and not under a 60 s one', async () => {
    const slow = await run('trigger-slow-api', { perf: withThresholds({ slowApiMs: 200 }), timeouts: SLOW });
    expect(slow.warnings).toEqual([]);
    expect(slow.findings.map((f) => f.target)).toEqual(['slow-api GET /perf/slow']);
    expect(slow.findings[0]?.details).toMatchObject({ ruleId: 'slow-api', threshold: 200, unit: 'ms' });
    // the server holds the answer 1.5 s; the limit is 0.2 s, so the margin is 1.3 s whatever the load
    expect(Number(slow.findings[0]?.details?.actual)).toBeGreaterThan(200);

    const fast = await run('trigger-slow-api', { perf: withThresholds({ slowApiMs: 60_000 }), timeouts: SLOW });
    expect((await requestLog(fast)).find((e) => e.url.endsWith('/perf/slow'))?.ms).toBeGreaterThan(200);
    expect(fast.findings).toEqual([]);
    expect(fast.warnings).toEqual([]);
    expect(fast.page.incomplete).toBeUndefined();
  });

  it('flags a blocking script and a blocking stylesheet over 20 KB in the head', async () => {
    const r = await run('trigger-render-blocking');
    expect(r.warnings).toEqual([]);
    expect(ofRule(r, 'render-blocking').map((f) => [f.target, f.severity])).toEqual([
      ['render-blocking /perf/big.css', 'info'],
      ['render-blocking /perf/block.js', 'info'],
    ]);
  });

  it('raises nothing for defer, async and module scripts and a 1,000-byte stylesheet, and the stylesheet was blocking', async () => {
    const r = await run('clean-render-blocking');
    const css = (await requestLog(r)).find((e) => e.url.endsWith('/perf/small.css'));
    expect(css).toMatchObject({ renderBlocking: true, bodyBytes: 1000 });
    expect(r.findings).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.page.incomplete).toBeUndefined();
  });

  it('with --dev-server the build audits are silent and slow-api still reports', async () => {
    const thresholds = withThresholds({ slowApiMs: 200 });
    const dev = await run('trigger-build-and-slow', { devServer: true, perf: thresholds, timeouts: SLOW });
    expect(dev.warnings).toEqual([]);
    expect(rules(dev)).toEqual(['slow-api']);
    expect(dev.findings[0]?.details).toMatchObject({ devServer: true });

    // positive control: the same page, a production server
    const prod = await run('trigger-build-and-slow', { perf: thresholds, timeouts: SLOW });
    expect(rules(prod)).toEqual(['large-js', 'slow-api']);
  });

  describe('checks.perf.ignore', () => {
    const ignore = (...patterns: string[]) => ({ perf: { ignore: patterns.map((pattern) => ({ pattern, reason: 'known' })) } });

    it('suppresses the matching finding only', async () => {
      const r = await run('trigger-no-cache-static', { checksConfig: ignore('no-cache-static /perf/nocache.js') });
      const by = Object.fromEntries(r.findings.map((f) => [f.target, f.suppressedBy]));
      expect(by).toEqual({
        'no-cache-static /perf/nocache.js': { pattern: 'no-cache-static /perf/nocache.js', reason: 'known' },
        'no-cache-static /perf/nostore.bmp': undefined,
      });
    });

    it('suppresses every finding of a rule when the pattern names no glob', async () => {
      const r = await run('trigger-no-cache-static', { checksConfig: ignore('no-cache-static') });
      expect(r.findings.map((f) => f.suppressedBy?.pattern)).toEqual(['no-cache-static', 'no-cache-static']);
    });

    it('a page-level finding has no path, so only a pattern with no glob suppresses it', async () => {
      const over = { perf: withThresholds({ heavyPageKb: 100 }) };
      const globbed = await run('trigger-heavy-page', { ...over, checksConfig: ignore('heavy-page /perf/*') });
      expect(globbed.findings.map((f) => [f.target, f.suppressedBy])).toEqual([['heavy-page', undefined]]);
      const bare = await run('trigger-heavy-page', { ...over, checksConfig: ignore('heavy-page') });
      expect(bare.findings.map((f) => [f.target, f.suppressedBy?.pattern])).toEqual([['heavy-page', 'heavy-page']]);
    });

    it('suppresses nothing when the glob matches no path or the rule is another one', async () => {
      const r = await run('trigger-no-cache-static', { checksConfig: ignore('no-cache-static /perf/other.js', 'large-js /perf/nocache.js') });
      expect(r.findings.map((f) => f.suppressedBy)).toEqual([undefined, undefined]);
      expect(r.findings).toHaveLength(2);
    });
  });

  it('without a request log the check reports nothing and does not throw', async () => {
    const context = await env.browser.newContext();
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      const url = `${env.server.url}/perf/trigger-uncompressed-text.html`;
      const base = {
        route: '/perf/trigger-uncompressed-text.html',
        url,
        origin: env.server.url,
        viewport: viewportFor(1440),
        suppressions: [],
        devServer: false,
        phase: () => 'load',
        links: { check: async () => ({ status: 200, method: 'GET' as const }) },
        excludes: [],
      };
      const logged: RequestLogEntry[] = [{ method: 'GET', url: `${url}.js`, status: 200, resourceType: 'script', phase: 'load', transferBytes: 400_000 }];

      const without = perf.create(base);
      const withLog = perf.create({ ...base, requests: () => logged });
      for (const session of [without, withLog]) await session.setup(page);
      await page.goto(url);
      for (const session of [without, withLog]) await session.collect(page);

      expect(await without.evaluate()).toEqual([]);
      // positive control: the same context with a log gives findings
      const path = `${new URL(url).pathname}.js`;
      expect((await withLog.evaluate()).map((f) => f.target)).toEqual([`no-cache-static ${path}`, `large-js ${path}`]);
    } finally {
      await context.close();
    }
  });
});
