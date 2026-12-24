/**
 * What a press lands on. Each control of a page writes its own name when it acts, so a test reads which one acted and how
 * often: the one the step names, once, or none at all.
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

/** `act(name)` keeps what acted in the local storage of the origin, which its frames and tabs share. */
const ACT = `function act(name) { localStorage.setItem('acted', (localStorage.getItem('acted') ?? '') + name + ';'); }`;
const html = (body: string): string => `<!doctype html><html lang="en"><head><title>t</title><script>${ACT}</script></head><body><main>${body}</main></body></html>`;
const page = (body: string) => respond.html(html(body));
const script = (code: string): string => `<script>${code}</script>`;

const NEXT = `<button id="next" onclick="act('next')">Next</button>`;
/** A button over the whole window, which `raise()` shows. */
const DELETE = `<button id="delete" hidden style="position: fixed; inset: 0; width: 100%" onclick="act('delete')">Delete</button>
  ${script(`function raise() { document.querySelector('#delete').hidden = false; }`)}`;
/** Runs `code` once the page was asked what lies at a point and before anything else can be sent to it. */
const onceLookedAt = (code: string): string =>
  script(`for (const name of ['elementFromPoint', 'elementsFromPoint']) {
    const ask = document[name].bind(document);
    document[name] = (x, y) => { const answer = ask(x, y); queueMicrotask(() => { ${code} }); return answer; };
  }`);
const hovered = (ms: number): string =>
  NEXT + DELETE + script(`document.querySelector('#next').addEventListener('mouseenter', () => { setTimeout(raise, ${ms}); });`);
const shadow = (tag: string, light: string, inner: string, mode = 'open'): string =>
  `<${tag} id="host" onclick="act('host')">${light}</${tag}>${script(`document.querySelector('#host').attachShadow({ mode: '${mode}' }).innerHTML = ${JSON.stringify(inner)};`)}`;
const LONG = '<div style="height: 900px"></div>';
const BOX = '<label><input id="box" type="checkbox">Terms</label>';
const TICKED = '<label><input id="box" type="checkbox" checked>Terms</label>';
const FRAME = 'style="border: 5px solid; width: 300px; height: 120px"';

const DELAYS = [0, 2, 4, 8, 15, 40, 100];

