// `Select <option>` with no list named: the one visible list that has an option of exactly that text is the target.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser, blockNonLoopback } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executor, spec } from './flow-executor-harness';

const page = (body: string) => respond.html(`<!doctype html><html lang="en"><head><title>t</title></head><body><main>${body}</main><p id="out"></p></body></html>`);
/** A list that writes what was chosen from it. */
const list = (name: string, options: string[], attributes = ''): string =>
  `<label>${name} <select ${attributes} onchange="document.querySelector('#out').textContent = '${name}: ' + this.options[this.selectedIndex].text"><option>Choose</option>${options.map((option) => `<option>${option}</option>`).join('')}</select></label>`;
/** The same, of options that are sent as something other than they say. */
const valued = (name: string, options: Array<[value: string, text: string]>): string =>
  list(name, options.map(([, text]) => text)).replaceAll(/<option>(?!Choose)([^<]*)/g, (_all, text: string) => `<option value="${options.find((o) => o[1] === text)![0]}">${text}`);

const PAGES = {
  '/one': page(list('Sort', ['Price Low-High', 'Newest']) + list('Size', ['Small', 'Large'])),
  '/quoted-option': page(list('Pan', ['10" pan', '12" pan'])),
  '/beside-radio': page(`<label><input type="radio" name="s">Extra Large</label>${list('Size', ['Small', 'Large'])}`),
  '/two': page(list('Sort', ['Price Low-High']) + list('Order', ['Price Low-High'])),
  '/hidden': page(list('Sort', ['Price Low-High'], 'style="display: none"')),
  '/longer': page(list('Sort', ['Price Low-High, newest first'])),
  // the value of one option is the text of another
  '/numbers': page(valued('Rows', [['2', '1'], ['3', '2']])),
  '/words': page(valued('Ship', [['Standard', 'Express'], ['x', 'Standard']])),
  '/values': page(valued('Size', [['s', 'Small'], ['l', 'Large']])),
  '/late-numbers': page(`${valued('Rows', [])}<script>setTimeout(() => { document.querySelector('select').innerHTML = '<option value="2">1</option><option value="3">2</option>'; }, 300)</script>`),
  '/redrawn-numbers': page(`<div id="all">${valued('Rows', [])}</div><script>setTimeout(() => { document.querySelector('#all').innerHTML = ${JSON.stringify(valued('Rows', [['2', '1'], ['3', '2']]))}; }, 300)</script>`),
};

describe('Select with no list named', () => {
  let server: TestServer;
  let browser: Browser;

  beforeAll(async () => {
    server = await startServer({ routes: PAGES });
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  async function run(url: string, step: string, expectation?: string) {
    const context = await browser.newContext();
    try {
      await blockNonLoopback(context);
      const flow = spec(url, `  - id: f\n    steps: ['${step}']\n${expectation === undefined ? '' : `    expect: '${expectation}'\n`}`);
      return await executor(await makeTempDir('sj-select-'), null).run(await context.newPage(), {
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

  it.each([
    ['the option is quoted', 'one', 'Select "Price Low-High"', 'Sort: Price Low-High'],
    ['the option is not quoted', 'one', 'Select Large', 'Size: Large'],
    // what is shown is looked for without the quote mark, which the form of `shows` cannot hold
    ['the option holds a quote mark', 'quoted-option', 'Select 12" pan', 'Pan: 12'],
    ['a radio button holds the option in part of its name', 'beside-radio', 'Select Large', 'Size: Large'],
  ])('chooses it in the one list that has it, when %s', async (_what, url, step, chosen) => {
    const result = await run(url, step, `shows "${chosen}"`);
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
  });

  it.each([
    ['of the one list that has it', 'numbers', 'Select "2"', 'Rows: 2'],
    ['of a word', 'words', 'Select "Standard"', 'Ship: Standard'],
    ['of the list the step names', 'numbers', 'Select "2" from Rows', 'Rows: 2'],
    ['of a list that is filled a moment later', 'late-numbers', 'Select "2" from Rows', 'Rows: 2'],
    ['of a list that is drawn anew a moment later', 'redrawn-numbers', 'Select "2" from Rows', 'Rows: 2'],
    ['by its value, when no option says it', 'values', 'Select "l" from Size', 'Size: Large'],
  ])('chooses the option that says the words, not the one whose value they are: %s', async (_what, url, step, chosen) => {
    const result = await run(url, step, `shows "${chosen}"`);
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
  });

  it('fails, and says that the list has no such option, when none says the words', async () => {
    const result = await run('one', 'Select "Huge" from Size');
    expect(result.steps).toMatchObject([{ status: 'failed', error: 'the list has no option "Huge"' }]);
  });

  it('leaves the step open when two lists have the option, and says that there are two', async () => {
    const result = await run('two', 'Select "Price Low-High"');
    expect(result.steps).toMatchObject([{ status: 'skipped-no-model', reason: expect.stringContaining('"Price Low-High" matches 2 visible elements') }]);
  });

  it.each([
    ['the list is not on screen', 'hidden'],
    ['the option only begins with the words', 'longer'],
  ])('takes no list when %s', async (_what, url) => {
    const result = await run(url, 'Select "Price Low-High"');
    expect(result.steps).toMatchObject([{ status: 'skipped-no-model', reason: 'no visible element is named "Price Low-High"' }]);
  });
});
