/**
 * One step never sends an action twice (D505): after a select, a goto or a click, no other way is tried and the flow is
 * not retried. An action that surely sent nothing still lets the next way be tried, and so does a filled field, which
 * the same value typed again does no harm to.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { silentLogger } from '@smokejumper/core';
import type { Spec } from '@smokejumper/spec';
import { ActionCache, cacheKey } from '../src/cache';
import { createFlowExecutor } from '../src/index';
import type { Action } from '../src/schemas';
import { client } from './flow-executor-harness';
import { guardHandle, pageOfOneFrame } from './helpers/fake-guard';
import { fakeModel } from './helpers/fake-model';

const APP = 'http://app.test';
const NOTHING_ELSE = (sent: string): string => `the step had ${sent}, so nothing else was tried`;

class FakeSelect {}
beforeAll(() => {
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLSelectElement', FakeSelect);
});
afterAll(() => vi.unstubAllGlobals());

/** What an element of the fake page does with the input it gets. */
interface Element {
  /** the options of a list; an element with none is no list */
  options?: string[];
  /** thrown after the input was sent */
  fails?: string;
  /** the input leaves the page, so nothing more can be asked about the element */
  leaves?: boolean;
  /** the element found by the locator is the label of the list */
  isLabel?: boolean;
  /** a box that is ticked */
  checked?: boolean;
  /** a click leaves the box as it was */
  stays?: boolean;
}

/** How the load of an address fails. */
interface Load {
  error: string;
  /** how often it fails before it works; every time when absent */
  times?: number;
  /** the server answered with a redirect before the failure */
  redirected?: boolean;
}