const ROUTES = {
  // what comes up on the way to the press
  '/cover-on-second-move': page(`${NEXT}${DELETE}${script(`let moves = 0; addEventListener('mousemove', () => { if ((moves += 1) === 2) raise(); });`)}`),
  '/shift-on-second-move': page(`<div id="ad"></div>${NEXT}<br><button style="height: 300px; width: 300px" onclick="act('delete')">Delete</button>${script(`let moves = 0; addEventListener('mousemove', () => { if ((moves += 1) === 2) document.querySelector('#next').style.marginTop = '320px'; });`)}`),
  '/shift-on-hover': page(`<div id="ad"></div>${NEXT}${script(`document.querySelector('#next').addEventListener('mouseenter', () => { document.querySelector('#ad').style.height = '300px'; }, { once: true });`)}`),
  '/cover-goes': page(`${NEXT}${DELETE}${script(`addEventListener('mousemove', () => { raise(); setTimeout(() => { document.querySelector('#delete').hidden = true; }, 300); });`)}`),
  '/cover-once-looked-at': page(`${NEXT}${DELETE}${onceLookedAt('raise()')}`),
  '/frame-once-looked-at': page(`${NEXT}<iframe id="over" hidden src="/in-frame-delete" style="position: fixed; inset: 0; width: 100%; height: 100%"></iframe>${onceLookedAt(`document.querySelector('#over').hidden = false`)}`),
  '/in-frame-delete': page(`<button style="position: fixed; inset: 0; width: 100%" onclick="act('delete')">Delete</button>`),
  // a frame that is there, with its button, in the same moment
  '/frame-added-once-looked-at': page(`${NEXT}${onceLookedAt(`if (!window.added) {
    window.added = document.createElement('iframe'); added.style.cssText = 'position: fixed; inset: 0; width: 100%; height: 100%; border: 0'; document.body.append(added);
    added.contentDocument.body.innerHTML = '<button style="position: fixed; inset: 0; width: 100%" onclick="parent.act(\\'delete\\')">Delete</button>';
  }`)}`),
  // the page says "not yet" to the look while a frame goes to another document; the look after that brings the frame up
  '/frame-moved-on': page(`${NEXT}<iframe id="over" hidden src="/in-frame" style="position: fixed; inset: 0; width: 100%; height: 100%"></iframe>${script(`
    const ask = document.elementFromPoint.bind(document), over = document.querySelector('#over'); let there = null;
    document.elementFromPoint = (x, y) => {
      if (there === null) { there = false; over.onload = () => { there = true; }; over.src = '/in-frame-delete'; }
      if (!there) return document.body;
      const answer = ask(x, y); queueMicrotask(() => { over.hidden = false; }); return answer;
    };`)}`),
  // a page that keeps every press for itself, and acts on it
  '/handles-presses': page(`${NEXT.replace('onclick', 'data-was')}${script(`for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) window.addEventListener(type, (event) => { event.stopImmediatePropagation(); if (type === 'click') act('next'); }, true);`)}`),
  // the pointer tells the test that it is there; the frame's server never answers
  '/dead-frame': page(`${NEXT}<button id="other" onclick="act('other')">Other</button>${script(`document.querySelector('#next').addEventListener('mouseenter', () => console.log('there')); onload = () => { const frame = document.createElement('iframe'); frame.src = '/never'; document.body.append(frame); };`)}`),
  '/disabled-once-looked-at': page(`${NEXT}${onceLookedAt(`document.querySelector('#next').disabled = true`)}`),
  '/hidden-once-looked-at': page(`${NEXT}${onceLookedAt(`document.querySelector('#next').style.display = 'none'`)}`),
  '/redrawn-once-looked-at': page(`${NEXT}${onceLookedAt(`const next = document.querySelector('#next'); next.replaceWith(next.cloneNode(true))`)}`),
  '/swapped-once-looked-at': page(`${NEXT}${onceLookedAt(`document.querySelector('main').innerHTML = '<button id="next" onclick="act(\\'delete\\')">Next</button>'`)}`),
  // two rows with the same button: the second moves to where the first was
  '/row-gone-once-looked-at': page(`${['a', 'b'].map((row) => `<div id="${row}"><button onclick="act(this.parentElement.id)">Remove</button></div>`).join('')}${onceLookedAt(`document.querySelector('#a')?.remove()`)}`),
  '/shadow-row-gone-once-looked-at': page(`${script(`for (const row of ['a', 'b']) {
    const host = document.createElement('x-row'); host.id = row; host.style.display = 'block'; document.querySelector('main').append(host);
    host.attachShadow({ mode: 'open' }).innerHTML = '<button>Remove</button>'; host.shadowRoot.querySelector('button').onclick = () => act(row);
  }
  const ask = ShadowRoot.prototype.elementsFromPoint;
  ShadowRoot.prototype.elementsFromPoint = function (x, y) { const answer = ask.call(this, x, y); queueMicrotask(() => { document.querySelector('#a')?.remove(); }); return answer; };`)}`),
  '/shadow-redrawn-once-looked-at': page(`<x-row id="row"></x-row>${script(`const root = document.querySelector('#row').attachShadow({ mode: 'open' }); root.innerHTML = '<button onclick="act(\\'next\\')">Next</button>';
  const ask = ShadowRoot.prototype.elementsFromPoint;
  ShadowRoot.prototype.elementsFromPoint = function (x, y) { const answer = ask.call(this, x, y); queueMicrotask(() => { const next = root.querySelector('button'); next.replaceWith(next.cloneNode(true)); }); return answer; };`)}`),
  '/redrawn-on-move': page(`<div id="all">${NEXT}</div>${script(`addEventListener('mousemove', () => { const next = document.querySelector('#next'); next.replaceWith(next.cloneNode(true)); });`)}`),
  ...Object.fromEntries(DELAYS.map((ms) => [`/hovered-${ms}`, page(hovered(ms))])),

  // shapes of an element
  '/slotted-text': page(shadow('x-button', 'Next', '<button><slot></slot></button>')),
  '/slotted-deeper': page(shadow('x-button', 'Next', '<button style="padding: 20px"><span><slot></slot></span></button>')),
  '/slotted-link': page(shadow('x-link', 'Next', '<a href="#x"><slot></slot></a>')),
  '/slotted-element': page(shadow('x-button', '<b>Next</b>', '<button><slot></slot></button>')),
  '/closed-root': page(shadow('x-button', 'Next', '<button><slot></slot></button>', 'closed')),
  '/contents-link': page(`<a href="#x" style="display: contents" onclick="act('next')"><div style="padding: 20px">Next</div></a>`),
  '/contents-button': page(`<button style="display: contents" onclick="act('next')">Next</button>`),
  '/no-pointer-child': page(`<button onclick="act('next')"><span style="pointer-events: none">Next</span></button>`),
  '/no-pointer-parent': page(`<div role="button" aria-label="Next" style="display: inline-block; pointer-events: none"><span style="pointer-events: auto; padding: 20px" onclick="act('next')">Next</span></div>`),
  '/zoomed': page(`<style>html { zoom: 0.6 }</style>${LONG}<div style="zoom: 1.7; padding: 30px"><button style="border: 9px solid" onclick="act('next')">Next</button><button onclick="act('other')">Other</button></div>${LONG}`),
  '/scroller': page(`<div style="height: 200px; width: 300px; overflow: auto"><div style="position: sticky; top: 0; height: 90px; background: #ccc" onclick="act('head')">Head</div>${LONG}${NEXT}${LONG}</div>`),
  '/two-lines': page(`<p style="line-height: 60px; width: 420px" onclick="if (event.target === this) act('between')">Some words that stand before <a href="#x" onclick="act('next')">Next<br>page</a></p>`),

  // one control in another
  '/row-with-delete': page(`<div id="row" role="button" tabindex="0" onclick="act('row')" style="width: 300px; text-align: center">Open <button onclick="event.stopPropagation(); act('delete')" style="width: 200px">Delete</button></div>`),
  '/icon-row-with-delete': page(`<div id="row" role="button" tabindex="0" onclick="act('row')" style="width: 300px; text-align: center"><svg width="20" height="20"></svg><button onclick="event.stopPropagation(); act('delete')" style="width: 200px"><svg width="20" height="20"></svg></button></div>`),
  '/component-row': page(`<x-row id="row" role="button" style="display: block; width: 300px; text-align: center"></x-row>${script(`document.querySelector('#row').attachShadow({ mode: 'open' }).innerHTML = 'Open <button onclick="act(\\'delete\\')" style="width: 200px">Delete</button>';`)}`),
  '/component-row-slot': page(`<x-row id="row" role="button" style="display: block; width: 300px; text-align: center">Open</x-row>${script(`document.querySelector('#row').attachShadow({ mode: 'open' }).innerHTML = '<slot></slot> <button aria-label="Delete" onclick="act(\\'delete\\')" style="width: 200px"><svg width="20" height="20"></svg></button>';`)}`),
  '/component-two': page(`<x-row id="row" role="button" style="display: block; width: 300px; text-align: center"></x-row>${script(`document.querySelector('#row').attachShadow({ mode: 'open' }).innerHTML = '<button aria-label="Open" style="width: 40px"></button><button aria-label="Delete" onclick="act(\\'delete\\')" style="width: 200px"><svg width="20" height="20"></svg></button>';`)}`),
  '/component-in-row': page(`<x-row id="row" role="button" style="display: block; width: 300px; text-align: center"></x-row>${script(`const row = document.querySelector('#row').attachShadow({ mode: 'open' }); row.innerHTML = 'Open <x-delete></x-delete>';
  row.querySelector('x-delete').attachShadow({ mode: 'open' }).innerHTML = '<button onclick="act(\\'delete\\')" style="width: 200px">Delete</button>';`)}`),
  '/slot-component': page(`<x-button id="host" role="button" onclick="act('host')">Save</x-button>${script(`document.querySelector('#host').attachShadow({ mode: 'open' }).innerHTML = '<style>button { padding: 9px }</style><span tabindex="-1"><button><slot></slot></button></span><slot name="end"></slot>';`)}`),
  '/plain-wrapper': page(`<div data-testid="next">Step 1 ${NEXT.replace('id="next"', 'style="display: block; width: 100%; height: 90px"')}</div>`),
  '/label-of-field': page(`<label id="mail" onclick="act('mail')" style="display: block">Mail <input style="display: block; width: 100%; height: 90px"></label>`),
  '/icon-component': page(`<x-icon id="host" role="button" aria-label="Close" onclick="act('host')"></x-icon>${script(`document.querySelector('#host').attachShadow({ mode: 'open' }).innerHTML = '<button><svg width="20" height="20"></svg></button>';`)}`),
  '/menu-item-link': page(`<div id="item" role="menuitem" tabindex="0" onclick="act('item')"><a href="#x" style="display: block">Next</a></div>`),

  // frames
  '/framed': page(`<iframe src="/in-frame" ${FRAME}></iframe>`),
  '/in-frame': page(`${LONG}${NEXT}${LONG}`),
  '/frame-covered-once-looked-at': page(`<iframe src="/in-frame-looked-at" ${FRAME}></iframe>${DELETE}`),
  '/in-frame-looked-at': page(`${NEXT}${onceLookedAt('parent.raise()')}`),
  '/frame-as-target': page(`<iframe id="pay" src="/in-frame-pay" ${FRAME}></iframe>`),
  '/in-frame-pay': page(`<button style="position: fixed; inset: 0; width: 100%" onclick="act('next')">Pay</button>`),

  // boxes that the change itself draws anew, or that leave the page
  '/box-redrawn': page(`<div id="all">${BOX}</div>${script(`document.querySelector('#all').addEventListener('change', (event) => { act('box'); event.currentTarget.innerHTML = ${JSON.stringify(TICKED)}; });`)}`),
  '/box-redrawn-next': page(`<div id="all">${BOX}</div>${script(`document.querySelector('#all').addEventListener('change', () => { act('box'); queueMicrotask(() => { document.querySelector('#all').innerHTML = ${JSON.stringify(TICKED)}; }); });`)}`),
  '/box-redrawn-clear': page(`<div id="all">${BOX}</div>${script(`document.querySelector('#all').addEventListener('change', (event) => { act('box'); event.currentTarget.innerHTML = ${JSON.stringify(BOX)}; });`)}`),
  '/box-gone': page(`<div id="all">${BOX}</div>${script(`document.querySelector('#all').addEventListener('change', (event) => { act('box'); event.currentTarget.innerHTML = 'Thanks'; });`)}`),
  '/box-leaves': page(`<label><input type="checkbox" onchange="act('box'); location.href = '/slow'">Terms</label>`),

  // pages that take their time
  '/slow': respond.delay(3000, page(`<h1>Arrived</h1>${BOX}`)),
  '/to-slow-form': page(`<form action="/slow" onsubmit="act('next')"><button>Next</button></form>`),
  '/to-slow-script': page(`<a href="/slow-script" onclick="act('next')">Next</a>`),
  '/opens-tab': page('<a href="/to-slow-form" target="_blank">Open</a>'),
  '/slow-script': respond.html('<!doctype html><html lang="en"><title>t</title><script src="/late.js"></script><h1>Arrived</h1>'),
  '/late.js': respond.delay(3000, respond.html('')),
  '/leaves-later': page(`<button onclick="act('next'); setTimeout(() => { location.href = '/slow'; }, 150)">Next</button>`),
  // a covered box under its label; the page leaves for one that never comes while the label is looked at
  '/label-leaves': page(`<style>#box { opacity: 0; position: absolute; }</style><label style="position: relative; padding: 20px"><input id="box" type="checkbox" onclick="act('box')"><b style="position: relative; background: #fff">Terms</b></label>
    <div style="position: fixed; inset: 0"></div>${script(`let looks = 0; const ask = document.elementFromPoint.bind(document); document.elementFromPoint = (x, y) => { if ((looks += 1) === 2) location.href = '/never'; return ask(x, y); };`)}`),
  '/never': () => undefined,
  '/to-reloads': page('<a href="/reloads" onclick="act(\'next\')">Next</a>'),
  '/reloads': respond.html('<!doctype html><html lang="en"><title>t</title><h1>Arrived</h1><script>setInterval(() => fetch("/ping"), 50); setTimeout(() => location.reload(), 200);</script>'),
  '/ping': respond.html(''),
  '/to-image': page('<a href="/image" onclick="act(\'next\')">Next</a>'),
  '/image': page('<h1>Arrived</h1><img src="/never" alt="">'),
  '/no-answer-body': page('<a href="/no-content" onclick="act(\'next\')">Next</a>'),
  '/no-content': respond.status(204),
};

