/**
 * One step, one press. A page can listen on `window` in the capture phase from before anything of the executor's is
 * there (some client-side routers do), and it then hears, and acts on, input that only looks at an element. So each page
 * here records every press it hears, and a step must have made exactly one, or none when it cannot be made.
 */
import type { Browser, BrowserContextOptions } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { silentLogger } from '@smokejumper/core';
import { parseSpec } from '@smokejumper/spec';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { createFlowExecutor } from '../src/index';
import { QUICK } from './flow-executor-harness';

/** Kept in the session storage, so that a second attempt, which loads the page again, adds to it. */
const RECORDER = `for (const type of ['pointerdown', 'mousedown', 'click'])
  window.addEventListener(type, (event) => sessionStorage.setItem('heard', (sessionStorage.getItem('heard') ?? '') + type + ' ' + event.target.id + ';'), true);`;
const page = (body: string) => respond.html(`<!doctype html><html lang="en"><head><title>t</title><script>${RECORDER}</script></head><body><main>${body}</main></body></html>`);
/** The events of one press on the element with this id. */
const press = (id: string): string[] => [`pointerdown ${id}`, `mousedown ${id}`, `click ${id}`];

const BOX = (attributes = ''): string => `<label><input id="c" type="checkbox" ${attributes}>Terms</label>`;
/** A real input of one pixel, whose label is drawn as the control. */
const DRAWN = (attributes = ''): string => `<style>#c { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0) } #l { display: inline-block; padding: 12px 40px }</style>
  <input id="c" type="checkbox" ${attributes}><label id="l" for="c">Gift wrap</label>`;
const COVER = '<div id="cover" style="position: fixed; inset: 0"></div>';

const ROUTES = {
  '/button': page('<button id="b">Next</button>'),
  // a router: it takes the click of a link before the browser does, and draws the next step in its place
  '/one': page(`<a id="next" href="/two">Next</a><script>
    window.moves = 0;
    window.addEventListener('click', (event) => {
      const link = event.target.closest('a');
      if (!link) return;
      event.preventDefault();
      window.moves += 1;
      history.pushState({}, '', link.href);
      document.querySelector('main').innerHTML = '<h1>Step two</h1>';
    }, true);
  </script>`),
  '/unchecked': page(BOX()),
  '/checked': page(BOX('checked')),
  '/drawn': page(DRAWN()),
  '/enabled-later': page('<button id="b" disabled>Next</button><script>setTimeout(() => { document.querySelector("#b").disabled = false; }, 1500)</script>'),
  '/disabled': page('<button id="b" disabled>Next</button>'),
  '/disabled-box': page(BOX('disabled')),
  '/disabled-drawn': page(DRAWN('disabled')),
  '/covered': page(`<button id="b">Next</button>${COVER}`),
  '/covered-box': page(`${BOX()}${COVER}`),
  // what the pointer brings up lies over the element it is on, drawn a moment after the pointer got there, as a tooltip of
  // a framework is
  '/covered-on-hover': page(`<button id="b">Next</button><div id="cover" hidden style="position: fixed; inset: 0"></div>
    <script>document.querySelector('#b').addEventListener('mouseenter', () => { setTimeout(() => { document.querySelector('#cover').hidden = false; }, 0); });</script>`),
  '/chosen-radio': page('<label><input id="c" type="radio" checked>Express</label>'),
  '/checked-disabled': page(BOX('checked disabled')),
  '/unchecked-covered': page(`${BOX()}${COVER}`),
};

const PHONE: BrowserContextOptions = { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true };
const DESKTOP: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };

