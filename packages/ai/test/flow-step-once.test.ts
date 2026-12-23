/**
 * One step never sends an action twice (D505): after a select, a goto or a click, or a fill that the list went on from, no
 * other way is tried and the flow is not retried. An action that surely sent nothing still lets the next way be tried.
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

const APP = 'http://app.test';
const NOTHING_ELSE = (sent: string): string => `the step had ${sent}, so nothing else was tried`;
const UNCHANGED = 'Clicking the checkbox did not change its state';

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
}

/** A page whose elements are named by the locator that finds them; `sent` is what reached the page, in order. */
function fakePage(elements: Record<string, Element>, failingLoads: string[] = []) {
  const sent: string[] = [];
  let at = 'about:blank';
  const locatorOf = (key: string): unknown => {
    const element = elements[key];
    const listeners: Array<() => void> = [];
    let left = false;
    const list = Object.assign(element?.options ? new FakeSelect() : {}, {
      isConnected: true,
      addEventListener: (_type: string, listener: () => void) => void listeners.push(listener),
      closest: () => null,
    });
    const node = element?.isLabel ? { closest: () => ({ control: list }) } : list;
    const send = (what: string): void => {
      sent.push(what);
      if (element?.fails !== undefined) throw new Error(element.fails);
    };
    const toggle = (what: string) => async (o?: { trial?: boolean }) => void (o?.trial ? undefined : send(what));
    const locator = {
      filter: () => locator,
      and: () => locator,
      count: async () => (element === undefined ? 0 : 1),
      evaluate: async () => ['element', false],
      evaluateHandle: async (read: (n: unknown) => unknown) => {
        const value = read(node);
        return {
          asElement: () => value,
          evaluate: async (ask: (v: unknown) => unknown) => {
            if (left) throw new Error('Execution context was destroyed');
            return ask(value);
          },
        };
      },
      click: toggle('click'),
      check: toggle('check'),
      uncheck: toggle('uncheck'),
      fill: async (value: string) => send(`fill ${value}`),
      selectOption: async (value: string) => {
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
  const page = {
    context: () => context,
    url: () => at,
    goto: async (url: string) => {
      at = url;
      const path = new URL(url).pathname;
      if (path !== '/account') sent.push(`goto ${path}`);
      if (failingLoads.includes(path)) throw new Error('Timeout 30000ms exceeded.');
      return null;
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

/** A flow of one step on the fake page, with `cached` as the step's entry in the action cache. */
async function runStep(step: string, cached: Action[] | null, fake: ReturnType<typeof fakePage>) {
  const cacheDir = mkdtempSync(join(tmpdir(), 'sj-once-'));
  if (cached !== null) {
    const cache = await ActionCache.load(cacheDir, 'account', '/account');
    cache.set({ key: cacheKey('/account', 'f', 0, step), flowId: 'f', stepIndex: 0, stepText: step, kind: 'step', actions: cached, resolvedBy: 'rules', updatedAt: '2026-01-01T00:00:00.000Z' });
    await cache.save();
  }
  const executor = createFlowExecutor({ cacheDir, client: null, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { resolveMs: 0, actionMs: 100, idleMs: 0, settleMs: 0 } });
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
    ['filled a field and finds nothing to click', 'Fill Name with Ann', [fill('#name', 'Ann'), GONE], 'filled a field', ['fill Ann']],
    ['filled a field and finds no second field', 'Fill Name with Ann', [fill('#name', 'Ann'), fill('#gone', 'Lee')], 'filled a field', ['fill Ann']],
  ])('sends it once when it %s', async (_what, step, cached, did, expected) => {
    const fake = fakePage({ '#qty': { options: ['3'] }, 'label:Quantity': { options: ['3'] }, '#name': {}, 'label:Name': {} });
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
    const { result, sent } = await runStep('Go to /cart/add', cached, fakePage({}, ['/cart/add']));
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

  it('is retried with the flow when its option is gone and no rule or model can heal it', async () => {
    const { result, sent } = await runStep('Pick the amount', [select('#qty', '9')], fakePage({ '#qty': { options: ['3'] } }));
    expect(sent).toEqual([]);
    expect(result).toMatchObject({ status: 'failed', attempts: 2 });
  });
});

describe('a check that leaves its box as it was', () => {
  it.each([
    ['check', 'Check "Gift wrap"'],
    ['uncheck', 'Uncheck "Gift wrap"'],
  ])('passes the step with a warning, and %ss once', async (kind, step) => {
    const fake = fakePage({ 'role:checkbox:Gift wrap': { fails: `locator.${kind}: ${UNCHANGED}` } });
    const { result, sent, warnings } = await runStep(step, null, fake);
    expect(sent).toEqual([kind]);
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed', resolvedBy: 'rules' }] });
    expect(warnings).toEqual([`account flow f step 0 ("${step}"): the click on the box did not change it`]);
  });

  it('fails the step on any other fault after the click, and checks once', async () => {
    const fake = fakePage({ 'role:checkbox:Gift wrap': { fails: 'locator.check: Timeout 100ms exceeded.' } });
    const { result, sent, warnings } = await runStep('Check "Gift wrap"', null, fake);
    expect(sent).toEqual(['check']);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, steps: [{ error: expect.stringContaining(NOTHING_ELSE('clicked')) }] });
    expect(warnings).toEqual([]);
  });
});
