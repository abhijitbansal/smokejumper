/** What a run keeps of the site it looked at (D543): its icon as a picture the tool drew, its title and its tagline. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { runPagePass, type PagePassInput } from '../src/index';
import { createInput, stubCheck } from './page-pass-harness';

/** One grey pixel. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AwAAzgDN1GaQsAAAAABJRU5ErkJggg==', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0a0"/></svg>';
const head = (links: string, rest = ''): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Acme  Shop</title><meta name="description" content="Tools for &lt;b&gt;small&lt;/b&gt; teams.">${links}${rest}</head><body><main><h1>Hi</h1></main></body></html>`;
const svg = (body = SVG): RouteHandler => respond.text(200, body, 'image/svg+xml');

describe('the site mark of a page pass', () => {
  let browser: Browser;
  let base: TestServer;
  let runDir = '';
  beforeAll(async () => {
    browser = await connectBrowser();
    base = await startServer({ routes: {} });
  });
  afterAll(async () => {
    await browser.close();
    await base.close();
  });
  const input = createInput(() => ({ browser, server: base }), (dir) => {
    runDir = dir;
  });

  async function pass(routes: Record<string, RouteHandler>, over: Partial<PagePassInput> = {}) {
    const server = await startServer({ routes });
    try {
      const result = await runPagePass(await input({ url: `${server.url}/`, route: '/', key: 'index@1440', checks: [stubCheck({})], readAppVersion: true, ...over }));
      const icon = join(runDir, 'screenshots/site-icon.png');
      return { result, asked: server.requests, icon: existsSync(icon) ? readFileSync(icon) : undefined };
    } finally {
      await server.close();
    }
  }

  /** The colour in the middle of a picture. */
  async function middle(png: Buffer): Promise<number[]> {
    const page = await browser.newPage();
    try {
      return await page.evaluate(async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
        const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
        pen.drawImage(image, 0, 0);
        return [image.width, image.height, ...pen.getImageData(image.width / 2, image.height / 2, 1, 1).data];
      }, `data:image/png;base64,${png.toString('base64')}`);
    } finally {
      await page.close();
    }
  }

  it('draws the icon of the site as a 64 px picture and keeps the title and the tagline as text', async () => {
    const { result, icon } = await pass({ '/': respond.html(head('<link rel="icon" href="/fav.svg">')), '/fav.svg': svg() });
    expect(result.site).toEqual({ title: 'Acme Shop', tagline: 'Tools for <b>small</b> teams.', icon: 'screenshots/site-icon.png' });
    expect(await middle(icon as Buffer)).toEqual([64, 64, 0, 170, 0, 255]);
    expect(result.warnings).toEqual([]);
  });

  it('asks once, after the page was checked: the icon is not in the request log', async () => {
    const { result, asked } = await pass({ '/': respond.html(head('<link rel="icon" href="/fav.svg">')), '/fav.svg': svg() });
    expect(asked.filter((r) => r.url === '/fav.svg')).toHaveLength(1);
    const log = readFileSync(join(runDir, result.page.requestLog as string), 'utf8');
    expect(log).not.toContain('fav.svg');
  });

  it('runs no script of an SVG and lets it load nothing', async () => {
    const other = await startServer({ routes: { '/x.png': respond.status(200) } });
    try {
      const hostile = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="fetch('${other.url}/x.png')"><script>fetch('${other.url}/x.png')</script><image href="${other.url}/x.png" width="10" height="10"/><rect width="10" height="10" fill="#0a0"/></svg>`;
      const { icon } = await pass({ '/': respond.html(head('<link rel="icon" href="/fav.svg">')), '/fav.svg': svg(hostile) });
      expect((await middle(icon as Buffer)).slice(2)).toEqual([0, 170, 0, 255]); // control: it was drawn
      expect(other.requests).toEqual([]);
    } finally {
      await other.close();
    }
  });

  it('asks no other host: not for an icon the page names there, and not after a redirect', async () => {
    const other = await startServer({ routes: { '/fav.svg': svg() } });
    try {
      const named = await pass({ '/': respond.html(head(`<link rel="icon" href="${other.url}/fav.svg">`)) });
      expect(named.asked.map((r) => r.url)).toContain('/favicon.ico'); // control: its own host was asked
      const moved = await pass({ '/': respond.html(head('<link rel="icon" href="/fav.svg">')), '/fav.svg': respond.redirect(`${other.url}/fav.svg`) });
      expect(moved.asked.map((r) => r.url)).toContain('/fav.svg');
      for (const { result, icon } of [named, moved]) {
        expect(result.site).toEqual({ title: 'Acme Shop', tagline: 'Tools for <b>small</b> teams.' });
        expect(icon).toBeUndefined();
      }
      expect(other.requests).toEqual([]);
    } finally {
      await other.close();
    }
  });

  it('sends the access headers of the config to the site, and no cookie', async () => {
    const { asked } = await pass(
      { '/': respond.cookie('sid', 's3cret', respond.html(head('<link rel="icon" href="/fav.svg">'))), '/fav.svg': svg() },
      { http: { headers: { 'x-bypass': 'abc' } } },
    );
    const request = asked.find((r) => r.url === '/fav.svg');
    expect(request?.headers['x-bypass']).toBe('abc');
    expect(request?.headers.cookie).toBeUndefined();
  });

  it.each([
    ['a page in its place', respond.html('<!doctype html><title>404</title><svg></svg>')],
    ['a missing file', respond.status(404)],
    ['a broken picture', respond.text(200, '\u0089PNG no', 'image/png')],
    ['an SVG that is none', svg('<svg><oops')],
    ['a picture of more than 1 MB', svg(`${SVG}<!--${'x'.repeat(1_100_000)}-->`)],
    ['a packed answer, whose size is not known before it is unpacked', (_req, res) => void res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(SVG))],
    ['a picture that shows nothing', svg('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')],
  ] satisfies Array<[string, RouteHandler]>)('keeps the words and has no icon for %s, with no warning', async (_what, handler) => {
    const { result, icon } = await pass({ '/': respond.html(head('<link rel="icon" href="/fav.svg">')), '/fav.svg': handler });
    expect(result.site).toEqual({ title: 'Acme Shop', tagline: 'Tools for <b>small</b> teams.' });
    expect(icon).toBeUndefined();
    expect(result.warnings).toEqual([]);
  });

  it('gives up on an icon that does not come, and the pass goes on', async () => {
    const { result } = await pass({ '/': respond.html(head('<link rel="icon" href="/fav.svg">')), '/fav.svg': () => undefined }, { timeouts: { networkIdleMs: 1500, settleMs: 50, iconMs: 300 } });
    expect(result.site).toEqual({ title: 'Acme Shop', tagline: 'Tools for <b>small</b> teams.' });
    expect(result.warnings).toEqual([]);
  });

  it('asks no address that an entry of `crawl.excludeQuery` names, and reads one relative to the base of the page', async () => {
    const acts = await pass({ '/': respond.html(head('<link rel="icon" href="/?action=delete">')) }, { excludeQuery: ['action'] });
    expect(acts.asked.map((r) => r.url)).toEqual(['/', '/favicon.ico']);
    const based = await pass({ '/': respond.html(head('<base href="/static/"><link rel="icon" href="fav.svg">')), '/static/fav.svg': svg() });
    expect(based.result.site?.icon).toBe('screenshots/site-icon.png');
  });

  it('does not wait for a server that changes the protocol', async () => {
    const started = Date.now();
    const { result } = await pass({ '/': respond.html(head('<link rel="icon" href="/fav.svg">')), '/fav.svg': (_req, res) => void res.socket?.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n') }, { timeouts: { networkIdleMs: 1500, settleMs: 50, iconMs: 20_000 } });
    expect(result.site?.icon).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(18_000);
  });

  it('takes the usual address, a PNG and an icon inside the page', async () => {
    const usual = await pass({ '/': respond.html(head('')), '/favicon.ico': (_req, res) => void res.end(PNG) });
    expect(usual.result.site?.icon).toBe('screenshots/site-icon.png');
    const inside = await pass({ '/': respond.html(head(`<link rel="shortcut icon" href="data:image/svg+xml,${encodeURIComponent(SVG)}">`)) });
    expect((await middle(inside.icon as Buffer)).slice(2)).toEqual([0, 170, 0, 255]);
    expect(inside.asked.map((r) => r.url)).toEqual(['/']);
  });

  it('is read only by the pass that is asked to, and has no key for what the page does not say', async () => {
    const routes = { '/': respond.html('<!doctype html><html lang="en"><body><main><h1>Hi</h1></main></body></html>') };
    expect((await pass(routes)).result.site).toBeUndefined();
    const off = await pass({ '/': respond.html(head('<link rel="icon" href="/fav.svg">')), '/fav.svg': svg() }, { readAppVersion: false });
    expect(off.result.site).toBeUndefined();
    expect(off.asked.map((r) => r.url)).toEqual(['/']);
  });
});