/** A page whose elements are named by the locator that finds them; `sent` is what reached the page, in order. */
function fakePage(elements: Record<string, Element>, loads: Record<string, Load> = {}) {
  const sent: string[] = [];
  const onResponse = new Set<(response: unknown) => void>();
  const failed: Record<string, number> = {};
  let at = 'about:blank';
  /** What the pointer is on: a press is made there. */
  let pointed: Element | undefined;
  const locatorOf = (key: string): unknown => {
    const element = elements[key];
    const listeners: Array<() => void> = [];
    let left = false;
    const list = Object.assign(element?.options ? new FakeSelect() : {}, {
      isConnected: true,
      options: (element?.options ?? []).map((text) => ({ value: text, label: text, text })),
      addEventListener: (_type: string, listener: () => void) => void listeners.push(listener),
      closest: () => null,
    });
    const node = element?.isLabel ? { closest: () => ({ control: list }) } : list;
    const send = (what: string): void => {
      sent.push(what);
      if (element?.fails !== undefined) throw new Error(element.fails);
    };
    // what the wait for the element and the press are asked of
    const handle = {
      isEnabled: async () => true,
      hover: async () => void (pointed = element),
      evaluateHandle: async () => guardHandle(),
    };
    const locator = {
      isChecked: async () => element?.checked === true,
      elementHandle: async () => handle,
      filter: () => locator,
      and: () => locator,
      count: async () => (element === undefined ? 0 : 1),
      evaluate: async (read: (n: unknown, words: string) => unknown, arg?: unknown) => (typeof arg === 'string' ? read(node, arg) : ['element', false]),
      evaluateHandle: async (read: (n: unknown) => unknown) => {
        const value = read(node);
        return {
          asElement: () => value,
          evaluate: async (ask: (v: unknown, arg?: unknown) => unknown, arg?: unknown) => {
            if (left) throw new Error('Execution context was destroyed');
            return ask(value, arg);
          },
        };
      },
      fill: async (value: string) => send(`fill ${value}`),
      selectOption: async (choice: string | { value: string }) => {
        const value = typeof choice === 'string' ? choice : choice.value;
        if (element?.options === undefined) throw new Error('Element is not a <select> element');
        if (!element.options.includes(value)) throw new Error('Timeout 100ms exceeded.');
        left = element.leaves === true;
        for (const heard of listeners) heard();
        send(`select ${value}`);
      },
    };
    return locator;
  };
  const context = { route: async () => undefined, on: () => undefined, off: () => undefined, pages: () => [page] };
  const mouse = {
    down: async () => {
      sent.push('click');
      if (pointed?.fails !== undefined) throw new Error(pointed.fails);
      if (pointed !== undefined && pointed.stays !== true) pointed.checked = pointed.checked !== true;
    },
    up: async () => undefined,
  };
  const page = {
    ariaSnapshot: async () => '- heading "Account"',
    evaluate: async () => false,
    ...pageOfOneFrame(mouse),
    context: () => context,
    url: () => at,
    on: (event: string, listener: (response: unknown) => void) => void (event === 'response' && onResponse.add(listener)),
    off: (_event: string, listener: (response: unknown) => void) => void onResponse.delete(listener),
    goto: async (url: string) => {
      at = url;
      const path = new URL(url).pathname;
      if (path !== '/account') sent.push(`goto ${path}`);
      const load = loads[path];
      if (load === undefined) return null;
      failed[path] = (failed[path] ?? 0) + 1;
      if (failed[path] > (load.times ?? Number.POSITIVE_INFINITY)) return null;
      if (load.redirected) for (const heard of onResponse) heard({ request: () => ({ isNavigationRequest: () => true }) });
      throw new Error(load.error);
    },
    isClosed: () => false,
    viewportSize: () => ({ width: 1280, height: 720 }),
    waitForTimeout: async () => undefined,
    waitForLoadState: async () => undefined,
    locator: (css: string) => locatorOf(css),
    // a whole name is asked for as a pattern
    getByRole: (role: string, { name }: { name: string | RegExp }) => {
      const prefix = `role:${role}:`;
      const whole = name instanceof RegExp ? Object.keys(elements).find((key) => key.startsWith(prefix) && name.test(key.slice(prefix.length))) : undefined;
      return locatorOf(whole ?? `${prefix}${String(name)}`);
    },
    getByLabel: (label: unknown) => locatorOf(`label:${String(label)}`),
    getByPlaceholder: (placeholder: string) => locatorOf(`placeholder:${placeholder}`),
    getByText: (text: unknown) => locatorOf(`text:${String(text)}`),
  };
  return { page: page as unknown as Page, sent };
}

/** A flow of one step on the fake page, with `cached` as the step's entry in the action cache and a model that answers `answer`. */
async function runStep(step: string, cached: Action[] | null, fake: ReturnType<typeof fakePage>, answer?: Action[]) {
  const cacheDir = mkdtempSync(join(tmpdir(), 'sj-once-'));
  if (cached !== null) {
    const cache = await ActionCache.load(cacheDir, 'account', '/account');
    cache.set({ key: cacheKey('/account', 'f', 0, step), flowId: 'f', stepIndex: 0, stepText: step, kind: 'step', actions: cached, resolvedBy: 'rules', updatedAt: '2026-01-01T00:00:00.000Z' });
    await cache.save();
  }
  const model = answer === undefined ? null : client(fakeModel([{ when: 'URL:', reply: { actions: answer } }]));
  const executor = createFlowExecutor({ cacheDir, client: model,model: 'claude-haiku-4-5', log: silentLogger, timeouts: { resolveMs: 0, actionMs: 100, idleMs: 0, settleMs: 0 } });
  const flow = { id: 'f', steps: [step] };
  const spec = { id: 'account', frontmatter: { route: '/account', flows: [flow] } } as unknown as Spec;
  const result = await executor.run(fake.page, { spec, flow, baseURL: APP, setPhase: () => undefined, runDir: tmpdir() });
  return { result, sent: fake.sent, warnings: executor.warnings() };
}