describe('a step sends one press', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ routes: ROUTES });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  async function run(url: string, step: string, { screen = DESKTOP, actionMs = QUICK.actionMs, expectation = '' } = {}) {
    const spec = parseSpec(
      `---\nroute: /shop\nurl: ${url}\npurpose: p\nflows:\n  - id: f\n    steps: ['${step}']\n${expectation ? `    expect: '${expectation}'\n` : ''}status: approved\n---\n`,
      '/r/specs/shop.md',
      '/r',
    ).spec;
    const context = await browser.newContext(screen);
    try {
      await blockNonLoopback(context);
      const first = await context.newPage();
      const executor = createFlowExecutor({ cacheDir: await makeTempDir('sj-press-'), client: null, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, actionMs } });
      const result = await executor.run(first, { spec, flow: spec.frontmatter.flows[0]!, baseURL: server.url, setPhase: () => undefined, runDir: '/unused' });
      const heard = await first.evaluate(() => (sessionStorage.getItem('heard') ?? '').split(';').filter(Boolean));
      const checked = await first.evaluate(() => document.querySelector('input')?.checked);
      const moves = await first.evaluate(() => (window as unknown as { moves?: number }).moves);
      return { result, heard, checked, moves };
    } finally {
      await context.close();
    }
  }

  it.each([
    ['a desktop', DESKTOP],
    ['a touch screen as wide as a phone', PHONE],
  ])('to a page that listens on the window, on %s', async (_what, screen) => {
    const { result, heard } = await run('/button', 'Click "Next"', { screen });
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(heard).toEqual(press('b'));
  });

  it('to a router that takes the element away, and the step passes with the page moved once', async () => {
    const { result, heard, moves } = await run('/one', 'Click "Next"', { expectation: 'goes to /two' });
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(heard).toEqual(press('next'));
    expect(moves).toBe(1);
  });

  it.each([
    ['a check', '/unchecked', 'Check "Terms"', press('c'), true],
    ['an uncheck', '/checked', 'Uncheck "Terms"', press('c'), false],
    // the label hands its click to the box, which is the second click the page hears
    ['a click through the label of a box', '/drawn', 'Click "Gift wrap"', [...press('l'), 'click c'], true],
  ])('for %s, which leaves the box as the step says', async (_what, url, step, events, after) => {
    const { result, heard, checked } = await run(url, step);
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(heard).toEqual(events);
    expect(checked).toBe(after);
  });

  it('to a button that becomes enabled a moment later', async () => {
    const { result, heard } = await run('/enabled-later', 'Click "Next"', { actionMs: 5000 });
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(heard).toEqual(press('b'));
  });

  // a flow is run a second time only when its step surely sent nothing: a step that is on record as having clicked is not
  const DISABLED = 'Timeout 1500ms exceeded: the element stayed disabled, so it was not pressed';
  const UNREACHABLE = 'Timeout 1500ms exceeded: the element stayed hidden, covered or moving, or was gone, so it was not pressed';
  const RADIO = 'locator.uncheck: Cannot uncheck radio button. Radio buttons can only be unchecked by selecting another radio button in the same group.';

  // the error is the whole of it: a step on record as having clicked ends with "so nothing else was tried", and its flow
  // is not run a second time
  it.each([
    ['a button that stays disabled', '/disabled', 'Click "Next"', DISABLED],
    ['a box that stays disabled', '/disabled-box', 'Check "Terms"', DISABLED],
    ['the hidden input of a disabled box', '/disabled-drawn', 'Click "Gift wrap"', DISABLED],
    ['a button that stays covered', '/covered', 'Click "Next"', UNREACHABLE],
    ['a box that stays covered', '/covered-box', 'Check "Terms"', UNREACHABLE],
    ['a button that the pointer brings a cover up over', '/covered-on-hover', 'Click "Next"', UNREACHABLE],
    ['the uncheck of a radio button', '/chosen-radio', 'Uncheck "Express"', RADIO],
  ])('to nothing for %s, and fails the step as one that sent nothing', async (_what, url, step, error) => {
    const { result, heard } = await run(url, step);
    expect(result).toMatchObject({ status: 'failed', attempts: 2, steps: [{ status: 'failed', resolvedBy: 'rules', error }] });
    expect(heard).toEqual([]);
  });

  it.each([
    ['a check of a box that is ticked and disabled', '/checked-disabled', 'Check "Terms"', true],
    ['an uncheck of a box that is clear and covered', '/unchecked-covered', 'Uncheck "Terms"', false],
  ])('to nothing for %s, and passes', async (_what, url, step, after) => {
    const { result, heard, checked } = await run(url, step);
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(heard).toEqual([]);
    expect(checked).toBe(after);
  });
});
