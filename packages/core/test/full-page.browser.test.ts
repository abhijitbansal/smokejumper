import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { FULL_PAGE_MAX_HEIGHT, runPagePass, type LinkStatusCache, type PagePassInput, type PagePassResult, type RequestLogEntry } from '../src/index';

const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };

const html = (body: string): string =>
  `<!doctype html><html lang="en"><head><title>t</title><style>body{margin:0}</style></head><body>${body}</body></html>`;

/** A 1x1 transparent GIF: any image answers the lazy `<img>` so the request finishes. */
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const gif: RouteHandler = (_req, res) => {
  res.writeHead(200, { 'content-type': 'image/gif' });
  res.end(PIXEL);
};

/** PNG width and height are the big-endian uint32 at byte offsets 16 and 20. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('full-page screenshots', () => {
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
  }

  /** One page pass of `/page` at 1440 px on its own loopback server; the server is closed when the pass ends. */
  async function pass(routes: Record<string, RouteHandler>, over: Partial<PagePassInput> = {}): Promise<Pass> {
    const server = await startServer({ routes });
    try {
      const runDir = await makeTempDir('sj-full-');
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
        onContext: blockNonLoopback,
        timeouts: { networkIdleMs: 2000, settleMs: 100 },
        ...over,
      });
      const log = JSON.parse(readFileSync(join(runDir, 'requests/test@1440.json'), 'utf8')) as RequestLogEntry[];
      return { result, runDir, server, log };
    } finally {
      await server.close();
    }
  }

  it('saves <key>-full.png clipped at 12,000 px for a 15,000 px page', async () => {
    const { result, runDir } = await pass({ '/page': respond.html(html('<div style="height:15000px"></div>')) }, { fullPage: true });
    expect(FULL_PAGE_MAX_HEIGHT).toBe(12_000);
    expect(result.page.screenshotFull).toBe('screenshots/test@1440-full.png');
    expect(pngSize(join(runDir, 'screenshots/test@1440-full.png'))).toEqual({ width: 1440, height: 12_000 });
    expect(result.warnings).toEqual([]);
    expect(result.page.incomplete).toBeUndefined();
  });

  it('keeps the whole page when it is exactly 12,000 px tall', async () => {
    const { result, runDir } = await pass({ '/page': respond.html(html('<div style="height:12000px"></div>')) }, { fullPage: true });
    expect(pngSize(join(runDir, result.page.screenshotFull as string))).toEqual({ width: 1440, height: 12_000 });
    expect(result.warnings).toEqual([]);
  });

  it('a page shorter than the viewport gives a viewport-high image', async () => {
    const { result, runDir } = await pass({ '/page': respond.html(html('<p>one line</p>')) }, { fullPage: true });
    expect(pngSize(join(runDir, 'screenshots/test@1440-full.png'))).toEqual({ width: 1440, height: 900 });
    expect(result.warnings).toEqual([]);
  });

  it('takes none when fullPage is absent', async () => {
    const { result, runDir } = await pass({ '/page': respond.html(html('<p>one line</p>')) });
    expect(result.page.screenshot).toBe('screenshots/test@1440.png');
    expect(existsSync(join(runDir, 'screenshots/test@1440.png'))).toBe(true);
    expect(existsSync(join(runDir, 'screenshots/test@1440-full.png'))).toBe(false);
    expect(result.page.screenshotFull).toBeUndefined();
    expect(result.warnings).toEqual([]);
  });

  it('takes none for a page that did not load', async () => {
    const closed = await startServer({});
    const deadUrl = `${closed.url}/page`;
    await closed.close();
    const { result, runDir } = await pass({}, { fullPage: true, url: deadUrl, timeouts: { navigationMs: 2000, networkIdleMs: 500, settleMs: 50 } });
    expect(result.warnings.some((w) => w.startsWith(`navigation failed for ${deadUrl}`))).toBe(true);
    expect(existsSync(join(runDir, 'screenshots/test@1440-full.png'))).toBe(false);
    expect(result.page.screenshotFull).toBeUndefined();
  });

  it('the request log holds nothing the capture caused', async () => {
    const { result, runDir, log } = await pass(
      {
        '/page': respond.html(html('<div style="height:6000px"></div><img loading="lazy" src="/late.bmp" width="10" height="10">')),
        '/late.bmp': gif,
      },
      { fullPage: true },
    );
    expect(existsSync(join(runDir, 'screenshots/test@1440-full.png'))).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(log.some((e) => e.url.endsWith('/page'))).toBe(true);
    expect(log.some((e) => e.url.includes('/late.bmp'))).toBe(false);
    // Chromium's beyond-viewport capture does not start this lazy load (measured), so the next test makes the capture cause a request.
  });

  it('the request log stays frozen when a request starts while the full-page capture runs', async () => {
    // The wrapped screenshot loads an image, and waits for it, just before every full-page capture: what a capture
    // that resized the viewport would do to a lazy image, made deterministic.
    const loadImageBeforeFullPageCapture: PagePassInput['onContext'] = async (context) => {
      await blockNonLoopback(context);
      context.on('page', (p) => {
        const original = p.screenshot.bind(p);
        (p as { screenshot: typeof p.screenshot }).screenshot = async (options) => {
          if (options?.fullPage === true) {
            await p.evaluate(
              () =>
                new Promise<void>((done) => {
                  const img = new Image();
                  img.onload = img.onerror = () => done();
                  img.src = '/caused-by-capture.gif';
                  document.body.append(img);
                }),
            );
          }
          return original(options);
        };
      });
    };
    const { result, server, log } = await pass(
      {
        '/page': respond.html(html('<img src="/before-capture.gif" width="10" height="10"><div style="height:2000px"></div>')),
        '/before-capture.gif': gif,
        '/caused-by-capture.gif': gif,
      },
      { fullPage: true, onContext: loadImageBeforeFullPageCapture },
    );
    expect(result.warnings).toEqual([]);
    expect(result.page.screenshotFull).toBe('screenshots/test@1440-full.png');
    // positive control: the request did happen, and the log shows the one made before the capture
    expect(server.requests.some((r) => r.url === '/caused-by-capture.gif')).toBe(true);
    expect(log.map((e) => e.url.replace(/^http:\/\/[^/]+/, ''))).toEqual(['/page', '/before-capture.gif']);
    expect(log.find((e) => e.url.endsWith('/before-capture.gif'))).toMatchObject({ status: 200, resourceType: 'image' });
  });
});