const css = (id: string) => ({ css: id });
const GONE: Action = { kind: 'click', target: css('#gone') };
const select = (id: string, value: string): Action => ({ kind: 'select', target: css(id), value });
const fill = (id: string, value: string): Action => ({ kind: 'fill', target: css(id), value });
const goto = (path: string): Action => ({ kind: 'goto', path });

describe('a step that has sent an action and then fails', () => {
  it.each<[string, string, Action[], string, string[]]>([
    ['chose an option and finds nothing to click', 'Select 3 in Quantity', [select('#qty', '3'), GONE], 'selected', ['select 3']],
    ['went to an address and finds nothing to click', 'Go to /cart/add', [goto('/cart/add'), GONE], 'gone to an address', ['goto /cart/add']],
    ['filled a field and made a click that then times out', 'Fill Name with Ann', [fill('#name', 'Ann'), { kind: 'click', target: css('#slow') }], 'clicked', ['fill Ann', 'click']],
  ])('sends it once when it %s', async (_what, step, cached, did, expected) => {
    const fake = fakePage({ '#qty': { options: ['3'] }, 'label:Quantity': { options: ['3'] }, '#name': {}, 'label:Name': {}, '#slow': { fails: 'Timeout 100ms exceeded.' } });
    const { result, sent } = await runStep(step, cached, fake);
    expect(sent).toEqual(expected);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ status: 'failed', resolvedBy: 'cache', error: expect.stringContaining(NOTHING_ELSE(did)) }] });
  });

  it.each<[string, Element]>([
    ['the choice is made and then times out', { options: ['3'], fails: 'Timeout 100ms exceeded.' }],
    ['the choice leaves the page before it times out', { options: ['3'], fails: 'Timeout 100ms exceeded.', leaves: true }],
    ['the choice is made on the list of a label and then times out', { options: ['3'], fails: 'Timeout 100ms exceeded.', isLabel: true }],
  ])('chooses the option once when %s', async (_what, element) => {
    const fake = fakePage({ '#qty': element, 'label:Quantity': element });
    const { result, sent } = await runStep('Select 3 in Quantity', [select('#qty', '3')], fake);
    expect(sent).toEqual(['select 3']);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ error: expect.stringContaining(NOTHING_ELSE('selected')) }] });
  });

  it.each<[string, Action[] | null]>([
    ['of a cached action', [goto('/cart/add')]],
    ['of a rule', null],
  ])('loads the address once when the goto %s times out', async (_what, cached) => {
    const { result, sent } = await runStep('Go to /cart/add', cached, fakePage({}, { '/cart/add': { error: 'page.goto: Timeout 30000ms exceeded.' } }));
    expect(sent).toEqual(['goto /cart/add']);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ error: expect.stringContaining(NOTHING_ELSE('gone to an address')) }] });
  });

  it('runs the flow no second time after a choice of a rule that timed out', async () => {
    const element = { options: ['3'], fails: 'Timeout 100ms exceeded.' };
    const { result, sent } = await runStep('Select 3 in Quantity', null, fakePage({ 'label:Quantity': element }));
    expect(sent).toEqual(['select 3']);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ resolvedBy: 'rules', error: expect.stringContaining(NOTHING_ELSE('selected')) }] });
  });
});

