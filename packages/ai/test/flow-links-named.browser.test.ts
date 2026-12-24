// Two links of one name and one address are one choice when a `title` or an `aria-label` only repeats that name. An
// attribute that says something else still tells them apart.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser, blockNonLoopback } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executor, spec } from './flow-executor-harness';

const page = (body: string) => respond.html(`<!doctype html><html lang="en"><head><title>t</title></head><body><main>${body}</main></body></html>`);
const link = (attributes: string, inside: string): string => `<a href="/reference" ${attributes}>${inside}</a>`;
// sized, so that a link with nothing but the picture in it can be seen
const PICTURE = '<img alt="" src="data:," width="20" height="20">';

const ONE: [what: string, html: string][] = [
  ['one has a title that says its words again', `${link('title="Open"', 'Open')}${link('', 'Open')}`],
  ['one has a title that says them in other case and spacing', `${link('title=" OPEN "', 'Open')}${link('', 'Open')}`],
  ['one has an aria-label that says its words again', `${link('aria-label="Open"', 'Open')}${link('', 'Open')}`],
  ['one has both', `${link('aria-label="Open" title="Open"', 'Open')}${link('', 'Open')}`],
  ['one is a picture that only its title names', `${link('title="Open"', PICTURE)}${link('', 'Open')}`],
  ['one is a picture that only its aria-label names', `${link('aria-label="Open"', PICTURE)}${link('', 'Open')}`],
];

const OPEN: [what: string, html: string][] = [
  ['one has a title that says something else', `${link('title="Open Ann"', 'Open')}${link('', 'Open')}`],
  ['one has an aria-label that says more than its words', `${link('aria-label="Open Ann"', 'Open')}${link('', 'Open Ann')}`],
  ['a title names a picture, and the other link has another name', `${link('title="Open Ann"', PICTURE)}${link('', 'Open all')}`],
  ['an aria-label names a picture, and the other link has another name', `${link('aria-label="Open Ann"', PICTURE)}${link('', 'Open all')}`],
  ['the pictures in them are labelled each in its own words', `${link('', '<svg aria-label="Open Ann" width="20" height="20"></svg>')}${link('', '<svg aria-label="Open Bob" width="20" height="20"></svg>')}`],
  ['each has a title that says its own words again',`${link('title="Open Ann"', 'Open Ann')}${link('title="Open Bob"', 'Open Bob')}`],
];

describe('two links of one name and one address, one of them with an attribute that names it', () => {
  let server: TestServer;
  let browser: Browser;

  beforeAll(async () => {
    server = await startServer({
      routes: {
        ...Object.fromEntries([...ONE, ...OPEN].map(([, html], i) => [`/links-${i}`, page(html)])),
        '/reference': page('<h1>Reference</h1>'),
      },
    });
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  async function run(number: number) {
    const context = await browser.newContext();
    try {
      await blockNonLoopback(context);
      const flow = spec(`links-${number}`, `  - id: f\n    steps: ['Click "Open"']\n    expect: 'URL contains /reference'\n`);
      return await executor(await makeTempDir('sj-links-'), null).run(await context.newPage(), {
        spec: flow,
        flow: flow.frontmatter.flows[0]!,
        baseURL: server.url,
        setPhase: () => undefined,
        runDir: '/unused',
      });
    } finally {
      await context.close();
    }
  }

  it.each(ONE.map(([what], i) => [what, i]))('takes the first when %s', async (_what, number) => {
    const result = await run(number as number);
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
  });

  it.each(OPEN.map(([what], i) => [what, ONE.length + i]))('takes none when %s', async (_what, number) => {
    const result = await run(number as number);
    expect(result.steps).toMatchObject([{ status: 'skipped-no-model', reason: expect.stringContaining('they are not all plain links') }]);
  });
});
