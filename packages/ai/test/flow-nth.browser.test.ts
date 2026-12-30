// A step that names a link or button which stands several times says which it means with `(nth 2)`; without it the reason
// says how to write that, and the journey is not reported as one that only lacks a model. Links that a client router
// handles, to one address, are one choice.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executor, spec } from './flow-executor-harness';

const page = (body: string) => respond.html(`<!doctype html><html lang="en"><head><title>t</title></head><body><main>${body}</main></body></html>`);
/** A button that says which it is when pressed. */
const button = (which: string, name = 'Start'): string => `<button onclick="fetch('/pressed/${which}')">${name}</button>`;
/** A router's own listener: it stops the browser's move and makes it itself. */
const ROUTER = `<script>for (const a of document.querySelectorAll('a')) a.addEventListener('click', (e) => { e.preventDefault(); history.pushState({}, '', a.getAttribute('href')); fetch('/routed' + a.getAttribute('href')); });</script>`;
const twins = (first: string, second = first): string => `<header><a href="/docs" ${first}>Docs</a></header><footer><a href="/docs" ${second}>Docs</a></footer>`;
const GO = 'onclick="event.preventDefault(); history.pushState({}, \'\', this.getAttribute(\'href\'))"';

const PAGES: Record<string, string> = {
  '/three': `${button('one')}${button('two')}${button('three')}`,
  '/mixed': `${button('one')}<a href="/docs">Start</a>${button('three')}`,
  '/whole': `${button('longer', 'Start now')}${button('one')}${button('two')}`,
  '/one': button('one'),
  '/listener': `${twins('')}${ROUTER}`,
  '/inline': twins(GO),
  '/inline-differs': twins(GO, 'onclick="event.preventDefault()"'),
  '/inline-one': twins(GO, ''),
  '/docs': '<h1>Docs</h1>',
  '/fields': ['one', 'two']
    .map((which) => `<label>Date <input oninput="fetch('/pressed/${which}?' + this.value)"></label><label>Color <select onchange="fetch('/pressed/${which}?' + this.value)"><option>Blue</option><option>Red</option></select></label><label><input type="checkbox" onchange="fetch('/pressed/${which}?' + this.checked)">Agree</label>`)
    .join(''),
};

