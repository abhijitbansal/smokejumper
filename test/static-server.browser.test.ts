import type { Browser, BrowserContext, Response } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from './helpers/browser';
import { frontHttps } from './helpers/https-front';
import { respond, startServer, type RouteHandler, type TestServer } from './helpers/static-server';

const PAGE = '<!doctype html><html lang="en"><head><title>t</title></head><body><script src="/a.js"></script></body></html>';
const NAMES = ['content-security-policy', 'x-content-type-options', 'referrer-policy'] as const;
const SENT = {
  'content-security-policy': "frame-ancestors 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};
const OWN_POLICY = "default-src 'self'";

const ownPolicy: RouteHandler = (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': OWN_POLICY });
  res.end(PAGE);
};
const routes = { '/': respond.html(PAGE), '/own': ownPolicy, '/a.js': respond.text(200, '/* a */', 'text/javascript') };

const securityHeaders = (response: Response): Record<string, string> => {
  const headers = response.headers();
  return Object.fromEntries(NAMES.flatMap((name) => (headers[name] === undefined ? [] : [[name, headers[name]]])));
};

describe('the loopback test server and document headers', () => {
  let browser: Browser;
  let server: TestServer;
  let bare: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ routes });
    bare = await startServer({ routes, documentHeaders: false });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
    await bare.close();
  });

  /** Opens `url` and returns the security headers of the document and of its script. */
  async function open(url: string, front?: number): Promise<{ document: Record<string, string>; script: Record<string, string> }> {
    const context: BrowserContext = await browser.newContext();
    try {
      await blockNonLoopback(context);
      if (front !== undefined) await frontHttps(context, front);
      const page = await context.newPage();
      const script = page.waitForResponse((r) => r.url().endsWith('/a.js'));
      const document = await page.goto(url);
      return { document: securityHeaders(document as Response), script: securityHeaders(await script) };
    } finally {
      await context.close();
    }
  }

  it('sends the three headers with a document, and none with a script of it', async () => {
    expect(await open(`${server.url}/`)).toEqual({ document: SENT, script: {} });
  });

  it('sends none when the server was started with documentHeaders: false', async () => {
    expect(await open(`${bare.url}/`)).toEqual({ document: {}, script: {} });
  });

  it('lets a handler replace one of them', async () => {
    expect((await open(`${server.url}/own`)).document).toEqual({ ...SENT, 'content-security-policy': OWN_POLICY });
  });

  it('sends them with a document that frontHttps serves as https', async () => {
    expect((await open(`https://localhost:${server.port}/`, server.port)).document).toEqual(SENT);
  });
});