describe('a cached step that surely sent nothing', () => {
  it.each<[string, string, Action[], string[]]>([
    ['its first action finds nothing', 'Fill Name with Ann', [GONE, fill('#name', 'Ann')], ['fill Ann']],
    ['its one fill finds no field', 'Fill Name with Ann', [fill('#gone', 'Ann')], ['fill Ann']],
    ['its list is gone', 'Select 3 in Quantity', [select('#gone', '3')], ['select 3']],
    ['its option is gone from the list', 'Select 3 in Quantity', [select('#qty', '9')], ['select 3']],
    ['its element is no list any more', 'Select 3 in Quantity', [select('#plain', '3')], ['select 3']],
  ])('is healed by the rule when %s', async (_what, step, cached, expected) => {
    const fake = fakePage({ '#qty': { options: ['3'] }, '#plain': {}, 'label:Quantity': { options: ['3'] }, '#name': {}, 'label:Name': {} });
    const { result, sent } = await runStep(step, cached, fake);
    expect(sent).toEqual(expected);
    expect(result).toMatchObject({ status: 'healed', attempts: 1, steps: [{ status: 'healed', resolvedBy: 'rules' }] });
  });

  it('fills the field again when a fill on its own fails after it was made: the same value twice is harmless', async () => {
    const fake = fakePage({ '#name': { fails: 'Timeout 100ms exceeded.' }, 'label:Name': {} });
    const { result, sent } = await runStep('Fill Name with Ann', [fill('#name', 'Ann')], fake);
    expect(sent).toEqual(['fill Ann', 'fill Ann']);
    expect(result).toMatchObject({ status: 'healed', steps: [{ resolvedBy: 'rules' }] });
  });

  it('is healed by the model when the second field of a form was renamed, although the first was filled', async () => {
    const fake = fakePage({ '#name': {}, '#family': {} });
    const { result, sent } = await runStep('Fill the form', [fill('#name', 'Ann'), fill('#gone', 'Lee')], fake, [fill('#name', 'Ann'), fill('#family', 'Lee')]);
    expect(sent).toEqual(['fill Ann', 'fill Ann', 'fill Lee']);
    expect(result).toMatchObject({ status: 'healed', attempts: 1, steps: [{ status: 'healed', resolvedBy: 'model' }] });
  });

  it('is healed by the rule when what it clicks after a fill is gone', async () => {
    const fake = fakePage({ '#name': {}, 'label:Name': {} });
    const { result, sent } = await runStep('Fill Name with Ann', [fill('#name', 'Ann'), GONE], fake);
    expect(sent).toEqual(['fill Ann', 'fill Ann']);
    expect(result).toMatchObject({ status: 'healed', attempts: 1, steps: [{ status: 'healed', resolvedBy: 'rules' }] });
  });

  it('is retried with the flow when its option is gone and no rule or model can heal it', async () => {
    const { result, sent } = await runStep('Pick the amount', [select('#qty', '9')], fakePage({ '#qty': { options: ['3'] } }));
    expect(sent).toEqual([]);
    expect(result).toMatchObject({ status: 'failed', attempts: 2 });
  });
});

/** The failure of a `goto`, as Playwright words it. */
const netError = (code: string): string => `page.goto: net::${code} at ${APP}/cart/add`;

describe('a goto that fails', () => {
  it.each(['ERR_CONNECTION_REFUSED', 'ERR_NAME_NOT_RESOLVED', 'ERR_INTERNET_DISCONNECTED', 'ERR_ADDRESS_UNREACHABLE', 'ERR_CONNECTION_TIMED_OUT'])(
    'lets the rule and a second attempt try it when it never connected: %s',
    async (code) => {
      const { result, sent } = await runStep('Go to /cart/add', [goto('/cart/add')], fakePage({}, { '/cart/add': { error: netError(code) } }));
      // the cache and the rule, on each of two attempts
      expect(sent).toEqual(['goto /cart/add', 'goto /cart/add', 'goto /cart/add', 'goto /cart/add']);
      expect(result).toMatchObject({ status: 'failed', attempts: 2, steps: [{ error: `the cached actions no longer work (${netError(code)}) and no model is configured to heal the step` }] });
    },
  );

  it('is healed by the rule when the first try never connected', async () => {
    const fake = fakePage({}, { '/cart/add': { error: netError('ERR_CONNECTION_REFUSED'), times: 1 } });
    const { result, sent } = await runStep('Go to /cart/add', [goto('/cart/add')], fake);
    expect(sent).toEqual(['goto /cart/add', 'goto /cart/add']);
    expect(result).toMatchObject({ status: 'healed', attempts: 1 });
  });

  it.each<[string, Load]>([
    ['the connection is reset', { error: netError('ERR_CONNECTION_RESET') }],
    ['the server answers nothing', { error: netError('ERR_EMPTY_RESPONSE') }],
    ['the load is aborted', { error: netError('ERR_ABORTED') }],
    ['a redirect leads to a refused connection', { error: netError('ERR_CONNECTION_REFUSED'), redirected: true }],
  ])('asks for the address once when %s', async (_what, load) => {
    const { result, sent } = await runStep('Go to /cart/add', [goto('/cart/add')], fakePage({}, { '/cart/add': load }));
    expect(sent).toEqual(['goto /cart/add']);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ error: expect.stringContaining(NOTHING_ELSE('gone to an address')) }] });
  });

  it('still ends the step when a click was made before it, though it never connected', async () => {
    const fake = fakePage({ '#save': {} }, { '/cart/add': { error: netError('ERR_CONNECTION_REFUSED') } });
    const { result, sent } = await runStep('Save and go on', [{ kind: 'click', target: css('#save') }, goto('/cart/add')], fake);
    expect(sent).toEqual(['click', 'goto /cart/add']);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ error: expect.stringContaining(NOTHING_ELSE('clicked')) }] });
  });
});