describe('a step that names one of several', () => {
  let server: TestServer;
  let browser: Browser;

  beforeAll(async () => {
    server = await startServer({
      routes: {
        ...Object.fromEntries(Object.entries(PAGES).map(([path, body]) => [path, page(body)])),
        ...Object.fromEntries(['one', 'two', 'three', 'longer'].map((which) => [`/pressed/${which}`, respond.json(200, {})])),
        '/routed/docs': respond.json(200, {}),
      },
    });
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });
  beforeEach(() => {
    server.requests.length = 0;
  });

  async function run(url: string, step: string, cacheDir?: string) {
    const context = await browser.newContext();
    try {
      await blockNonLoopback(context);
      const flow = spec(url.slice(1), `  - id: f\n    steps: ['${step.replace(/'/g, "''")}']\n`);
      const dir = cacheDir ?? (await makeTempDir('sj-nth-'));
      const result = await executor(dir, null).run(await context.newPage(), { spec: flow, flow: flow.frontmatter.flows[0]!, baseURL: server.url, setPhase: () => undefined, runDir: '/unused' });
      return { result, dir };
    } finally {
      await context.close();
    }
  }
  const pressed = (): string[] => server.requests.map((r) => r.url).filter((u) => u.startsWith('/pressed/'));

  it.each([
    ['the second of three buttons', '/three', 'Click "Start" (nth 2)', '/pressed/two'],
    ['the third, unquoted, with a period', '/three', 'Click the Start button (nth 3).', '/pressed/three'],
    ['the first', '/three', 'Click "Start" (nth 1)', '/pressed/one'],
    ['the third in page order, a link among the buttons', '/mixed', 'Click "Start" (nth 3)', '/pressed/three'],
    ['the second of the whole names, not counting a longer one', '/whole', 'Click "Start" (nth 2)', '/pressed/two'],
  ])('presses %s, and does so again from the cache', async (_what, url, step, expected) => {
    const first = await run(url, step);
    expect(first.result.steps).toMatchObject([{ status: 'passed', resolvedBy: 'rules' }]);
    expect(pressed()).toEqual([expected]);
    server.requests.length = 0;
    const again = await run(url, step, first.dir);
    expect(again.result.steps).toMatchObject([{ status: 'passed', resolvedBy: 'cache' }]);
    expect(pressed()).toEqual([expected]);
  });

  it.each([
    ['fills', 'Fill "Date" with "2027-01-02" (nth 2)', '/pressed/two?2027-01-02'],
    ['chooses in', 'Select "Red" from "Color" (nth 2)', '/pressed/two?Red'],
    ['ticks', 'Check "Agree" (nth 2)', '/pressed/two?true'],
  ])('%s the second of two fields of one name', async (_what, step, expected) => {
    const { result } = await run('/fields', step);
    expect(result.steps).toMatchObject([{ status: 'passed', resolvedBy: 'rules' }]);
    expect(pressed()).toEqual([expected]);
  });

  it.each([
    ['Fill "Date" with "2027-01-02"', 'Date'],
    ['Select "Red" from "Color".', 'Color'],
    ['Check "Agree"', 'Agree'],
    ['Uncheck the Agree checkbox', 'Agree'],
  ])('says how to write which one for %s too', async (step, name) => {
    const { result } = await run('/fields', step);
    const tail = `; to say which one, end the step with (nth N), 1 being the first in page order, as in: ${step.replace(/\.$/, '')} (nth 2)`;
    expect(result.steps).toMatchObject([{ status: 'skipped-no-model', cause: 'ambiguous', reason: expect.stringMatching(new RegExp(`^"${name}" matches 2 visible elements`)) }]);
    expect(result.steps[0]?.reason?.endsWith(tail), result.steps[0]?.reason).toBe(true);
    expect(pressed()).toEqual([]);
  });

  it('presses nothing when there are not that many, and says how many there are', async () => {
    const { result } = await run('/three', 'Click "Start" (nth 4)');
    expect(result.steps).toMatchObject([{ status: 'skipped-no-model', reason: '"Start" matches 3 visible elements, so there is no (nth 4)' }]);
    expect(result.steps[0]).not.toHaveProperty('cause');
    expect(pressed()).toEqual([]);
  });

  it('says without it how to write which one, and that the name is the cause', async () => {
    const { result } = await run('/three', 'Click "Start".');
    expect(result.steps).toMatchObject([
      {
        status: 'skipped-no-model',
        cause: 'ambiguous',
        reason: '"Start" matches 3 visible elements (button "Start", button "Start", button "Start"); to say which one, end the step with (nth N), 1 being the first in page order, as in: Click "Start" (nth 2)',
      },
    ]);
  });

  it('gives no cause to a step that no element answers', async () => {
    const { result } = await run('/one', 'Click "Missing"');
    expect(result.steps).toMatchObject([{ status: 'skipped-no-model' }]);
    expect(result.steps[0]).not.toHaveProperty('cause');
  });

  it.each([
    ['a listener that a script added', '/listener'],
    ['the same onclick on each', '/inline'],
  ])('takes the first of two links to one address that a router handles with %s', async (_what, url) => {
    const { result } = await run(url, 'Click "Docs"');
    expect(result.steps).toMatchObject([{ status: 'passed', resolvedBy: 'rules' }]);
  });

  it.each([
    ['another onclick', '/inline-differs'],
    ['no onclick', '/inline-one'],
  ])('takes none of two links of one address when one has %s than the other', async (_what, url) => {
    const { result } = await run(url, 'Click "Docs"');
    expect(result.steps).toMatchObject([{ status: 'skipped-no-model', cause: 'ambiguous', reason: expect.stringContaining('they are not all plain links') }]);
  });
});
