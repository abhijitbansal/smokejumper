import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { ReportSchema, runPagePass,type LinkStatusCache, type PagePassInput, type PagePassResult, type RequestLogEntry } from '../src/index';

const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };

const html = (body: string, style = ''): string =>
  `<!doctype html><html lang="en"><head><title>t</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}img{display:block}${style}</style></head><body>${body}</body></html>`;

const block = (height: number, colour = '#fff'): string => `<div style="height:${height}px;background:${colour}"></div>`;

/** A lazy image: Chromium asks for it only when the page is scrolled near it. */
const lazy = (src: string): string => `<img loading="lazy" src="${src}" width="10" height="10">`;

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

/** A GIF that answers after `delayMs`. */
const gif = (delayMs = 0): RouteHandler => (_req, res) => {
  setTimeout(() => {
    res.writeHead(200, { 'content-type': 'image/gif' });
    res.end(PIXEL);
  }, delayMs);
};

/** PNG width and height are the big-endian uint32 at byte offsets 16 and 20. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The RGB of the top left pixel. Every PNG filter leaves the first pixel of the first row as it is. */
function topLeft(file: string): number[] {
  const bytes = readFileSync(file);
  const data: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString('ascii', at + 4, at + 8) === 'IDAT') data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  }
  return [...inflateSync(Buffer.concat(data)).subarray(1, 4)];
}

