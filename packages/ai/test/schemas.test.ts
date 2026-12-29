import { describe, expect, it } from 'vitest';
import {
  ACTION_KINDS,
  ActionSchema,
  AssertionSchema,
  CacheEntrySchema,
  CacheFileSchema,
  JudgeOutputSchema,
  LOCATOR_ROLES,
  LocatorSchema,
  PlannerOutputSchema,
  ResolverExpectOutputSchema,
  ResolverStepOutputSchema,
  summarizeIssues,
} from '../src/index';
import type { CacheEntry } from '../src/index';

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) => schema.safeParse(v).success;
function errorOf(schema: { safeParse(v: unknown): { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } } }, v: unknown): string {
  const r = schema.safeParse(v);
  if (r.success) throw new Error(`expected ${JSON.stringify(v)} to be rejected`);
  return summarizeIssues(r.error!.issues);
}

const button = { role: 'button', name: 'Place order' };

describe('LocatorSchema', () => {
  it('accepts each locator form', () => {
    for (const loc of [
      button,
      { role: 'link', name: 'Home', exact: true },
      { role: 'button', name: 'x', nth: 2 },
      { label: 'Email' },
      { placeholder: 'Search products' },
      { testId: 'cart-count' },
      { text: 'Order #' },
      { css: '.order-summary > li:nth-of-type(2)' },
      { role: 'button', name: 'x'.repeat(200) },
      { css: 'a'.repeat(500) },
    ]) {
      expect(ok(LocatorSchema, loc), JSON.stringify(loc)).toBe(true);
    }
  });

  it('rejects an unknown role, extra keys, mixed forms and empty or long values', () => {
    for (const loc of [
      { role: 'Button', name: 'x' },
      { role: 'generic', name: 'x' },
      { role: 'presentation', name: 'x' },
      { role: 'button' },
      { role: 'button', name: '' },
      { role: 'button', name: 'x'.repeat(201) },
      { role: 'button', name: 'x', exact: 'yes' },
      { role: 'button', name: 'x', nth: 0 },
      { role: 'button', name: 'x', nth: 1.5 },
      { testId: 'a', nth: 2 },
      { label: 'Email', name: 'x' },
      { testId: 'a', text: 'b' },
      { label: '' },
      { css: 'a'.repeat(501) },
      { xpath: '//button' },
      {},
      'button',
      null,
    ]) {
      expect(ok(LocatorSchema, loc), JSON.stringify(loc)).toBe(false);
    }
  });

  it('explains which part of a locator is wrong', () => {
    expect(errorOf(LocatorSchema, { role: 'Button', name: 'x' })).toMatch(/^\(root\): role locator: role: Invalid option: expected one of "alert"/);
    expect(errorOf(LocatorSchema, { testId: 'a', text: 'b' })).toContain('exactly one of role, label, placeholder, testId, text, css (got testId, text)');
    expect(errorOf(LocatorSchema, { xpath: '//a' })).toContain('a locator is one of {role, name, exact?}, {label}, {placeholder}, {testId}, {text} or {css}');
  });

  it('allows only ARIA roles that Playwright getByRole accepts', () => {
    expect(LOCATOR_ROLES).toHaveLength(54);
    expect(new Set(LOCATOR_ROLES).size).toBe(54);
    for (const r of ['button', 'link', 'menuitem', 'tab', 'textbox', 'searchbox', 'combobox', 'radio', 'option', 'checkbox']) {
      expect(LOCATOR_ROLES).toContain(r);
    }
    for (const r of ['generic', 'none', 'presentation']) expect(LOCATOR_ROLES).not.toContain(r);
  });
});