describe('a press lands on the element its step names', () => {
  let browser: Browser;
  let server: TestServer;
  let other: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      routes: { ...ROUTES, '/framed-elsewhere': (req, res) => page(`<iframe src="${other.url}/in-frame" ${FRAME}></iframe>`)(req, res) },
    });
    other = await startServer({ routes: { '/in-frame': respond.html(html(`${LONG}<button onclick="parent.postMessage('next', '*'); act('next')">Next</button>${LONG}`)) } });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
    await other.close();
  });

  interface Extra {
    /** what a model answers for the step, for a target that no sentence names */
    actions?: unknown[];
    expectation?: string;
    screen?: BrowserContextOptions;
    actionMs?: number;
    /** the page is still being left at the end, and says nothing of what acted */
    leaving?: boolean;
  }

  async function run(url: string, step: string | string[], { actions, expectation = '', screen = {}, actionMs = QUICK.actionMs, leaving = false }: Extra = {}) {
    const { spec } = parseSpec(
      `---\nroute: /shop\nurl: ${url}\npurpose: p\nflows:\n  - id: f\n    steps: ['${[step].flat().join("', '")}']\n${expectation ? `    expect: '${expectation}'\n` : ''}status: approved\n---\n`,
      '/r/specs/shop.md',
      '/r',
    );
    const context = await browser.newContext(screen);
    try {
      await blockNonLoopback(context);
      const first = await context.newPage();
      const model = actions === undefined ? null : client(fakeModel([{ when: 'URL:', reply: { actions } }]));
      const executor = createFlowExecutor({ cacheDir: await makeTempDir('sj-target-'), client: model, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, actionMs } });
      const result = await executor.run(first, { spec, flow: spec.frontmatter.flows[0]!, baseURL: server.url, setPhase: () => undefined, runDir: '/unused' });
      const read = (frame: (typeof first)['mainFrame'] extends () => infer F ? F : never) => frame.evaluate(() => (localStorage.getItem('acted') ?? '').split(';').filter(Boolean));
      const acted = leaving ? [] : await read(first.mainFrame());
      const elsewhere = first.frames().find((frame) => frame.url().startsWith(other.url));
      return { result, step: result.steps[0], acted: elsewhere === undefined ? acted : [...acted, ...(await read(elsewhere))], warnings: executor.warnings() };
    } finally {
      await context.close();
    }
  }

  const PASSED = { status: 'passed', attempts: 1, steps: [{ status: 'passed' }] };

  it.each([
    ['a button comes up over the page when the pointer moves a second time', '/cover-on-second-move'],
    ['another button takes its place when the pointer moves a second time', '/shift-on-second-move'],
    ['the pointer itself moves it away', '/shift-on-hover'],
    ['each move of the pointer covers it for a moment', '/cover-goes'],
    ['each move of the pointer draws it anew', '/redrawn-on-move'],
    ['it is drawn anew in the moment before the press', '/redrawn-once-looked-at'],
    ['it is drawn anew in a shadow root in the moment before the press', '/shadow-redrawn-once-looked-at'],
  ])('and on nothing else when %s', async (_what, url) => {
    const { result, acted } = await run(url, 'Click "Next"', { actionMs: 5000 });
    expect(acted).toEqual(['next']);
    expect(result).toMatchObject(PASSED);
  });

  it.each(DELAYS)('or on nothing, and says so, when a button comes up over it %i ms after the pointer', async (ms) => {
    const { result, step, acted } = await run(`/hovered-${ms}`, 'Click "Next"');
    // which of the two it is depends on the moment; that the step tells the truth does not
    const pressed = acted.length > 0;
    expect(acted).toEqual(pressed ? ['next'] : []);
    expect(result.status).toBe(pressed ? 'passed' : 'failed');
    expect(step?.error ?? 'no error').toMatch(pressed ? /^no error$/ : /covered by <button id="delete".*, so it was not pressed$/);
  });

  it.each([
    ['a button comes up over it', '/cover-once-looked-at', /covered by <button id="delete".*, so it was not pressed$/],
    ['a frame comes up over it', '/frame-once-looked-at', /covered by .*, so it was not pressed$/],
    ['another button takes its place', '/swapped-once-looked-at', /, so it was not pressed$/],
    ['it is disabled', '/disabled-once-looked-at', /disabled.*, so it was not pressed$/],
    ['it is hidden', '/hidden-once-looked-at', /, so it was not pressed$/],
  ])('and on nothing when %s in the moment before the press', async (_what, url, why) => {
    const { result, step, acted } = await run(url, 'Click "Next"');
    expect(acted).toEqual([]);
    expect(step?.error).toMatch(why);
    // nothing was pressed, so the flow may be tried again
    expect(result).toMatchObject({ status: 'failed', attempts: 2 });
  });

  it('and on nothing when its row goes and the same button of a row with its own shadow root takes its place', async () => {
    const { step, acted } = await run('/shadow-row-gone-once-looked-at', 'do it', { actions: [{ kind: 'click', target: { css: '#a button' } }] });
    expect(acted).toEqual([]);
    expect(step?.error).toMatch(/, so it was not pressed$/);
  });

  it('and on nothing when a frame that moved on to another document comes up over it', async () => {
    const { result, step, acted } = await run('/frame-moved-on', 'Click "Next"', { actionMs: 5000 });
    expect(acted).toEqual([]);
    expect(step?.error).toMatch(/covered by .*, so it was not pressed$/);
    expect(result).toMatchObject({ status: 'failed', attempts: 2 });
  });

  it('or on a frame that comes up in the last moment, once, and the step says that this may be so', async () => {
    const { result, step, acted } = await run('/frame-added-once-looked-at', 'Click "Next"');
    expect(acted).toEqual(['delete']);
    expect(step?.error).toBe('the press may have gone to a frame of the page that could not be watched; the step had clicked, so nothing else was tried');
    expect(result).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('once, on a page that handles each press itself and lets nothing else hear it', async () => {
    const { result, acted } = await run('/handles-presses', 'Click "Next"');
    expect(acted).toEqual(['next']);
    expect(result).toMatchObject(PASSED);
  });

  it.each([
    ['with words of its own', '/row-with-delete'],
    ['when neither has words', '/icon-row-with-delete'],
    ['that a component draws beside its text', '/component-row'],
    ['that a component draws beside the text it is given', '/component-row-slot'],
    ['that a component draws beside a second one', '/component-two'],
    ['that is all of a component within it', '/component-in-row'],
  ])('and not on another control inside it, %s', async (_what, url) => {
    const { step, acted } = await run(url, 'do it', { actions: [{ kind: 'click', target: { css: '#row' } }] });
    expect(acted).toEqual([]);
    // what was hit is named: the button, or the picture in it
    expect(step?.error).toMatch(/covered by <(button|svg)[ >].*, so it was not pressed$/);
  });

  it.each([
    ['a plain element around one button', '/plain-wrapper', { testId: 'next' }, 'next'],
    ['a label around its own field', '/label-of-field', { css: '#mail' }, 'mail'],
    ['a component whose own shadow root draws the button', '/icon-component', { role: 'button', name: 'Close' }, 'host'],
    ['a component that draws a button around the text it is given', '/slot-component', { css: '#host' }, 'host'],
    ['a menu item around the link of the same words', '/menu-item-link', { css: '#item' }, 'item'],
  ])('once, for %s', async (_what, url, target, name) => {
    const { result, acted } = await run(url, 'do it', { actions: [{ kind: 'click', target }] });
    expect(acted).toEqual([name]);
    expect(result).toMatchObject(PASSED);
  });

  it('and nothing holds back a later press on the page when the flow was stopped on the way to it', async () => {
    const context = await browser.newContext();
    try {
      await blockNonLoopback(context);
      const first = await context.newPage();
      let there = false;
      first.on('console', () => void (there = true));
      await first.goto(`${server.url}/dead-frame`);
      const stop = new SafetyStopError('/logout');
      const scope = {
        page: first,
        base: new URL(server.url),
        guard: { takeBlocked: () => null, foreignOrigin: () => null },
        halted: () => (there ? stop : null),
        timeouts: { ...QUICK, actionMs: 5000 },
      } as unknown as ActionScope;
      await expect(runActions(scope, [{ kind: 'click', target: { css: '#next' } }])).rejects.toBe(stop);
      // longer than the step waits for a frame
      await first.waitForTimeout(1500);
      await first.locator('#other').click({ timeout: 5000 });
      expect(await first.evaluate(() => localStorage.getItem('acted'))).toBe('other;');
    } finally {
      await context.close();
    }
  });

  it('and on nothing when its row goes and the same button of the next row takes its place', async () => {
    const { step, acted } = await run('/row-gone-once-looked-at', 'do it', { actions: [{ kind: 'click', target: { css: '#a button' } }] });
    expect(acted).toEqual([]);
    expect(step?.error).toMatch(/, so it was not pressed$/);
  });

  it.each([
    ['a button whose words are put into a slot', '/slotted-text', 'host'],
    ['a button whose words are put into a slot deeper in it', '/slotted-deeper', 'host'],
    ['a link whose words are put into a slot', '/slotted-link', 'host'],
    ['a button with an element in its slot', '/slotted-element', 'host'],
    ['a link that has no box of its own', '/contents-link', 'next'],
    ['a button that has no box of its own', '/contents-button', 'next'],
    ['a zoomed button', '/zoomed', 'next'],
    ['a button in a scrolled part of the page below its header', '/scroller', 'next'],
  ])('once, for %s', async (_what, url, name) => {
    const { result, acted } = await run(url, 'Click "Next"');
    expect(acted).toEqual([name]);
    expect(result).toMatchObject(PASSED);
  });

  it('and without waiting for the limit of the step, for a button in a shadow root', async () => {
    const start = Date.now();
    const { acted } = await run('/slotted-text', 'Click "Next"', { actionMs: 15_000 });
    expect(acted).toEqual(['host']);
    expect(Date.now() - start).toBeLessThan(10_000);
  });

  it('once, for a link over two lines, and not between them', async () => {
    const { result, acted } = await run('/two-lines', 'Click "Next page"');
    expect(acted).toEqual(['next']);
    expect(result).toMatchObject(PASSED);
  });

  it.each([
    ['a text that takes no pointer inside a button', '/no-pointer-child', { text: 'Next' }, 'next'],
    ['an element that takes no pointer, with a child that does', '/no-pointer-parent', { role: 'button', name: 'Next' }, 'next'],
    ['an element whose shadow root is closed', '/closed-root', { text: 'Next' }, 'host'],
    ['a button in a frame', '/framed', { css: 'iframe >> internal:control=enter-frame >> button' }, 'next'],
    ['a button in a frame of another origin', '/framed-elsewhere', { css: 'iframe >> internal:control=enter-frame >> button' }, 'next'],
    ['a frame itself', '/frame-as-target', { css: '#pay' }, 'next'],
  ])('once, for %s', async (_what, url, target, name) => {
    const { result, acted } = await run(url, 'do it', { actions: [{ kind: 'click', target }] });
    expect(acted).toEqual([name]);
    expect(result).toMatchObject(PASSED);
  });

  it('and on nothing when the page around a frame covers its button in the moment before the press', async () => {
    const target = { css: 'iframe >> internal:control=enter-frame >> button' };
    const { step, acted } = await run('/frame-covered-once-looked-at', 'do it', { actions: [{ kind: 'click', target }] });
    expect(acted).toEqual([]);
    expect(step?.error).toMatch(/covered by <button id="delete".*, so it was not pressed$/);
  });

  it.each([
    ['is drawn anew by its own change', '/box-redrawn'],
    ['is drawn anew right after its change', '/box-redrawn-next'],
    ['is taken away by its change', '/box-gone'],
  ])('once, for a box that %s, and the check passes with no warning', async (_what, url) => {
    const { result, acted, warnings } = await run(url, 'Check "Terms"');
    expect(acted).toEqual(['box']);
    expect(result).toMatchObject(PASSED);
    expect(warnings).toEqual([]);
  });

  it('once, for a box that is drawn anew as it was, and the check warns', async () => {
    const { result, acted, warnings } = await run('/box-redrawn-clear', 'Check "Terms"');
    expect(acted).toEqual(['box']);
    expect(result).toMatchObject(PASSED);
    expect(warnings).toEqual(['shop flow f step 0 ("Check "Terms""): the click on the box did not change it']);
  });

  it.each([
    ['a box that opens a page', '/box-leaves', 'Check "Terms"', 'box'],
    ['a form', '/to-slow-form', 'Click "Next"', 'next'],
    ['a link to a page that waits for a script', '/to-slow-script', 'Click "Next"', 'next'],
    ['a button that leaves the page a moment later', '/leaves-later', 'Click "Next"', 'next'],
  ])('once, for %s, and the page it asks for is waited for', async (_what, url, step, name) => {
    const { result, acted, warnings } = await run(url, step, { expectation: 'shows "Arrived"' });
    expect(acted).toEqual([name]);
    expect(result).toMatchObject({ ...PASSED, expect: { status: 'passed' } });
    expect(warnings).toEqual([]);
  });

  it.each([
    ['loads itself anew for ever', '/to-reloads'],
    ['holds an image that never comes', '/to-image'],
  ])('once, and the step ends, when the page it asks for %s', async (_what, url) => {
    const start = Date.now();
    const { result, acted } = await run(url, 'Click "Next"', { expectation: 'shows "Arrived"' });
    expect(acted).toEqual(['next']);
    expect(result).toMatchObject({ ...PASSED, expect: { status: 'passed' } });
    // the limit for a page is 30 s
    expect(Date.now() - start).toBeLessThan(20_000);
  });

  it('once, in a tab that the step before opened, and the page it asks for there is waited for', async () => {
    const { result, acted } = await run('/opens-tab', ['Click "Open"', 'Click "Next"'], { expectation: 'shows "Arrived"' });
    expect(acted).toEqual(['next']);
    expect(result).toMatchObject({ status: 'passed', attempts: 1, expect: { status: 'passed' } });
  });

  it('or ends, and says that nothing was pressed, when the page is left while the label of a box is looked at', async () => {
    const { result, step } = await run('/label-leaves', 'Click "Terms"', { leaving: true });
    expect(step?.error).toBe('Timeout 1500ms exceeded: the page gave no answer about the label of the box, so it was not pressed');
    expect(result).toMatchObject({ status: 'failed', attempts: 2 });
  });

  it('once, for a link that the server answers with no page', async () => {
    const { result, acted } = await run('/no-answer-body', 'Click "Next"', { expectation: 'URL contains /no-answer-body' });
    expect(acted).toEqual(['next']);
    expect(result).toMatchObject({ ...PASSED, expect: { status: 'passed' } });
  });
});