describe('the full-page picture and its slices', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser.close();
  });

  interface Pass {
    result: PagePassResult;
    runDir: string;
    server: TestServer;
    log: RequestLogEntry[];
    paths: string[];
  }

  /** One page pass of `/page` on its own loopback server; the server is closed when the pass ends. */
  async function pass(routes: Record<string, RouteHandler>, over: Partial<PagePassInput> = {}): Promise<Pass> {
    const server = await startServer({ routes });
    try {
      const runDir = await makeTempDir('sj-parts-');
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
        key: 'test@1440',
        fullPage: true,
        onContext: blockNonLoopback,
        timeouts: { networkIdleMs: 2000, settleMs: 100 },
        ...over,
      });
      const log = JSON.parse(readFileSync(join(runDir, `requests/${over.key ?? 'test@1440'}.json`), 'utf8')) as RequestLogEntry[];
      return { result, runDir, server, log, paths: log.map((e) => e.url.replace(/^http:\/\/[^/]+/, '')) };
    } finally {
      await server.close();
    }
  }

  const page = (body: string, style = ''): Record<string, RouteHandler> => ({ '/page': respond.html(html(body, style)) });
  const asked = (server: TestServer): string[] => server.requests.map((r) => r.url);

  it('has the pictures below the first screen loaded, and is back at the top, when the whole page is taken', async () => {
    const seen: Array<{ scrollY: number; unloaded: number }> = [];
    const watch: PagePassInput['onContext'] = async (context) => {
      await blockNonLoopback(context);
      context.on('page', (p) => {
        const original = p.screenshot.bind(p);
        (p as { screenshot: typeof p.screenshot }).screenshot = async (options) => {
          if (options?.path?.toString().endsWith('-full.png')) {
            seen.push(await p.evaluate(() => ({ scrollY: window.scrollY, unloaded: [...document.images].filter((i) => !(i.complete && i.naturalWidth > 0)).length })));
          }
          return original(options);
        };
      });
    };
    // the picture at the foot answers after 1.5 s: longer than the scroll takes, well inside its 3 s
    const { result, server, paths } = await pass(
      { ...page(`${block(6000)}${lazy('/foot.gif')}`, 'html{scroll-behavior:smooth}'), '/foot.gif': gif(1500) },
      { onContext: watch },
    );
    expect(result.warnings).toEqual([]);
    expect(seen).toEqual([{ scrollY: 0, unloaded: 0 }]);
    // positive control: the scroll did ask for it, and what the capture caused is in no log entry
    expect(asked(server)).toContain('/foot.gif');
    expect(paths).toEqual(['/page']);
  });

  it('scrolls at most 15 screens down', async () => {
    const { result, server } = await pass({
      ...page(`${block(9000)}${lazy('/near.gif')}${block(31_000)}${lazy('/far.gif')}${block(2000)}`),
      '/near.gif': gif(),
      '/far.gif': gif(),
    });
    expect(result.warnings).toEqual([]);
    expect(asked(server)).toContain('/near.gif');
    expect(asked(server)).not.toContain('/far.gif');
  });

  it('does not scroll when the full-page picture is off, and saves no slice', async () => {
    const { result, runDir, server } = await pass({ ...page(`${block(6000)}${lazy('/foot.gif')}`), '/foot.gif': gif() }, { fullPage: false });
    expect(asked(server)).not.toContain('/foot.gif');
    expect(result.page.screenshotParts).toBeUndefined();
    expect(existsSync(join(runDir, 'screenshots/test@1440-part1.png'))).toBe(false);
  });

  it('cuts the top of the page into three slices of 1,400 px, in order', async () => {
    const { result, runDir } = await pass(page(`${block(1400, '#f00')}${block(1400, '#0f0')}${block(1400, '#00f')}${block(800, '#000')}`));
    const parts = [1, 2, 3].map((n) => `screenshots/test@1440-part${n}.png`);
    expect(result.page.screenshotParts).toEqual(parts);
    expect(parts.map((p) => pngSize(join(runDir, p)))).toEqual([{ width: 1440, height: 1400 }, { width: 1440, height: 1400 }, { width: 1440, height: 1400 }]);
    expect(parts.map((p) => topLeft(join(runDir, p)))).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
    expect(existsSync(join(runDir, 'screenshots/test@1440-part4.png'))).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it.each([
    ['one slice for a page shorter than the screen', 100, [900]],
    ['no empty slice for a page of exactly two slices', 2800, [1400, 1400]],
    ['a last slice as high as what is left', 3000, [1400, 1400, 200]],
  ])('gives %s', async (_name, height, expected) => {
    const { result, runDir } = await pass(page(block(height)));
    expect((result.page.screenshotParts ?? []).map((p) => pngSize(join(runDir, p)).height)).toEqual(expected);
    expect(result.warnings).toEqual([]);
  });

  it.each([
    [375, 1200],
    [767, 1200],
    [768, 1400],
  ])('at %i px wide the slices are %i px high', async (width, height) => {
    const { result, runDir } = await pass(page(block(3000)), { width, key: `test@${width}` });
    expect(pngSize(join(runDir, `screenshots/test@${width}-part1.png`))).toEqual({ width, height });
    expect(result.page.screenshotParts).toHaveLength(3);
  });

  it('keeps the slices it has, and the page, when a slice cannot be taken', async () => {
    const failSecond: PagePassInput['onContext'] = async (context) => {
      await blockNonLoopback(context);
      context.on('page', (p) => {
        const original = p.screenshot.bind(p);
        (p as { screenshot: typeof p.screenshot }).screenshot = async (options) => {
          if (options?.path?.toString().endsWith('-part2.png')) throw new Error('no memory left\nmore detail');
          return original(options);
        };
      });
    };
    const { result } = await pass(page(block(5000)), { onContext: failSecond });
    expect(result.page.screenshotParts).toEqual(['screenshots/test@1440-part1.png']);
    expect(result.page.screenshotFull).toBe('screenshots/test@1440-full.png');
    expect(result.warnings).toEqual(['full-page slice failed: no memory left']);
    expect(result.page.incomplete).toBeUndefined();
  });

  it('closes a page that stops answering while it is scrolled, and says so', async () => {
    const { result } = await pass(page(`${block(6000)}<script>addEventListener('scroll', () => { for (;;) {} })</script>`), {
      timeouts: { networkIdleMs: 2000, settleMs: 100, readMs: 2000 },
    });
    expect(result.page.screenshot).toBe('screenshots/test@1440.png');
    expect(result.page.screenshotFull).toBeUndefined();
    expect(result.page.screenshotParts).toBeUndefined();
    expect(result.warnings.join('\n')).toContain('the scroll before the full-page picture');
  });

  it('keeps screenshotParts when a report is read back', () => {
    const parsed = ReportSchema.shape.pages.element.parse({
      route: '/page', url: 'http://127.0.0.1/page', viewport: 1440, kind: 'page', status: 200, durationMs: 1, metrics: {},
      screenshotParts: ['screenshots/test@1440-part1.png'],
    });
    expect(parsed.screenshotParts).toEqual(['screenshots/test@1440-part1.png']);
  });
});