describe('ActionSchema', () => {
  it('accepts every action kind', () => {
    for (const a of [
      { kind: 'click', target: button },
      { kind: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
      { kind: 'fill', target: { label: 'Notes' }, value: '' },
      { kind: 'fill', target: { label: 'Notes' }, value: 'x'.repeat(2000) },
      { kind: 'select', target: { label: 'Shipping' }, value: 'standard' },
      { kind: 'check', target: { role: 'checkbox', name: 'Terms' } },
      { kind: 'uncheck', target: { label: 'Newsletter' } },
      { kind: 'press', key: 'Enter' },
      { kind: 'press', key: 'Control+A', target: { label: 'Notes' } },
      { kind: 'goto', path: '/' },
      { kind: 'goto', path: '/cart' },
      { kind: 'goto', path: '/search?q=red%20shoes&page=2#results' },
      { kind: 'goto', path: '/a//b' },
      { kind: 'wait', ms: 0 },
      { kind: 'wait', ms: 5000 },
    ]) {
      expect(ok(ActionSchema, a), JSON.stringify(a)).toBe(true);
    }
    expect(ACTION_KINDS).toEqual(['click', 'fill', 'select', 'check', 'uncheck', 'press', 'goto', 'wait']);
  });

  it('never lets goto leave the origin', () => {
    for (const path of [
      'https://evil.example/',
      '//evil.example',
      '//evil.example/cart',
      '/\\evil.example',
      '\\\\evil.example',
      '/\t/evil.example', // URL parsers strip tabs and newlines: this would become //evil.example
      '/\n/evil.example',
      '/\r/evil.example',
      '/redirect?to=https://evil.example',
      'javascript:alert(1)',
      'cart',
      '',
      ' /cart',
    ]) {
      expect(ok(ActionSchema, { kind: 'goto', path }), JSON.stringify(path)).toBe(false);
    }
    expect(errorOf(ActionSchema, { kind: 'goto', path: '//evil.example' })).toContain('path: goto path must not start with "//"');
    expect(errorOf(ActionSchema, { kind: 'goto', path: 'https://evil.example/' })).toContain('goto path must start with "/"');
  });

  it('bounds wait to an integer from 0 to 5000 ms', () => {
    for (const ms of [6000, 5001, -1, 1.5, '100', Number.NaN]) {
      expect(ok(ActionSchema, { kind: 'wait', ms }), String(ms)).toBe(false);
    }
  });

  it('rejects unknown kinds, extra keys and bad fields', () => {
    for (const a of [
      { kind: 'evaluate', script: 'document.cookie' },
      { kind: 'hover', target: button },
      { kind: 'click', target: button, force: true },
      { kind: 'goto', path: '/x', url: 'https://evil.example' },
      { kind: 'click' },
      { kind: 'click', target: { role: 'wizard', name: 'x' } },
      { kind: 'fill', target: { label: 'Email' } },
      { kind: 'fill', target: { label: 'Email' }, value: 'x'.repeat(2001) },
      { kind: 'press', key: '' },
      { kind: 'press', key: 'x'.repeat(41) },
      { kind: 'press' },
      { target: button },
      'click',
    ]) {
      expect(ok(ActionSchema, a), JSON.stringify(a)).toBe(false);
    }
    expect(errorOf(ActionSchema, { kind: 'hover', target: button })).toBe(
      'kind: kind must be one of click, fill, select, check, uncheck, press, goto, wait',
    );
    expect(errorOf(ActionSchema, { kind: 'click', target: button, force: true })).toContain('Unrecognized key: "force"');
  });
});

describe('AssertionSchema', () => {
  it('accepts visible, text and url assertions', () => {
    for (const a of [
      { kind: 'visible', target: { text: 'Order #' } },
      { kind: 'text', target: { testId: 'total' }, contains: '$42.00' },
      { kind: 'url', pathIncludes: '/checkout/confirmation' },
      { kind: 'url', pathIncludes: '/checkout/confirmation', anchored: true },
    ]) {
      expect(ok(AssertionSchema, a), JSON.stringify(a)).toBe(true);
    }
  });

  it('rejects unknown kinds, missing fields, empty values and extra keys', () => {
    for (const a of [
      { kind: 'count', target: button, equals: 2 },
      { kind: 'text', target: { testId: 'total' } },
      { kind: 'text', target: { testId: 'total' }, contains: '' },
      { kind: 'url', pathIncludes: '' },
      { kind: 'url', pathIncludes: '/x', origin: 'https://evil.example' },
      { kind: 'url', pathIncludes: '/x', anchored: false },
      { kind: 'visible', target: { role: 'wizard', name: 'x' } },
    ]) {
      expect(ok(AssertionSchema, a), JSON.stringify(a)).toBe(false);
    }
    expect(errorOf(AssertionSchema, { kind: 'count' })).toBe('kind: kind must be one of visible, text, url');
  });
});

const stepEntry: CacheEntry = {
  key: '0123456789abcdef',
  flowId: 'place-order',
  stepIndex: 2,
  stepText: 'Click Place order',
  kind: 'step',
  actions: [{ kind: 'click', target: { role: 'button', name: 'Place order' } }],
  resolvedBy: 'rules',
  updatedAt: '2026-12-03T10:00:00.000Z',
};
const expectEntry: CacheEntry = {
  key: 'fedcba9876543210',
  flowId: 'place-order',
  stepIndex: 3,
  stepText: 'Order confirmation page shows an order number',
  kind: 'expect',
  assertions: [{ kind: 'visible', target: { text: 'Order #' } }],
  resolvedBy: 'model',
  model: 'claude-haiku-4-5',
  domFingerprint: 'a'.repeat(64),
  updatedAt: '2026-12-03T10:00:00.000Z',
};

describe('CacheEntrySchema and CacheFileSchema', () => {
  it('accept step and expect entries in a version 1 file', () => {
    expect(ok(CacheEntrySchema, stepEntry)).toBe(true);
    expect(ok(CacheEntrySchema, { ...stepEntry, healedFrom: [{ kind: 'click', target: { text: 'Place order' } }] })).toBe(true);
    expect(ok(CacheEntrySchema, expectEntry)).toBe(true);
    const file = { version: 1, specId: 'checkout', route: '/checkout', entries: { [stepEntry.key]: stepEntry, [expectEntry.key]: expectEntry } };
    expect(ok(CacheFileSchema, file)).toBe(true);
    expect(ok(CacheFileSchema, { ...file, entries: {} })).toBe(true);
  });

  it('reject a step entry without actions, an expect entry without assertions, and mixed entries', () => {
    expect(ok(CacheEntrySchema, { ...stepEntry, actions: undefined })).toBe(false);
    expect(ok(CacheEntrySchema, { ...stepEntry, actions: [] })).toBe(false);
    expect(ok(CacheEntrySchema, { ...stepEntry, assertions: expectEntry.assertions })).toBe(false);
    expect(ok(CacheEntrySchema, { ...expectEntry, assertions: undefined })).toBe(false);
    expect(ok(CacheEntrySchema, { ...expectEntry, actions: stepEntry.actions })).toBe(false);
    expect(errorOf(CacheEntrySchema, { ...stepEntry, actions: undefined })).toContain('actions: a step entry needs at least one action');
  });

  it('reject healedFrom on an expect entry, because assertions never heal (D34)', () => {
    const healed = { ...expectEntry, healedFrom: [{ kind: 'click', target: { text: 'x' } }] };
    expect(ok(CacheEntrySchema, healed)).toBe(false);
    expect(errorOf(CacheEntrySchema, healed)).toContain('healedFrom: assertions never heal');
  });

  it('reject bad keys, unknown fields, unsafe actions and other versions', () => {
    expect(ok(CacheEntrySchema, { ...stepEntry, key: 'XYZ' })).toBe(false);
    expect(ok(CacheEntrySchema, { ...stepEntry, stepIndex: -1 })).toBe(false);
    expect(ok(CacheEntrySchema, { ...stepEntry, resolvedBy: 'cache' })).toBe(false);
    expect(ok(CacheEntrySchema, { ...stepEntry, notes: 'hand edit' })).toBe(false);
    expect(ok(CacheEntrySchema, { ...stepEntry, actions: [{ kind: 'goto', path: '//evil.example' }] })).toBe(false);
    const file = { version: 1, specId: 'checkout', route: '/checkout', entries: { [stepEntry.key]: stepEntry } };
    expect(ok(CacheFileSchema, { ...file, version: 2 })).toBe(false);
    expect(ok(CacheFileSchema, { ...file, extra: true })).toBe(false);
    expect(ok(CacheFileSchema, { ...file, route: 'checkout' })).toBe(false);
    expect(errorOf(CacheFileSchema, { ...file, entries: { '1111111111111111': stepEntry } })).toContain(
      'entries.1111111111111111.key: entry key "0123456789abcdef" does not match its record key "1111111111111111"',
    );
  });
});

describe('model output schemas', () => {
  const plan = {
    purpose: 'Let a shopper review the cart and place an order.',
    flows: [{ id: 'place-order', steps: ['Fill Email with a@b.co', 'Click Place order'], expect: 'shows "Order #"' }],
    invariants: ['Order total equals the sum of line items plus shipping'],
  };

  it('PlannerOutputSchema accepts a draft and enforces its limits', () => {
    expect(PlannerOutputSchema.parse(plan)).toEqual(plan);
    expect(PlannerOutputSchema.parse({ purpose: 'About page.' })).toEqual({ purpose: 'About page.', flows: [], invariants: [] });
    expect(PlannerOutputSchema.parse({ ...plan, flows: [{ id: 'a', steps: ['Click A'], expect: null }] }).flows[0]).toEqual({ id: 'a', steps: ['Click A'] });
    const flow = (id: string) => ({ id, steps: ['Click A'] });
    for (const bad of [
      { ...plan, purpose: '' },
      { ...plan, purpose: 'x'.repeat(301) },
      { ...plan, flows: ['a', 'b', 'c', 'd', 'e', 'f'].map(flow) },
      { ...plan, flows: [{ id: 'Place Order', steps: ['Click A'] }] },
      { ...plan, flows: [{ id: 'a', steps: [] }] },
      { ...plan, flows: [{ id: 'a', steps: Array.from({ length: 13 }, () => 'Click A') }] },
      { ...plan, flows: [flow('a'), flow('a')] },
      { ...plan, invariants: Array.from({ length: 9 }, (_, i) => `rule ${i}`) },
    ]) {
      expect(ok(PlannerOutputSchema, bad), JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
    expect(errorOf(PlannerOutputSchema, { ...plan, flows: [flow('a'), flow('a')] })).toContain('flows.1.id: duplicate flow id "a"');
  });

  it('ResolverStepOutputSchema takes 1 to 8 actions and ignores extra commentary keys', () => {
    const click = { kind: 'click', target: button };
    expect(ResolverStepOutputSchema.parse({ actions: [click], reasoning: 'the button matches' })).toEqual({ actions: [click] });
    expect(ok(ResolverStepOutputSchema, { actions: [] })).toBe(false);
    expect(ok(ResolverStepOutputSchema, { actions: Array.from({ length: 9 }, () => click) })).toBe(false);
    expect(ok(ResolverStepOutputSchema, { actions: [{ ...click, force: true }] })).toBe(false);
    // which of several is meant is the step's to say, never a model's (D646)
    expect(ok(ResolverStepOutputSchema, { actions: [{ kind: 'click', target: { role: 'button', name: 'x', nth: 2 } }] })).toBe(false);
    expect(ok(ResolverStepOutputSchema, [click])).toBe(false);
  });

  it('ResolverExpectOutputSchema takes 1 to 4 assertions', () => {
    const url = { kind: 'url', pathIncludes: '/confirmation' };
    expect(ok(ResolverExpectOutputSchema, { assertions: [url] })).toBe(true);
    expect(ok(ResolverExpectOutputSchema, { assertions: [] })).toBe(false);
    expect(ok(ResolverExpectOutputSchema, { assertions: Array.from({ length: 5 }, () => url) })).toBe(false);
  });

  it('JudgeOutputSchema takes one verdict per invariant index', () => {
    const v = { index: 0, verdict: 'fail', reason: 'Total ignores shipping.', evidence: 'Total $40.00 with $5.00 shipping' };
    expect(ok(JudgeOutputSchema, { verdicts: [v, { ...v, index: 1, verdict: 'unsure', evidence: '' }] })).toBe(true);
    expect(JudgeOutputSchema.parse({ verdicts: [{ index: 0, verdict: 'pass', reason: 'ok' }] })).toEqual({
      verdicts: [{ index: 0, verdict: 'pass', reason: 'ok', evidence: '' }],
    });
    for (const bad of [
      { ...v, index: -1 },
      { ...v, index: 1.5 },
      { ...v, verdict: 'maybe' },
      { ...v, reason: '' },
      { ...v, reason: 'x'.repeat(501) },
      { ...v, evidence: 'x'.repeat(501) },
    ]) {
      expect(ok(JudgeOutputSchema, { verdicts: [bad] }), JSON.stringify(bad).slice(0, 60)).toBe(false);
    }
  });
});