describe('a check that leaves its box as it was', () => {
  it.each([
    ['check', 'Check "Gift wrap"'],
    ['uncheck', 'Uncheck "Gift wrap"'],
  ])('passes the step with a warning, and a %s clicks once', async (kind, step) => {
    const fake = fakePage({ 'role:checkbox:Gift wrap': { stays: true, checked: kind === 'uncheck' } });
    const { result, sent, warnings } = await runStep(step, null, fake);
    expect(sent).toEqual(['click']);
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(warnings).toEqual([`account flow f step 0 ("${step}"): the click on the box did not change it`]);
  });

  it.each<[Action['kind'] & ('check' | 'uncheck'), Action]>([
    ['check', { kind: 'click', target: css('#order') }],
    ['uncheck', fill('#name', 'Ann')],
    ['check', { kind: 'wait', ms: 0 }],
  ])('fails the step after a %s when another action follows, and does not make it', async (kind, next) => {
    const fake = fakePage({ '#terms': { stays: true, checked: kind === 'uncheck' }, '#order': {}, '#name': {} });
    const { result, sent, warnings } = await runStep('Accept the terms and order', [{ kind, target: css('#terms') }, next], fake);
    expect(sent).toEqual(['click']);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ status: 'failed', resolvedBy: 'cache', error: `the box did not change; ${NOTHING_ELSE('clicked')}` }] });
    expect(warnings).toEqual([]);
  });

  it('makes the action that follows when the box changes', async () => {
    const fake = fakePage({ '#terms': {}, '#order': {} });
    const { result, sent } = await runStep('Accept the terms and order', [{ kind: 'check', target: css('#terms') }, { kind: 'click', target: css('#order') }], fake);
    expect(sent).toEqual(['click', 'click']);
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'cache' }] });
  });

  it('passes with a warning when the check is the last action of the step', async () => {
    const fake = fakePage({ '#order': {}, '#terms': { stays: true } });
    const { result, sent, warnings } = await runStep('Order and accept the terms', [{ kind: 'click', target: css('#order') }, { kind: 'check', target: css('#terms') }], fake);
    expect(sent).toEqual(['click', 'click']);
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed', resolvedBy: 'cache' }] });
    expect(warnings).toEqual(['account flow f step 0 ("Order and accept the terms"): the click on the box did not change it']);
  });

  it('fails the step on a fault of the click itself, and clicks once', async () => {
    const fake = fakePage({ 'role:checkbox:Gift wrap': { fails: 'locator.check: Timeout 100ms exceeded.' } });
    const { result, sent, warnings } = await runStep('Check "Gift wrap"', null, fake);
    expect(sent).toEqual(['click']);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ error: expect.stringContaining(NOTHING_ELSE('clicked')) }] });
    expect(warnings).toEqual([]);
  });
});
