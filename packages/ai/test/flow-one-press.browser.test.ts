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
import { runActions, SafetyStopError, type ActionScope } from '../src/flow-actions';
import { createFlowExecutor } from '../src/index';
import { client, QUICK } from './flow-executor-harness';
import { fakeModel } from './helpers/fake-model';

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
  // what the pointer brings up lies over the element it is on
  '/covered-on-hover': page(`<button id="b">Next</button><div id="cover" hidden style="position: fixed; inset: 0"></div>
    <script>document.querySelector('#b').addEventListener('mouseenter', () => { document.querySelector('#cover').hidden = false; });</script>`),
  '/chosen-radio': page('<label><input id="c" type="radio" checked>Express</label>'),
  '/checked-disabled': page(BOX('checked disabled')),
  '/unchecked-covered': page(`${BOX()}${COVER}`),
  // what lies under the pointer changes at the press itself
  '/wizard': page(`<h1>1</h1><button id="b1">Next</button><script>
    let step = 1;
    window.addEventListener('pointerdown', (event) => {
      if (step > 2 || !event.target.closest('button')) return;
      step += 1;
      document.querySelector('main').innerHTML = '<h1>' + step + '</h1><button id="b' + step + '">Next</button>';
    }, true);
  </script>`),
  '/busy-at-press': page(`<button id="b">Next</button><div id="cover" hidden style="position: fixed; inset: 0"></div><script>
    window.addEventListener('pointerdown', () => {
      document.querySelector('#cover').hidden = false;
      setTimeout(() => { document.querySelector('#cover').hidden = true; }, 150);
    }, { capture: true, once: true });
  </script>`),
  '/disabled-on-hover': page('<button id="b">Next</button><script>document.querySelector("#b").addEventListener("mouseenter", (event) => { event.target.disabled = true; });</script>'),
  '/aria-disabled': page('<button id="b" aria-disabled="true">Next</button>'),
  '/disabled-set': page('<fieldset disabled><button id="b">Next</button></fieldset>'),
  '/renamed-on-hover': page('<button id="b">Following</button><script>document.querySelector("#b").addEventListener("mouseenter", (event) => { event.target.textContent = "Unfollow"; });</script>'),
  // two lines far apart: the middle of the box around both is on neither
  '/wrapped': page('<p style="line-height: 60px">Some words before <a id="b" href="#next">Next<br>page</a></p>'),
  '/sticky': page('<div style="position: sticky; top: 0; height: 120px; background: #ccc">Head</div><div style="height: 1800px"></div><button id="b">Next</button><div style="height: 1800px"></div>'),
  '/shadow': page('<x-a id="h"></x-a><script>document.querySelector("#h").attachShadow({ mode: "open" }).innerHTML = "<button>Next</button>";</script>'),
  '/shadow-box': page('<x-a id="h"></x-a><script>document.querySelector("#h").attachShadow({ mode: "open" }).innerHTML = "<label><input type=checkbox>Terms</label>";</script>'),
  // two waits that each fit the limit, and do not fit it together
  '/twice-late': page(`<button id="b" disabled>Next</button><script>
    const button = document.querySelector('#b');
    setTimeout(() => { button.disabled = false; }, 2000);
    button.addEventListener('mouseenter', () => { button.disabled = true; setTimeout(() => { button.disabled = false; }, 2000); }, { once: true });
  </script>`),
  '/twice-late-box': page(`${BOX('disabled')}<script>
    const box = document.querySelector('#c');
    setTimeout(() => { box.disabled = false; }, 2000);
    box.addEventListener('mouseenter', () => { box.disabled = true; setTimeout(() => { box.disabled = false; }, 2000); }, { once: true });
  </script>`),
  // disabled by the pointer, then busy from 300 ms to 1100 ms, over the end of the first round of looks (500 ms), and free at 1500 ms
  '/busy-on-hover': page(`<button id="b">Next</button><script>
    const button = document.querySelector('#b');
    button.addEventListener('mouseenter', () => {
      button.disabled = true;
      setTimeout(() => { const end = performance.now() + 800; while (performance.now() < end); }, 300);
      setTimeout(() => { button.disabled = false; }, 1500);
    }, { once: true });
  </script>`),
  '/mixed': page(`<div id="c" role="checkbox" aria-checked="mixed" tabindex="0" onclick="this.setAttribute('aria-checked', 'false')">Terms</div>`),
  '/radio-text': page('<label><input id="c" type="radio" checked><span id="s">Express</span></label>'),
  '/ticked': page(BOX('checked')),
  // the pointer disables the button; a moment later the page says so to the server, and much later frees it
  '/held': page(`<button id="b">Next</button><script>
    const button = document.querySelector('#b');
    button.addEventListener('mouseenter', () => {
      button.disabled = true;
      setTimeout(() => { void fetch('/held-on'); }, 1000);
      setTimeout(() => { button.disabled = false; }, 3000);
    }, { once: true });
  </script>`),
  '/held-on': respond.status(204),
  '/to-slow': page('<a id="b" href="/slow">Next</a>'),
  '/slow': respond.delay(3000, page('<h1>Arrived</h1>')),
  '/to-never': page('<a id="b" href="/never">Next</a>'),
  // answered long after every limit of its test; the server drops the connection when it closes
  '/never': respond.delay(60_000, page('<h1>Late</h1>')),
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

  interface Extra {
    screen?: BrowserContextOptions;
    actionMs?: number;
    resolveMs?: number;
    loadMs?: number;
    expectation?: string;
    /** what a model answers for the step, when the rules have no form for it */
    actions?: unknown[];
  }

  async function run(url: string, step: string, { screen = DESKTOP, actionMs = QUICK.actionMs, resolveMs = QUICK.resolveMs, loadMs, expectation = '', actions }: Extra = {}) {
    const spec = parseSpec(
      `---\nroute: /shop\nurl: ${url}\npurpose: p\nflows:\n  - id: f\n    steps: ['${step}']\n${expectation ? `    expect: '${expectation}'\n` : ''}status: approved\n---\n`,
      '/r/specs/shop.md',
      '/r',
    ).spec;
    const context = await browser.newContext(screen);
    try {
      await blockNonLoopback(context);
      const first = await context.newPage();
      const model = actions === undefined ? null : client(fakeModel([{ when: 'URL:', reply: { actions } }]));
      const timeouts = { ...QUICK, actionMs, resolveMs, ...(loadMs === undefined ? {} : { loadMs }) };
      const executor = createFlowExecutor({ cacheDir: await makeTempDir('sj-press-'), client: model, model: 'claude-haiku-4-5', log: silentLogger, timeouts });
      const result = await executor.run(first, { spec, flow: spec.frontmatter.flows[0]!, baseURL: server.url, setPhase: () => undefined, runDir: '/unused' });
      const heard = await first.evaluate(() => (sessionStorage.getItem('heard') ?? '').split(';').filter(Boolean));
      const checked = await first.evaluate(() => document.querySelector('input')?.checked);
      const moves = await first.evaluate(() => (window as unknown as { moves?: number }).moves);
      const heading = await first.evaluate(() => document.querySelector('h1')?.textContent);
      return { result, heard, checked, moves, heading, warnings: executor.warnings() };
    } finally {
      await context.close();
    }
  }
  const downs = (heard: string[]): string[] => heard.filter((event) => event.startsWith('pointerdown'));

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

  it('to a button of a page that answers one look late, long before the limit of the step', async () => {
    const { result, heard } = await run('/busy-on-hover', 'Click "Next"', { actionMs: 5000 });
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(heard).toEqual(press('b'));
  });

  // a flow is run a second time only when its step surely sent nothing: a step that is on record as having clicked is not
  const DISABLED = 'Timeout 1500ms exceeded: the element stayed disabled, so it was not pressed';
  // the cover is named as far as Playwright, or the last look, names it
  const UNREACHABLE = expect.stringMatching(/^Timeout 1500ms exceeded: the element stayed covered by <div id="cover".*, so it was not pressed$/);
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
    ['a button that the pointer disables', '/disabled-on-hover', 'Click "Next"', DISABLED],
    ['a button that says it is disabled', '/aria-disabled', 'Click "Next"', DISABLED],
    ['a button of a disabled set of fields', '/disabled-set', 'Click "Next"', DISABLED],
    ['the uncheck of a radio button', '/chosen-radio', 'Uncheck "Express"', RADIO],
  ])('to nothing for %s, and fails the step as one that sent nothing', async (_what, url, step, error) => {
    const { result, heard } = await run(url, step);
    expect(result).toMatchObject({ status: 'failed', attempts: 2, steps: [{ status: 'failed', resolvedBy: 'rules', error }] });
    expect(heard).toEqual([]);
  });

  it.each([
    ['draws the next step at the press', '/wizard', 'b1', '2'],
    ['is busy under the pointer at the press', '/busy-at-press', 'b', undefined],
  ])('once to a page that %s, and the step passes', async (_what, url, id, heading) => {
    const { result, heard, heading: shown } = await run(url, 'Click "Next"');
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(downs(heard)).toEqual([`pointerdown ${id}`]);
    expect(shown).toBe(heading);
  });

  it.each([
    ['that renames itself under the pointer', '/renamed-on-hover', 'Following', 'b'],
    ['that is a link written over two lines', '/wrapped', 'Next page', 'b'],
    ['below a header that stays at the top', '/sticky', 'Next', 'b'],
    ['inside an open shadow root', '/shadow', 'Next', 'h'],
  ])('to a button %s', async (_what, url, name, id) => {
    const { result, heard } = await run(url, `Click "${name}"`);
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(heard).toEqual(press(id));
  });

  it('to a box inside an open shadow root', async () => {
    const { result, heard } = await run('/shadow-box', 'Check "Terms"');
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed' }] });
    expect(heard).toEqual(press('h'));
  });

  it.each([
    ['a button', '/twice-late', 'Click "Next"'],
    ['a box', '/twice-late-box', 'Check "Terms"'],
  ])('to nothing for %s whose two waits pass the one time limit of the step', async (_what, url, step) => {
    const { result, heard } = await run(url, step, { actionMs: 3000 });
    expect(result).toMatchObject({ status: 'failed', attempts: 2, steps: [{ status: 'failed', error: 'Timeout 3000ms exceeded: the element stayed disabled, so it was not pressed' }] });
    expect(heard).toEqual([]);
  });

  it.each([
    ['the uncheck of a radio button named by a text of its label', '/radio-text', [{ kind: 'uncheck', target: { text: 'Express' } }], 'Cannot uncheck radio button'],
    ['a check of a ticked box before a button that is not there', '/ticked', [{ kind: 'check', target: { label: 'Terms' } }, { kind: 'click', target: { role: 'button', name: 'Gone' } }], 'no visible element matches'],
  ])('to nothing for %s, and says of no click that it was made', async (_what, url, actions, why) => {
    const { result, heard } = await run(url, 'do it', { actions });
    expect(result).toMatchObject({ status: 'failed', steps: [{ status: 'failed', resolvedBy: 'model', error: expect.stringContaining(why) }] });
    expect(result.steps[0]?.error).not.toContain('had clicked');
    expect(heard).toEqual([]);
  });

  it('to nothing for the uncheck of a box that is neither ticked nor clear, and warns of it', async () => {
    const { result, heard, warnings } = await run('/mixed', 'Uncheck "Terms"');
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed' }] });
    expect(heard).toEqual([]);
    expect(warnings).toEqual(['shop flow f step 0 ("Uncheck "Terms""): the box is neither ticked nor clear, and an uncheck presses nothing on it']);
  });

  it('once to a link whose page takes longer to answer than a step is given, and the step passes', async () => {
    const { result, heard, heading } = await run('/to-slow', 'Click "Next"', { expectation: 'shows "Arrived"' });
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(heading).toBe('Arrived');
    // the page that came has no press of its own, and the session storage holds the one of the page before
    expect(heard).toEqual(press('b'));
  });

  it('once to a link whose page does not come within the time a page is given: the expectation decides', async () => {
    const before = server.requests.length;
    const { result } = await run('/to-never', 'Click "Next"', { expectation: 'shows "Late"', loadMs: 1500 });
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ status: 'passed' }], expect: { status: 'failed' } });
    expect(server.requests.slice(before).filter((r) => r.url === '/never')).toHaveLength(1);
  });

  it('to nothing when the flow is stopped while the element is waited for', async () => {
    const context = await browser.newContext(DESKTOP);
    try {
      await blockNonLoopback(context);
      const first = await context.newPage();
      await first.goto(`${server.url}/held`);
      const before = server.requests.length;
      const stop = new SafetyStopError('/logout');
      const scope: ActionScope = {
        page: first,
        base: new URL(server.url),
        guard: { takeBlocked: () => null, foreignOrigin: () => null } as unknown as ActionScope['guard'],
        // on record once the page told the server that the pointer is on the button
        halted: () => (server.requests.slice(before).some((r) => r.url === '/held-on') ? stop : null),
        timeouts: { ...QUICK, actionMs: 5000 },
      };
      await expect(runActions(scope, [{ kind: 'click', target: { role: 'button', name: 'Next' } }])).rejects.toBe(stop);
      // past the moment the button is freed again: a press that was still waiting would be made by now
      await first.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#b')!.disabled);
      expect(await first.evaluate(() => sessionStorage.getItem('heard'))).toBeNull();
      expect(scope.sent).toBeUndefined();
    } finally {
      await context.close();
    }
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
