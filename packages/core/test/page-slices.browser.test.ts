import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { parseSpec, DEFAULT_PERF } from '@smokejumper/spec';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executeRun, ReportSchema, runPagePass, silentLogger, type CheckPlugin, type LinkStatusCache, type PagePassInput, type PagePassResult, type RequestLogEntry } from '../src/index';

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

/** The image data of a PNG, inflated: each row is its filter byte and then its pixels. */
function rowsOf(bytes: Buffer): Buffer {
  const data: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString('ascii', at + 4, at + 8) === 'IDAT') data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  }
  return inflateSync(Buffer.concat(data));
}

/** The RGB of the top left pixel. Every PNG filter leaves the first pixel of the first row as it is. */
const topLeft = (file: string): number[] => [...rowsOf(readFileSync(file)).subarray(1, 4)];

/**
 * The RGB of the first pixel of row `y`. That pixel has no neighbour to its left, so a filter adds at most the pixel above:
 * only the left column has to be rebuilt.
 */
function leftAt(file: string, y: number): number[] {
  const bytes = readFileSync(file);
  const channels = bytes[25] === 6 ? 4 : 3;
  const stride = 1 + bytes.readUInt32BE(16) * channels;
  const rows = rowsOf(bytes);
  let pixel = [0, 0, 0];
  for (let row = 0; row <= y; row++) {
    const at = row * stride;
    const filter = rows[at] as number;
    pixel = pixel.map((above, c) => {
      // 0 none, 1 left (nothing), 2 up, 3 half of up, 4 Paeth, which with no left neighbour is up
      const added = filter === 2 || filter === 4 ? above : filter === 3 ? above >> 1 : 0;
      return ((rows[at + 1 + c] as number) + added) & 255;
    });
  }
  return pixel;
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

  it('leaves a hidden box out of the whole page and its slices, and in the first screen and the page', async () => {
    const notice = '<div id="notice" style="position:fixed;inset:0 0 auto 0;height:300px;background:#f00">We use cookies</div>';
    const { result, runDir } = await pass(page(`${notice}${block(3000, '#00f')}`), { hide: ['p:not-a-selector', '#notice'] });
    expect(result.warnings).toEqual([]);
    const at = (name: string): number[] => topLeft(join(runDir, `screenshots/test@1440${name}.png`));
    expect([at('-full'), at('-part1')]).toEqual([[0, 0, 255], [0, 0, 255]]);
    expect(at('')).toEqual([255, 0, 0]);
    expect(readFileSync(join(runDir, result.page.snapshot as string), 'utf8')).toContain('We use cookies');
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

  const partsOf = (key: string, n: number): string[] => Array.from({ length: n }, (_v, i) => `screenshots/${key}-part${i + 1}.png`);

  it('cuts the page into slices of 1,400 px down to its end, in order', async () => {
    const { result, runDir } = await pass(page(`${block(1400, '#f00')}${block(1400, '#0f0')}${block(1400, '#00f')}${block(800, '#000')}`));
    const parts = partsOf('test@1440', 4);
    expect(result.page.screenshotParts).toEqual(parts);
    expect(parts.map((p) => pngSize(join(runDir, p)))).toEqual([1400, 1400, 1400, 800].map((height) => ({ width: 1440, height })));
    expect(parts.map((p) => topLeft(join(runDir, p)))).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255], [0, 0, 0]]);
    expect(existsSync(join(runDir, 'screenshots/test@1440-part5.png'))).toBe(false);
    expect(result.page.slicesEnd).toBeUndefined();
    expect(result.warnings).toEqual([]);
  });

  // an invariant on the lower half of a page cannot be judged from pictures that stop above it (D534)
  it.each([
    [375, 10, 1200, 12_000],
    [767, 10, 1200, 12_000],
    [768, 9, 800, 12_000],
    [1440, 9, 800, 12_000],
  ])('at %i px ends the slices of a longer page at its limit, and says where and how high the page is', async (width, count, last, at) => {
    const { result, runDir } = await pass(page(block(15_000)), { width, key: `test@${width}` });
    expect(result.page.screenshotParts).toEqual(partsOf(`test@${width}`, count));
    expect(pngSize(join(runDir, `screenshots/test@${width}-part${count}.png`)).height).toBe(last);
    // a pack quotes the end only when the pictures add up to it
    expect((result.page.screenshotParts ?? []).reduce((sum, part) => sum + pngSize(join(runDir, part)).height, 0)).toBe(at);
    expect(result.page.slicesEnd).toEqual({ at, of: 15_000 });
    expect(result.warnings).toEqual([]);
  });

  it.each([
    [375, 12_000, 10],
    [1440, 12_000, 9],
  ])('at %i px says nothing of an end for a page of exactly %i px', async (width, height, count) => {
    const { result } = await pass(page(block(height)), { width, key: `test@${width}` });
    expect(result.page.screenshotParts).toHaveLength(count);
    expect(result.page.slicesEnd).toBeUndefined();
  });

  /** A lazy frame far enough down that only the scroll asks for it, whose page answers after `delayMs`. */
  const framed = (delayMs: number): Record<string, RouteHandler> => ({
    ...page(`${block(5600)}<iframe loading="lazy" src="/frame" style="display:block;border:0;width:100%;height:200px"></iframe>${block(1000)}`),
    '/frame': (_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html(block(200, '#f00')));
      }, delayMs);
    },
  });

  // 1.5 s is longer than the scroll and the first slices take, and 1.5 s inside the wait for frames
  it('has a frame further down drawn before its slice is taken', async () => {
    const { result, runDir } = await pass(framed(1500));
    expect(topLeft(join(runDir, 'screenshots/test@1440-part5.png'))).toEqual([255, 0, 0]);
    expect(result.warnings).toEqual([]);
  });

  it('takes the slices all the same when a frame does not answer within the wait', async () => {
    const { result, runDir } = await pass(framed(30_000));
    expect(result.page.screenshotParts).toEqual(partsOf('test@1440', 5));
    expect(topLeft(join(runDir, 'screenshots/test@1440-part5.png'))).toEqual([255, 255, 255]);
    expect(result.warnings).toEqual([]);
  });

  // The page turns red 2 s after it last scrolled. A wait for a frame is 3 s with the scroll standing still, so the pictures
  // taken after one are red; with no wait they follow the way back to the top at once and are white.
  const RED_LATER = `<script>let t; addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => document.querySelectorAll('div').forEach((box) => (box.style.background = '#f00')), 2000); })</script>`;
  const lazyFrame = (style: string) => `<iframe loading="lazy" src="/frame" style="${style}"></iframe>`;
  const silent: Record<string, RouteHandler> = { '/frame': () => undefined };

  it.each([
    ['is not displayed', page(`${block(3000)}${lazyFrame('display:none')}${RED_LATER}`)],
    ['is hidden', page(`${block(8000)}${lazyFrame('visibility:hidden')}${RED_LATER}`)],
    ['stands below the screens that are scrolled', page(`${block(25_000)}${lazyFrame('display:block')}${RED_LATER}`)],
  ])('waits for no frame that %s', async (_name, routes) => {
    const { result, runDir } = await pass({ ...routes, ...silent });
    expect(topLeft(join(runDir, 'screenshots/test@1440-part1.png'))).not.toEqual([255, 0, 0]);
    expect(result.warnings).toEqual([]);
  });

  /** A frame a script puts into the page at the first scroll, so it is asked for while the frames are watched. */
  const ADDED = (style: string) =>
    `<script>addEventListener('scroll', () => { const frame = document.createElement('iframe'); frame.src = '/frame'; frame.style.cssText = '${style};width:300px;height:200px'; document.body.append(frame); }, { once: true })</script>`;

  it.each([
    ['stands left of the page', 'position:absolute;left:-9999px;top:0'],
    ['stands above the page', 'position:absolute;left:0;top:-9999px'],
    ['is fully see-through', 'position:absolute;left:0;top:0;opacity:0'],
  ])('waits for no frame that %s', async (_name, style) => {
    const { result, runDir } = await pass({ ...page(`${block(3000)}${ADDED(style)}${RED_LATER}`), ...silent });
    expect(topLeft(join(runDir, 'screenshots/test@1440-part1.png'))).not.toEqual([255, 0, 0]);
    expect(result.warnings).toEqual([]);
  });

  // positive control for the three above: the same frame on the page is waited for
  it('waits for a frame a script adds on the page', async () => {
    const { runDir } = await pass({ ...page(`${block(3000)}${ADDED('position:absolute;left:0;top:0')}${RED_LATER}`), ...silent });
    expect(topLeft(join(runDir, 'screenshots/test@1440-part2.png'))).toEqual([255, 0, 0]);
  });

  it('waits for no frame at a width that gets no slices', async () => {
    const framedPage = page(`${block(3000)}${lazyFrame('display:block')}${RED_LATER}`);
    const { result, runDir } = await pass({ ...framedPage, ...silent }, { width: 768, key: 'test@768', runWidths: [375, 768, 1440] });
    expect(result.page.screenshotParts).toBeUndefined();
    expect(topLeft(join(runDir, 'screenshots/test@768-full.png'))).not.toEqual([255, 0, 0]);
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
    const { result } = await pass(boxedPage(), { onContext: failSecond });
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

  /** An app shell: the document is one screen high, and `main` scrolls inside it. */
  const SHELL = 'html,body{height:100%;overflow:hidden}main{height:100%;overflow:auto}';
  const shell = (): Record<string, RouteHandler> => ({
    ...page(`<main>${block(900, '#f00')}${block(900, '#0f0')}${block(900, '#00f')}${block(6000)}${lazy('/foot.gif')}</main>`, SHELL),
    '/foot.gif': gif(),
  });

  it('takes the slices of a page that scrolls inside a box from that box, loads what is down there and puts it back', async () => {
    // where the box stands when the pass is done with the page: read then, because a scroll event comes a frame after the scroll
    let left: number | undefined;
    const watch: PagePassInput['onContext'] = async (context) => {
      await blockNonLoopback(context);
      const close = context.close.bind(context);
      context.close = async (options) => {
        left = await context.pages()[0]?.evaluate(() => document.querySelector('main')?.scrollTop);
        return close(options);
      };
    };
    const { result, runDir, server } = await pass(shell(), { onContext: watch });
    expect(result.warnings).toEqual([]);
    expect(result.page.innerScroller).toBe(true);
    const parts = (result.page.screenshotParts ?? []).map((p) => join(runDir, p));
    expect(parts.slice(0, 3).map(topLeft)).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
    // as many pictures as a wide document gets, each as high as the window
    expect(parts.map(pngSize)).toEqual(Array.from({ length: 9 }, () => ({ width: 1440, height: 900 })));
    expect(result.page.slicesEnd).toEqual({ at: 8100, of: 8710 });
    expect(asked(server)).toContain('/foot.gif');
    expect(left).toBe(0);
  });

  // a reader of the report must know that the full-page picture of such a page is its first screen
  it.each<[string, () => Partial<PagePassInput>]>([
    ['at a width that gets no slices', () => ({ width: 768, key: 'test@768', runWidths: [375, 768, 1440] })],
    ['when too little of the run is left to slice it', () => ({ perf: perf(29_000) })],
  ])('marks a page that scrolls inside a box %s', async (_name, over) => {
    const { result } = await pass(shell(), over());
    expect(result.page.screenshotFull).toBeDefined();
    expect(result.page.screenshotParts).toBeUndefined();
    expect(result.page.innerScroller).toBe(true);
  });

  /** A box of `width` px and 900 px high that holds `content` px, and `below` px of page under it. */
  const boxed = (width: number, content: number, below = 0, style = ''): Record<string, RouteHandler> =>
    page(`<main style="width:${width}px;height:900px;overflow:auto;${style}">${block(content)}</main>${below === 0 ? '' : block(below)}`);

  it.each([
    ['half of the window', boxed(720, 3000), true],
    ['less than half of the window (a side list)', boxed(700, 3000), false],
    ['content 1.3 times its height', boxed(1440, 1170), true],
    ['content just under 1.3 times its height', boxed(1440, 1150), false],
    ['a document one px higher than the window', boxed(1440, 3000, 1), true],
    ['a document two px higher than the window', boxed(1440, 3000, 2), false],
    ['a box that is not visible', boxed(1440, 3000, 0, 'visibility:hidden'), false],
    ['a box that cannot scroll', boxed(1440, 3000, 0, 'overflow:hidden'), false],
    ['the body as the box', page(block(3000), 'html{height:100%;overflow:hidden}body{height:100%;overflow:auto}'), true],
  ])('uses the box of a page with %s: %s', async (_name, routes, used) => {
    const { result } = await pass(routes);
    expect(result.page.innerScroller ?? false).toBe(used);
    expect(result.warnings).toEqual([]);
  });

  it.each([
    [375, 6],
    [768, undefined],
    [1440, 5],
  ])('saves slices at the narrowest and the widest width of the run only: %i px', async (width, count) => {
    const { result, server } = await pass({ ...page(`${block(6000)}${lazy('/foot.gif')}`), '/foot.gif': gif() }, { width, key: `test@${width}`, runWidths: [375, 768, 1440] });
    expect(result.page.screenshotParts).toEqual(count === undefined ? undefined : partsOf(`test@${width}`, count));
    // positive control: the page of every width is scrolled for its full-page picture
    expect(asked(server)).toContain('/foot.gif');
    expect(result.page.screenshotFull).toBe(`screenshots/test@${width}-full.png`);
  });

  it('is told the widths of the run by the run', async () => {
    const server = await startServer({ routes: page(block(3000)) });
    try {
      const spec = parseSpec('---\nroute: /page\npurpose: p\nstatus: approved\n---\n', '/r/specs/page.md', '/r').spec;
      const outcome = await executeRun(
        { mode: 'run', baseURL: server.url, targets: [{ spec, url: '/page', viewports: [375, 768, 1440], flowViewport: null }], specs: [spec], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-widths-'), deadline: Date.now() + 120_000, capture: { fullPage: true } },
        { checks: [], log: silentLogger, browser },
      );
      expect(outcome.pages.map((p) => [p.viewport, p.screenshotParts !== undefined]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([[375, true], [768, false], [1440, true]]);
    } finally {
      await server.close();
    }
  });

  it('is told the time the run has left by the run', async () => {
    const server = await startServer({ routes: page(block(3000)) });
    try {
      const spec = parseSpec('---\nroute: /page\npurpose: p\nstatus: approved\n---\n', '/r/specs/page.md', '/r').spec;
      const outcome = await executeRun(
        { mode: 'run', baseURL: server.url, targets: [{ spec, url: '/page', viewports: [1440], flowViewport: null }], specs: [spec], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-left-'), deadline: Date.now() + 29_000, capture: { fullPage: true } },
        { checks: [], log: silentLogger, browser },
      );
      expect(outcome.pages.map((p) => [p.screenshotFull !== undefined, p.screenshotParts])).toEqual([[true, undefined]]);
      expect(outcome.warnings).toContainEqual(expect.stringContaining('under 30 s of the run is left'));
    } finally {
      await server.close();
    }
  });

  const perf = (msLeft: number): PagePassInput['perf'] => ({ thresholds: DEFAULT_PERF, widest: true, deadline: Date.now() + msLeft });
  const longPage = (): Record<string, RouteHandler> => ({ ...page(`${block(6000)}${lazy('/foot.gif')}`), '/foot.gif': gif() });

  it('neither scrolls nor slices when under 30 s of the run is left, and says so', async () => {
    const { result, server } = await pass(longPage(), { perf: perf(29_000) });
    expect(asked(server)).not.toContain('/foot.gif');
    expect(result.page.screenshotParts).toBeUndefined();
    expect(result.page.screenshotFull).toBe('screenshots/test@1440-full.png');
    expect(result.warnings).toEqual(['the page was not scrolled or sliced for its full-page picture: under 30 s of the run is left']);
  });

  it('scrolls and slices with more of the run left (positive control)', async () => {
    const { result, server } = await pass(longPage(), { perf: perf(600_000) });
    expect(asked(server)).toContain('/foot.gif');
    expect(result.page.screenshotParts).toHaveLength(5);
    expect(result.warnings).toEqual([]);
  });

  it('keeps a picture of a very wide page to 4,000 px', async () => {
    const { result, runDir } = await pass(page('<div style="width:10000px;height:100px;background:#000"></div>'));
    expect(pngSize(join(runDir, result.page.screenshotFull as string)).width).toBe(4000);
    expect(pngSize(join(runDir, (result.page.screenshotParts ?? [])[0] as string)).width).toBe(4000);
  });

  /** Runs `move` once, just before the screenshot whose path ends in `before` is taken. */
  const moveBefore = (before: string, move: (p: Page) => Promise<unknown>): PagePassInput['onContext'] => async (context) => {
    await blockNonLoopback(context);
    context.on('page', (p) => {
      const original = p.screenshot.bind(p);
      (p as { screenshot: typeof p.screenshot }).screenshot = async (options) => {
        if (options?.path?.toString().endsWith(before)) await move(p);
        return original(options);
      };
    });
  };
  /** Runs `then` once the screenshot whose path ends in `taken` is there. */
  const after = (taken: string, then: (p: Page) => Promise<unknown>): PagePassInput['onContext'] => async (context) => {
    await blockNonLoopback(context);
    context.on('page', (p) => {
      const original = p.screenshot.bind(p);
      (p as { screenshot: typeof p.screenshot }).screenshot = async (options) => {
        const shot = await original(options);
        if (options?.path?.toString().endsWith(taken)) await then(p);
        return shot;
      };
    });
  };
  /** A page whose content scrolls in a box: its slices are pictures of their own, not cut out of the full one. */
  const boxedPage = (): Record<string, RouteHandler> => page(`<main>${block(6000)}</main>`, 'html,body{height:100%;margin:0;overflow:hidden}main{height:100%;overflow:auto}');
  const pictures = (runDir: string): string[] => ['-full', '-part1', '-part2', '-part3', '-part4', '-part5'].filter((n) => existsSync(join(runDir, `screenshots/test@1440${n}.png`)));

  it.each([
    ['another path, while it is scrolled', page(`${block(6000)}<script>addEventListener('scroll', () => history.pushState({}, '', '/moved'))</script>`), undefined, 'to /moved'],
    ['another path, between two slices', boxedPage(), moveBefore('-part2.png', (p) => p.evaluate(() => history.pushState({}, '', '/moved'))), 'to /moved'],
    ['another origin, after the whole page was taken', page(block(6000)), after('-full.png', (p) => p.goto(p.url().replace('127.0.0.1', 'localhost'))), 'to another origin'],
  ])('keeps no picture and no page text of a page that moved to %s', async (_name, routes, onContext, where) => {
    const { result, runDir } = await pass(routes, onContext ? { onContext } : {});
    expect(result.page.screenshotFull).toBeUndefined();
    expect(result.page.screenshotParts).toBeUndefined();
    expect(result.page.snapshot).toBeUndefined();
    expect(pictures(runDir)).toEqual([]);
    expect(result.warnings).toEqual([`the full-page picture, its slices and the page text were dropped: the page moved ${where} while they were taken`]);
    // positive control: the first screen was taken before the scroll
    expect(result.page.screenshot).toBe('screenshots/test@1440.png');
  });

  it('goes back to the top when a step of the scroll fails', async () => {
    const seen: number[] = [];
    const watch: PagePassInput['onContext'] = moveBefore('-full.png', async (p) => seen.push(await p.evaluate(() => window.scrollY)));
    const failing = `${block(6000)}<script>Object.defineProperty(document.documentElement, 'scrollHeight', { get() { if (scrollY > 0) throw new Error('boom'); return 6000; } })</script>`;
    const { result } = await pass(page(failing), { onContext: watch });
    expect(result.warnings).toEqual([expect.stringContaining('scroll before the full-page picture failed: ')]);
    expect(seen).toEqual([0]);
  });

  describe('content that is drawn late', () => {
    const RED = [255, 0, 0];
    const WHITE = [255, 255, 255];
    /** Gives each `.reveal` the class `in` once it is scrolled into view, as many sites show their content. */
    const REVEAL = `<script>const seen = new IntersectionObserver((all) => all.forEach((e) => { if (e.isIntersecting) e.target.classList.add('in'); })); document.querySelectorAll('.reveal').forEach((n) => seen.observe(n));</script>`;
    const box = (cls: string): string => `<div class="${cls}" style="height:200px;background:#f00"></div>`;
    const atFoot = (style: string): Record<string, RouteHandler> => page(`${block(5600)}${box('reveal')}${block(200)}${REVEAL}`, style);

    it.each([
      ['fades in', '.reveal{opacity:0;transition:opacity 1.5s linear}.reveal.in{opacity:1}'],
      ['runs an animation', '.reveal{opacity:0}.reveal.in{animation:show 1.5s linear both}@keyframes show{from{opacity:0}to{opacity:1}}'],
    ])('is in the full picture and its slice when it %s once it is scrolled to', async (_name, style) => {
      const { result, runDir } = await pass(atFoot(style));
      expect(leftAt(join(runDir, result.page.screenshotFull as string), 5700)).toEqual(RED);
      expect(topLeft(join(runDir, 'screenshots/test@1440-part5.png'))).toEqual(RED);
      expect(result.warnings).toEqual([]);
    });

    it('is in the slice of a box that scrolls inside the page', async () => {
      const style = 'html,body{height:100%;overflow:hidden}main{height:100%;overflow:auto}.reveal{opacity:0;transition:opacity 1.5s linear}.reveal.in{opacity:1}';
      const { runDir } = await pass(page(`<main>${block(5400)}${box('reveal')}${block(1000)}</main>${REVEAL}`, style));
      expect(topLeft(join(runDir, 'screenshots/test@1440-part7.png'))).toEqual(RED);
    });

    // the browser leaves such a block undrawn while it is out of view, and a picture of the whole page has it out of view
    it.each([
      ['by its class', '', '.skip{content-visibility:auto;contain-intrinsic-size:auto 200px}'],
      ['by its own style', 'style="content-visibility:auto !important;contain-intrinsic-size:auto 200px"', ''],
    ])('is in the full picture and its slice when the page draws it only in view, %s', async (_name, own, style) => {
      const { result, runDir } = await pass(page(`${block(5600)}<section class="skip" ${own}>${box('')}</section>${block(3000)}`, style));
      expect(leftAt(join(runDir, result.page.screenshotFull as string), 5700)).toEqual(RED);
      expect(topLeft(join(runDir, 'screenshots/test@1440-part5.png'))).toEqual(RED);
      expect(result.warnings).toEqual([]);
    });

    it('leaves a page that draws in view only as it was, once the pictures are taken', async () => {
      let after: unknown;
      const read: PagePassInput['onContext'] = async (context) => {
        await blockNonLoopback(context);
        const close = context.close.bind(context);
        context.close = async (options) => {
          after = await context.pages()[0]?.evaluate(() => ['a', 'b'].map((id) => document.getElementById(id)?.getAttribute('style')));
          return close(options);
        };
      };
      const sections = `<section id="a" class="skip">${box('')}</section><section id="b" style="content-visibility: auto !important; color: red;">${box('')}</section>${block(3000)}`;
      const { result } = await pass(page(sections, '.skip{content-visibility:auto}'), { onContext: read });
      expect(result.warnings).toEqual([]);
      expect(after).toEqual([null, 'content-visibility: auto !important; color: red;']);
    });

    // each capture of the whole page tells the page that its window changed, and some pages then load their pictures anew
    it('is in every slice that the full picture shows it in, though the page drops it once that is taken', async () => {
      const drop = after('-full.png', (p) => p.evaluate(() => document.querySelector('.late')?.setAttribute('style', 'height:200px')));
      const { result, runDir } = await pass(page(`${box('late')}${block(3000)}`), { onContext: drop });
      expect(topLeft(join(runDir, result.page.screenshotFull as string))).toEqual(RED);
      expect(topLeft(join(runDir, 'screenshots/test@1440-part1.png'))).toEqual(RED);
      expect(result.warnings).toEqual([]);
    });

    it('stays out of the pictures when the page hides it with the same property', async () => {
      const { result, runDir } = await pass(page(`${block(5600)}<section style="content-visibility:hidden;height:200px">${box('')}</section>${block(3000)}`));
      expect(leftAt(join(runDir, result.page.screenshotFull as string), 5700)).toEqual(WHITE);
    });

    it('stays blank in the pictures when the page never shows it', async () => {
      const { result, runDir } = await pass(page(`${block(5600)}${box('never')}${block(200)}`, '.never{opacity:0}'));
      expect(leftAt(join(runDir, result.page.screenshotFull as string), 5700)).toEqual(WHITE);
      expect(topLeft(join(runDir, 'screenshots/test@1440-part5.png'))).toEqual(WHITE);
    });

    it('is waited for after the way back to the top too', async () => {
      // a header that is see-through while the page is scrolled and fades back in at the top
      const header = `<div id="head" style="height:200px;background:#f00;transition:opacity 1.5s linear"></div>${block(3000)}<script>addEventListener('scroll', () => { document.getElementById('head').style.opacity = scrollY > 0 ? '0' : '1'; })</script>`;
      const { result, runDir } = await pass(page(header));
      expect(topLeft(join(runDir, result.page.screenshotFull as string))).toEqual(RED);
    });

    it('leaves the picture of the first screen as a visitor first sees it', async () => {
      const style = '.late{animation:show 2s linear both}@keyframes show{from{opacity:0}to{opacity:1}}';
      const { result, runDir } = await pass(page(`${box('late')}${block(2000)}`, style));
      expect(topLeft(join(runDir, result.page.screenshot as string))).not.toEqual(RED);
      expect(topLeft(join(runDir, result.page.screenshotFull as string))).toEqual(RED);
    });

    // The page turns red 1.5 s after it last scrolled. A pass that waits for one of these animations takes its pictures
    // only when its 3 s are up, which is more than 2 s after the last scroll.
    const RED_SOON = `<script>let t; addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => document.querySelectorAll('div').forEach((d) => (d.style.background = '#f00')), 1500); })</script>`;
    it.each<[string, string, string?]>([
      ['never ends', '.spin{animation:turn 1s linear infinite}@keyframes turn{to{transform:rotate(1turn)}}'],
      ['cannot end in the time there is', '.spin{animation:turn 60s linear}@keyframes turn{to{transform:rotate(1turn)}}'],
      ['stands still at a rate of 0', '.spin{animation:turn 1s linear}@keyframes turn{to{transform:rotate(1turn)}}', '<script>document.getAnimations().forEach((a) => { a.currentTime = 500; a.playbackRate = 0; })</script>'],
      ['is paused', '.spin{animation:turn 1s linear paused}@keyframes turn{to{transform:rotate(1turn)}}'],
    ])('waits for no animation that %s', async (_name, style, script = '') => {
      const { result, runDir } = await pass(page(`${block(3000)}<div class="spin" style="width:10px;height:10px"></div>${script}${RED_SOON}`, style));
      expect(topLeft(join(runDir, 'screenshots/test@1440-part1.png'))).toEqual(WHITE);
      expect(result.warnings).toEqual([]);
    });

    it('stops waiting when its time is up for a page that starts one animation after another', async () => {
      const restless = `${block(3000)}<div id="d" style="width:10px;height:10px"></div><script>setInterval(() => document.getElementById('d').animate([{ opacity: 0 }, { opacity: 1 }], 500), 100)</script>`;
      const { result } = await pass(page(restless));
      expect(result.page.screenshotFull).toBeDefined();
      expect(result.page.screenshotParts).toHaveLength(3);
      expect(result.warnings).toEqual([]);
    });

    // the checks have their numbers before the page is scrolled for its pictures
    it('gives the checks the page as it was before the scroll', async () => {
      let atCollect: unknown;
      const plugin: CheckPlugin = {
        id: 'vitals',
        listener: false,
        create: () => ({
          setup: async () => {},
          collect: async (p) => void (atCollect = await p.evaluate(() => (window as unknown as { scrolls: number }).scrolls)),
          evaluate: async () => [],
        }),
      };
      const counting = `${block(3000)}<script>window.scrolls = 0; addEventListener('scroll', () => (window.scrolls += 1))</script>`;
      const { result } = await pass(page(counting), { checks: [plugin] });
      expect(atCollect).toBe(0);
      expect(result.page.screenshotParts).toHaveLength(3);
    });
  });

  it('keeps screenshotParts when a report is read back', () => {
    const parsed = ReportSchema.shape.pages.element.parse({
      route: '/page', url: 'http://127.0.0.1/page', viewport: 1440, kind: 'page', status: 200, durationMs: 1, metrics: {},
      screenshotParts: ['screenshots/test@1440-part1.png'],
    });
    expect(parsed.screenshotParts).toEqual(['screenshots/test@1440-part1.png']);
  });
});
