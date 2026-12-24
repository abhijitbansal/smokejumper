import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { viewportFor, type CheckPlugin, type PerfContext, type RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF, type PerfBudgets } from '@smokejumper/spec';
import { blockNonLoopback } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { perf, vitals } from '../src/index';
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

/** A valid 24-bit BMP (54-byte header, seeded pixel bytes): 400x300 is 360,054 bytes, and a browser decodes it. */
function bmp(width: number, height: number, seed: number): Buffer {
  const rowBytes = (width * 3 + 3) & ~3;
  const pixelBytes = rowBytes * height;
  const out = Buffer.alloc(54 + pixelBytes);
  out.write('BM', 0, 'latin1');
  out.writeUInt32LE(54 + pixelBytes, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(pixelBytes, 34);
  const next = seeded(seed);
  for (let i = 0; i < pixelBytes; i += 1) out[54 + i] = Math.floor(next() * 256);
  return out;
}

/** About 600 KB of functions that are never called: the file compresses far below 300 KB and the page runs none of it. */
const UNUSED_JS = Array.from({ length: 10_000 }, (_, i) => `function f${i}(){return"${'x'.repeat(40)}${i}"}`).join('');
/** About 600 KB of top-level statements: all of it runs. */
const USED_JS = `var a=0;${'a++;'.repeat(150_000)}`;

const RAW_JSON = jsonOfBytes(20_000);
const BIG_JS = gzipSync(jsOfBytes(400_000, 1));
const BIG_CSS = gzipSync(cssOfBytes(30_000, 2));
const BLOB = Buffer.from(noise(60_000, 3), 'latin1');
const CACHED = 'max-age=600';

/** A 1x1 24-bit BMP. */
const BMP = Buffer.from('424d3a000000000000003600000028000000010000000100000001001800000000000400000000000000000000000000000000000000ffffff00', 'hex');

/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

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
  '/perf/photo.bmp': send({ 'content-type': 'image/bmp', 'cache-control': CACHED }, bmp(400, 300, 5)),
  // 88 KB: over the size floor, but a right-sized copy would save less than 100 KB
  '/perf/small-photo.bmp': send({ 'content-type': 'image/bmp', 'cache-control': CACHED }, bmp(200, 150, 6)),
  '/perf/unused.js': send({ ...js, 'content-encoding': 'gzip', 'cache-control': CACHED }, gzipSync(UNUSED_JS)),
  '/perf/used.js': send({ ...js, 'content-encoding': 'gzip', 'cache-control': CACHED }, gzipSync(USED_JS)),
  // a 1x1 PNG after `?ms=` milliseconds (none: at once); cacheable, so only its time is worth a finding
  '/img': (req, res) => {
    const ms = Number(new URL(req.url ?? '/', 'http://localhost').searchParams.get('ms') ?? 0);
    return respond.delay(ms, send({ 'content-type': 'image/png', 'cache-control': CACHED }, PNG))(req, res);
  },
  // no text, no image: the browser has no element to report as the largest contentful paint
  '/perf/no-lcp.html': send({ 'content-type': 'text/html; charset=utf-8' }, '<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body></body></html>'),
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

  describe('images', () => {
    it('flags a 400x300 image shown at 100x75, with its selector and ratio', async () => {
      const r = await run('trigger-oversized-image');
      expect(r.warnings).toEqual([]);
      expect(rules(r)).toEqual(['oversized-image']);
      const [finding] = r.findings;
      expect(finding).toMatchObject({
        checkId: 'perf',
        severity: 'low',
        gating: false,
        selector: 'img',
        target: 'oversized-image /perf/photo.bmp',
        message: 'Image /perf/photo.bmp is 400x300 but shown at 100x75 (16.0 times the pixels needed), 351.6 KB',
      });
      expect(finding?.details).toEqual({
        ruleId: 'oversized-image',
        actual: 16,
        threshold: 4,
        unit: 'ratio',
        url: `${env.server.url}/perf/photo.bmp`,
        devServer: false,
      });
    });

    it('raises nothing for an image shown far smaller than it is when a right-sized one would save little, and the log shows it was read', async () => {
      const r = await run('clean-oversized-small-saving');
      const photo = (await requestLog(r)).find((e) => e.url.endsWith('/perf/small-photo.bmp'));
      expect(photo).toMatchObject({ resourceType: 'image', status: 200, bodyBytes: 90_054 });
      expect(r.findings).toEqual([]);
      expect(r.warnings).toEqual([]);
    });

    it('raises nothing for an image shown at its natural size, a data: image and an img with no src, and the log shows the image was read', async () => {
      const r = await run('clean-sized-image');
      const photo = (await requestLog(r)).find((e) => e.url.endsWith('/perf/photo.bmp'));
      expect(photo).toMatchObject({ resourceType: 'image', status: 200, bodyBytes: 360_054, contentType: 'image/bmp' });
      expect(r.findings).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
    });

    it('flags an image 4,000 px down the page with no loading="lazy"', async () => {
      const r = await run('trigger-lazy-offscreen');
      expect(r.warnings).toEqual([]);
      expect(rules(r)).toEqual(['lazy-offscreen']);
      expect(r.findings[0]).toMatchObject({ severity: 'info', gating: false, selector: 'img', target: 'lazy-offscreen /perf/photo.bmp' });
      expect(r.findings[0]?.details).toMatchObject({ ruleId: 'lazy-offscreen', unit: 'px', threshold: 2 * viewportFor(1440).height });
      expect(Number(r.findings[0]?.details?.actual)).toBeGreaterThan(4000);
    });

    it('raises nothing for a lazy image far down the page and an image above the fold, and the above-the-fold image was read', async () => {
      const r = await run('clean-lazy-offscreen');
      expect((await requestLog(r)).find((e) => e.url.endsWith('/perf/photo.bmp'))).toMatchObject({ status: 200, bodyBytes: 360_054 });
      expect(r.findings).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
    });

    it('with --dev-server lazy-offscreen still reports', async () => {
      const r = await run('trigger-lazy-offscreen', { devServer: true });
      expect(r.warnings).toEqual([]);
      expect(rules(r)).toEqual(['lazy-offscreen']);
      expect(r.findings[0]?.details).toMatchObject({ devServer: true });
    });
  });

  describe('unused JavaScript', () => {
    const widest: PerfContext = { thresholds: DEFAULT_PERF, widest: true };

    it('the payloads are as compressible as the pages need (precondition of the unused-js rows)', () => {
      expect(UNUSED_JS.length).toBeGreaterThan(590_000);
      expect(USED_JS.length).toBeGreaterThan(590_000);
      expect(gzipSync(UNUSED_JS).length).toBeLessThan(100_000);
      expect(gzipSync(USED_JS).length).toBeLessThan(100_000);
      expect(bmp(400, 300, 5).length).toBe(360_054);
    });

    it('flags a 600 KB script that never runs at the widest viewport, and nothing at another one', async () => {
      const r = await run('trigger-unused-js', { perf: widest });
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
      expect(rules(r)).toEqual(['unused-js']);
      expect(r.findings[0]).toMatchObject({ severity: 'low', gating: false, target: 'unused-js /perf/unused.js' });
      expect(r.findings[0]?.details).toMatchObject({ ruleId: 'unused-js', threshold: 60, unit: 'percent', url: `${env.server.url}/perf/unused.js` });
      expect(Number(r.findings[0]?.details?.actual)).toBeGreaterThan(95);

      // positive control: the same page and the same script, not the widest pass
      const narrow = await run('trigger-unused-js', { perf: { thresholds: DEFAULT_PERF, widest: false } });
      expect((await requestLog(narrow)).find((e) => e.url.endsWith('/perf/unused.js'))).toMatchObject({ resourceType: 'script', status: 200 });
      expect(narrow.findings).toEqual([]);
      expect(narrow.warnings).toEqual([]);
    });

    it('raises nothing for a 600 KB script whose statements all run, and the script was loaded', async () => {
      const r = await run('clean-used-js', { perf: widest });
      expect((await requestLog(r)).find((e) => e.url.endsWith('/perf/used.js'))).toMatchObject({ resourceType: 'script', status: 200 });
      expect(r.findings).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
    });

    it('with --dev-server no coverage runs, so the unused script is not reported', async () => {
      const r = await run('trigger-unused-js', { perf: widest, devServer: true });
      expect(r.findings).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
    });

    it('a JS coverage failure is a warning and does not make the check incomplete', async () => {
      // another check already runs the coverage profiler, so the perf check cannot start its own
      const starter: CheckPlugin = {
        id: 'console',
        listener: false,
        create: () => ({
          setup: (page) => page.coverage.startJSCoverage(),
          collect: async () => {},
          evaluate: async () => [],
        }),
      };
      const r = await env.run({ path: '/perf/trigger-unused-js.html', checks: [starter, perf], perf: widest });
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toMatch(/^perf: JS coverage unavailable: /);
      expect(r.page.incomplete).toBeUndefined();
      expect(rules(r)).toEqual([]);
      // positive control: without the other profiler the same page reports the script
      expect(rules(await run('trigger-unused-js', { perf: widest }))).toEqual(['unused-js']);
    });
  });

  describe('unused JavaScript of another site', () => {
    let other: TestServer;
    let site: Env;
    let vendor: string;
    beforeAll(async () => {
      other = await startServer({ routes: { '/unused.js': send({ ...js, 'content-encoding': 'gzip', 'cache-control': CACHED }, gzipSync(UNUSED_JS)) } });
      // under this name the other server is another site than the page's address
      vendor = `http://vendor.localhost:${other.port}`;
      site = await createEnv({
        routes: {
          '/perf/vendor-unused-js.html': respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1></main><script src="${vendor}/unused.js"></script></body></html>`),
        },
      });
    });
    afterAll(async () => {
      await site.close();
      await other.close();
    });
    const audited = (apiOrigins: string[]) =>
      site.run({ path: '/perf/vendor-unused-js.html', checks: [perf], perf: { thresholds: DEFAULT_PERF, widest: true }, apiOrigins, otherSite: 'vendor.localhost' });

    it('is not reported, and the log shows the script was loaded', async () => {
      const r = await audited([]);
      expect((await requestLog(r)).find((e) => e.url.endsWith('/unused.js'))).toMatchObject({ resourceType: 'script', status: 200 });
      expect(ofRule(r, 'unused-js')).toEqual([]);
      expect(r.warnings).toEqual([]);
    });

    it('is reported when apiOrigins lists the origin it comes from', async () => {
      const r = await audited([vendor]);
      expect(ofRule(r, 'unused-js').map((f) => f.target)).toEqual([`unused-js vendor.localhost:${other.port}/unused.js`]);
    });
  });

  describe('budgets', () => {
    const budgeted = (budgets: PerfBudgets, gateBudgets = false): PerfContext => ({ thresholds: DEFAULT_PERF, widest: false, budgets, gateBudgets });
    const OVER = { transferKb: 100, requests: 2 };

    it('a page over its transfer and request budgets gets two medium findings that do not gate', async () => {
      const r = await run('trigger-heavy-page', { perf: budgeted(OVER) });
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
      expect(rules(r)).toEqual(['budget-transfer', 'budget-requests']);
      expect(r.findings.map((f) => [f.checkId, f.severity, f.gating, f.target])).toEqual([
        ['perf', 'medium', false, 'budget:transferKb'],
        ['perf', 'medium', false, 'budget:requests'],
      ]);
      expect(r.findings[0]?.details).toMatchObject({ ruleId: 'budget-transfer', threshold: 102_400, unit: 'bytes', devServer: false });
      expect(Number(r.findings[0]?.details?.actual)).toBeGreaterThan(180_000);
      expect(r.findings[1]?.details).toMatchObject({ ruleId: 'budget-requests', threshold: 2, unit: 'count', devServer: false });
      expect(Number(r.findings[1]?.details?.actual)).toBeGreaterThanOrEqual(4);
      expect(r.findings[1]?.message).toMatch(/^The page makes \d+ requests, over the budget of 2$/);
    });

    it('with gateBudgets the same findings gate, and not on a dev server', async () => {
      const gating = await run('trigger-heavy-page', { perf: budgeted(OVER, true) });
      expect(rules(gating)).toEqual(['budget-transfer', 'budget-requests']);
      expect(gating.findings.map((f) => f.gating)).toEqual([true, true]);

      const dev = await run('trigger-heavy-page', { perf: budgeted(OVER, true), devServer: true });
      expect(rules(dev)).toEqual(['budget-transfer', 'budget-requests']);
      expect(dev.findings.map((f) => f.gating)).toEqual([false, false]);
      expect(dev.findings[0]?.details).toMatchObject({ devServer: true });
    });

    it('a layout shift over a cls budget is reported', async () => {
      const r = await env.run({ path: '/vitals/layout-shift.html', checks: [perf], perf: budgeted({ cls: 0 }) });
      expect(r.warnings).toEqual([]);
      expect(rules(r)).toEqual(['budget-cls']);
      expect(r.findings[0]).toMatchObject({ severity: 'medium', gating: false, target: 'budget:cls' });
      expect(r.findings[0]?.details).toMatchObject({ threshold: 0, unit: 'score' });
      expect(Number(r.findings[0]?.details?.actual)).toBeGreaterThan(0);
    });

    it('a page inside every budget reports nothing, and the same page is over a budget of 1 ms (positive control)', async () => {
      const inside = { lcpMs: 60_000, cls: 1, transferKb: 5000, requests: 500 };
      const r = await env.run({ path: '/vitals/page.html', checks: [perf], perf: budgeted(inside, true) });
      expect(r.findings).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();

      const tight = await env.run({ path: '/vitals/page.html', checks: [perf], perf: budgeted({ lcpMs: 1 }) });
      expect(rules(tight)).toEqual(['budget-lcp']);
      expect(tight.findings[0]?.details).toMatchObject({ threshold: 1, unit: 'ms' });
      expect(Number(tight.findings[0]?.details?.actual)).toBeGreaterThan(1);
    });

    it('the vitals check still reports its metrics next to perf with budgets (the probe installed twice measures once)', async () => {
      const r = await env.run({ path: '/vitals/layout-shift.html', checks: [vitals, perf], perf: budgeted({ cls: 0 }) });
      expect(r.warnings).toEqual([]);
      expect(Number(r.page.metrics.cls)).toBeGreaterThan(0);
      expect(r.page.metrics.lcpMs).toBeGreaterThan(0);
      expect(rules(r)).toEqual(['budget-cls']);
      // the shift is counted once: the finding and the metric agree (the metric is rounded to four decimals)
      expect(Math.round(Number(r.findings[0]?.details?.actual) * 10_000) / 10_000).toBe(r.page.metrics.cls);
    });

    it('a page that paints no content has no LCP: the lcpMs budget warns and gives no finding', async () => {
      const r = await run('no-lcp', { perf: budgeted({ lcpMs: 1 }) });
      expect(r.findings).toEqual([]);
      expect(r.warnings).toEqual(['perf: no LCP was measured, so the lcpMs budget was not checked']);
      expect(r.page.incomplete).toBeUndefined();

      // without an lcpMs budget the same page says nothing about LCP
      const quiet = await run('no-lcp', { perf: budgeted({ requests: 500 }) });
      expect(quiet.warnings).toEqual([]);
    });

    /** A check that records, at collect time, whether the page has the vitals probe's variable and what is tagged on it. */
    const probeSpy = (seen: { present?: boolean; tag?: unknown }, tagBeforePerf = false): CheckPlugin => ({
      id: 'console',
      listener: false,
      create: () => ({
        setup: async (page) => {
          if (tagBeforePerf) await page.addInitScript({ content: 'if (window.__sjVitals) window.__sjVitals.tag = "kept";' });
        },
        collect: async (page) => {
          const read = await page.evaluate(() => ({ present: '__sjVitals' in window, tag: (window as unknown as { __sjVitals?: { tag?: unknown } }).__sjVitals?.tag }));
          seen.present = read.present;
          seen.tag = read.tag;
        },
        evaluate: async () => [],
      }),
    });

    it.each<[string, PerfBudgets | undefined, boolean]>([
      ['no budgets', undefined, false],
      ['a requests budget', { requests: 500 }, false],
      ['a transferKb budget', { transferKb: 5000 }, false],
      ['an lcpMs budget', { lcpMs: 60_000 }, true],
      ['a cls budget', { cls: 100 }, true],
    ])('the vitals probe is installed for %s: %s', async (_name, budgets, installed) => {
      const seen: { present?: boolean } = {};
      const ctx: PerfContext = budgets ? budgeted(budgets) : { thresholds: DEFAULT_PERF, widest: false };
      const r = await env.run({ path: '/vitals/layout-shift.html', checks: [perf, probeSpy(seen)], perf: ctx });
      expect(seen.present).toBe(installed);
      expect(r.findings).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
    });

    it('a second install of the probe leaves the first one in place (the guard in the init script)', async () => {
      // the order of the init scripts is the order of the checks: vitals installs, the spy tags the object, perf installs again
      const seen: { tag?: unknown } = {};
      await env.run({ path: '/vitals/page.html', checks: [vitals, probeSpy(seen, true), perf], perf: budgeted({ cls: 1 }) });
      expect(seen.tag).toBe('kept');
    });

    it('a failed vitals read is a warning and does not make the check incomplete', async () => {
      // the probe's variable is replaced by a getter that throws, so reading it in the page fails
      const breaker: CheckPlugin = {
        id: 'console',
        listener: false,
        create: () => ({
          setup: async (page) => {
            await page.addInitScript({ content: 'Object.defineProperty(window, "__sjVitals", { get() { throw new Error("blocked"); }, configurable: false });' });
          },
          collect: async () => {},
          evaluate: async () => [],
        }),
      };
      const r = await env.run({ path: '/vitals/page.html', checks: [breaker, perf], perf: budgeted({ cls: 0 }) });
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toMatch(/^perf: page metrics could not be read: /);
      expect(r.page.incomplete).toBeUndefined();
      expect(r.findings).toEqual([]);
    });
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

  // These tests wait on real delays: the slow image of the trigger page takes 2.5 s or 5.5 s to answer, and the load time and
  // the request time are the very things under test, so there is nothing to fake. Six of them wait 2.5 s to 5.5 s each (about
  // 30 s in all, run in parallel with other files), so they carry a 60 s timeout where the default would be tight. The limits
  // sit at least 1 s from every delay and from a fast page's load, so a slow CI runner does not move a page over a limit.
  describe('slow-load and slow-request', () => {
    const LIMITS = { slowWarnMs: 1500, slowFailMs: 4000 };
    const slowRun = (page: string, extra: Partial<Parameters<Env['run']>[0]> = {}, perfExtra: Partial<PerfContext> = {}) =>
      env.run({ path: `/perf/${page}`, checks: [perf], timeouts: { networkIdleMs: 8000, settleMs: 100 }, perf: { ...withThresholds(LIMITS), ...perfExtra }, ...extra });
    const slowRules = (r: Result) => r.findings.filter((f) => String(f.details?.ruleId).startsWith('slow-') && f.details?.ruleId !== 'slow-api');

    it('a page whose load takes 5.5 s with a 4 s limit gives slow-load fail and gates', { timeout: 60_000 }, async () => {
      const r = await slowRun('trigger-slow-load.html?ms=5500');
      expect(ofRule(r, 'slow-load').map((f) => [f.target, f.severity, f.gating])).toEqual([['slow-load fail', 'high', true]]);
    });

    it('a load of 2.5 s with a 1.5 s warn limit gives slow-load warn and does not gate', { timeout: 60_000 }, async () => {
      const r = await slowRun('trigger-slow-load.html?ms=2500');
      expect(ofRule(r, 'slow-load').map((f) => [f.target, f.gating])).toEqual([['slow-load warn', false]]);
    });

    it('the slow image of that page is a second finding, with the measured time in the details', { timeout: 60_000 }, async () => {
      const r = await slowRun('trigger-slow-load.html?ms=5500');
      const request = ofRule(r, 'slow-request')[0]!;
      expect([request.target, request.severity, request.gating]).toEqual(['slow-request fail GET /img', 'high', true]);
      expect(request.details).toMatchObject({ band: 'fail', threshold: 4000, unit: 'ms' });
      // the server waits 5.5 s; the browser's clock may start a few ms after it
      expect(request.details!.actual).toBeGreaterThanOrEqual(5000);
      const loads = ofRule(r, 'slow-load').map((f) => Number(f.details?.actual));
      expect(loads).toHaveLength(1);
      expect(loads[0]).toBeGreaterThanOrEqual(5000);
    });

    it('no slow finding gates on a dev server, and both are still reported', { timeout: 60_000 }, async () => {
      const r = await slowRun('trigger-slow-load.html?ms=5500', { devServer: true });
      expect(slowRules(r).map((f) => f.target).sort()).toEqual(['slow-load fail', 'slow-request fail GET /img']);
      expect(slowRules(r).every((f) => f.gating === false)).toBe(true);
    });

    it('a request the config lists in perf.longRequests is not a finding, and the load still is', { timeout: 60_000 }, async () => {
      const r = await slowRun('trigger-slow-load.html?ms=5500', {}, { longRequests: ['/img'] });
      expect(slowRules(r).map((f) => f.target)).toEqual(['slow-load fail']);
    });

    it('a fast page gives no slow finding, and the check did run', async () => {
      const r = await slowRun('clean-slow-load.html');
      const log = await requestLog(r);
      // positive control: the page's image was requested and read, so the audits had something to judge
      expect(log.find((e) => e.url.includes('/img'))).toMatchObject({ status: 200 });
      expect(slowRules(r)).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
    });

    it('the page keeps the lower of the two load times as metrics.loadMs, a slow page and a fast one alike', { timeout: 60_000 }, async () => {
      const slow = await slowRun('trigger-slow-load.html?ms=2500');
      const details = ofRule(slow, 'slow-load')[0]?.details;
      expect(Number(details?.actual)).toBeGreaterThanOrEqual(2500);
      expect(slow.page.metrics.loadMs).toBe(Math.min(Number(details?.actual), Number(details?.secondMs)));
      // positive control: a fast page keeps its own, much smaller, load time and has no slow finding to read it from
      const fast = await slowRun('clean-slow-load.html');
      expect(slowRules(fast)).toEqual([]);
      expect(fast.page.metrics.loadMs).toBeGreaterThan(0);
      expect(fast.page.metrics.loadMs).toBeLessThan(slow.page.metrics.loadMs as number);
    });

    it('a load time the page cannot give is a warning and no slow-load finding', { timeout: 60_000 }, async () => {
      const context = await env.browser.newContext();
      try {
        await blockNonLoopback(context);
        const page = await context.newPage();
        const url = `${env.server.url}/perf/trigger-slow-load.html?ms=2500`;
        const session = () =>
          perf.create({
            route: '/perf/trigger-slow-load.html', url, origin: env.server.url, viewport: viewportFor(1440), suppressions: [], devServer: false,
            phase: () => 'load', links: { check: async () => ({ status: 200, method: 'GET' as const }) }, excludes: [], isSkippedPath: () => false,
            perf: withThresholds(LIMITS),
          });
        const readable = session();
        const unreadable = session();
        await page.goto(url);
        await readable.collect(page);
        // positive control: while the page is open the same load is read and judged
        expect((await readable.evaluate()).filter((f) => f.details?.ruleId === 'slow-load').map((f) => f.target)).toEqual(['slow-load warn']);
        expect(readable.warnings?.()).toEqual([]);
        expect(readable.metrics?.().loadMs).toBeGreaterThanOrEqual(2500);

        // a load that has not ended has a `loadEventEnd` of 0 in the browser: that is no load time, and never "0 ms"
        const pending = session();
        await page.evaluate(() => {
          performance.getEntriesByType = () => [{ loadEventEnd: 0 }] as unknown as PerformanceEntryList;
        });
        await pending.collect(page);
        expect(pending.metrics?.()).toEqual({ loadMs: null });

        await page.close();
        await unreadable.collect(page);
        // no number, not a made-up one: the Overview reads null as "not measured"
        expect(unreadable.metrics?.()).toEqual({ loadMs: null });
        expect((await unreadable.evaluate()).filter((f) => f.details?.ruleId === 'slow-load')).toEqual([]);
        expect((unreadable.warnings?.() ?? []).some((w) => w.startsWith('perf: the load time could not be read: '))).toBe(true);
      } finally {
        await context.close();
      }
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
        isSkippedPath: () => false,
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
