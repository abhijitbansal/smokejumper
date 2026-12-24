import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FlowResult } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executor, spec } from './flow-executor-harness';

const page = (body: string) => respond.html(`<!doctype html><html lang="en"><title>p</title><body><main>${body}</main></body></html>`);

/** How an expectation reads the address a real click ends on: a static server's file names and the `#part` (D459). */
describe('a URL expectation against the address of a real page', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      routes: {
        '/start': page(
          '<a href="/guide/quick-start.html">Read the guide</a> <a href="/sponsor/">Sponsor us</a> <a href="/app/#/cart">Open the cart</a> ' +
            '<a href="/callback#access_token=madeup0123456789abcdef">Finish</a>',
        ),
        '/guide/quick-start.html': page('<h1>Quick start</h1>'),
        '/sponsor/': page('<a href="#tiers">See the tiers</a><h2 id="tiers">Tiers</h2>'),
        '/app/': page('<h1>Cart</h1>'),
        '/callback': page('<h1>Signed in</h1>'),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  async function run(start: string, step: string, expectation: string): Promise<FlowResult> {
    const s = spec(start, `  - id: nav\n    steps:\n      - ${step}\n    expect: '${expectation}'\n`);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await blockNonLoopback(context);
      const tab = await context.newPage();
      await tab.goto(`${server.url}/${start}`);
      return await executor(await makeTempDir('sj-flow-'), null).run(tab, { spec: s, flow: s.frontmatter.flows[0]!, baseURL: server.url, setPhase: () => {}, runDir: '/unused' });
    } finally {
      await context.close();
    }
  }

  it.each<[string, string, string, string]>([
    ['a page served as its .html file', 'start', 'Click Read the guide', 'URL contains /guide/quick-start'],
    ['a click that only moves to a #part', 'sponsor/', 'Click See the tiers', 'URL contains /sponsor/#tiers'],
    ['a hash route', 'start', 'Click Open the cart', 'goes to /app/#/cart'],
  ])('holds for %s', async (_what, start, step, expectation) => {
    const result = await run(start, step, expectation);
    expect(result.expect).toEqual({ text: expectation, status: 'passed' });
  });

  it('names the whole address, hash included, when a #part is not the one expected', async () => {
    const result = await run('sponsor/', 'Click See the tiers', 'URL contains /sponsor/#plans');
    expect(result.status).toBe('failed');
    expect(result.expect?.error).toBe('the URL /sponsor/#tiers does not match "/sponsor/#plans"');
  });

  it('masks a token in the hash of the address it names', async () => {
    const result = await run('start', 'Click Finish', 'URL contains /orders');
    expect(result.expect?.error).toBe('the URL /callback#access_token=REDACTED does not match "/orders"');
    expect(JSON.stringify(result)).not.toContain('madeup0123456789abcdef');
  });
});
