import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond } from '../../../test/helpers/static-server';
import { a11y } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

describe('a11y check', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({
      routes: { '/pixel.svg': respond.text(200, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>', 'image/svg+xml') },
    });
  });
  afterAll(() => env.close());

  const run = (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/a11y/${path}`, checks: [a11y], ...extra });

  it('flags an unlabelled input as critical and gating, with a selector', async () => {
    const r = await run('trigger-unlabelled-input.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      checkId: 'a11y',
      severity: 'critical',
      gating: true,
      target: 'label #email',
      selector: '#email',
      details: { ruleId: 'label', impact: 'critical' },
    });
    expect(r.findings[0]!.message).toContain('label');
  });

  it('flags an image without alt as critical', async () => {
    const r = await run('trigger-img-no-alt.html');
    const f = r.findings.find((x) => x.target.startsWith('image-alt'));
    expect(f).toMatchObject({ severity: 'critical', gating: true, selector: '#hero' });
  });

  it('flags low contrast as high (serious) and gating', async () => {
    const r = await run('trigger-contrast.html');
    const f = r.findings.find((x) => x.target.startsWith('color-contrast'));
    expect(f).toMatchObject({ severity: 'high', gating: true, selector: '#faint' });
  });

  it('reports moderate and minor rules without gating', async () => {
    const r = await run('trigger-moderate.html');
    expect(r.findings.length).toBeGreaterThan(0);
    for (const f of r.findings) {
      expect(['medium', 'low'], f.target).toContain(f.severity);
      expect(f.gating, f.target).toBe(false);
    }
    expect(r.findings.some((f) => f.target.startsWith('region'))).toBe(true);
  });

  // The cap of 10 nodes per rule moved to buildReport (D174): the check cannot know which nodes the baseline holds,
  // so a node beyond the 10th would be dropped before the baseline could say it is new (final review A3, A10).
  it('emits every node of a rule, with no cap and no omittedNodes (the report caps what is baseline or suppressed)', async () => {
    const r = await run('trigger-many-inputs.html');
    const labels = r.findings.filter((f) => f.details?.ruleId === 'label');
    expect(labels).toHaveLength(12);
    expect(new Set(labels.map((f) => f.target)).size).toBe(12);
    expect(labels.some((f) => 'omittedNodes' in (f.details ?? {}))).toBe(false);
  });

  describe('every node is emitted, suppressed or not', () => {
    const ignoreLegacy = { a11y: { ignore: [{ pattern: 'label .legacy' }] } };

    it('an 11th unsuppressed node gates when 10 earlier nodes are suppressed', async () => {
      const r = await run('trigger-suppressed-before-live.html', { checksConfig: ignoreLegacy });
      const labels = r.findings.filter((f) => f.details?.ruleId === 'label');
      expect(labels).toHaveLength(11);
      expect(labels.filter((f) => f.gating).map((f) => f.target)).toEqual(['label #late']);
      expect(labels.filter((f) => f.suppressedBy?.pattern === 'label .legacy')).toHaveLength(10);
      expect(labels.some((f) => 'omittedNodes' in (f.details ?? {}))).toBe(false);
      expect(r.warnings).toEqual([]);
    });

    it('raises nothing that gates on a page whose only violations are 10 suppressed nodes (positive control: they are still reported as suppressed)', async () => {
      const r = await run('clean-suppressed-only.html', { checksConfig: ignoreLegacy });
      const labels = r.findings.filter((f) => f.details?.ruleId === 'label');
      expect(labels.map((f) => [f.target, f.gating, f.suppressedBy?.pattern])).toEqual(
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n): [string, boolean, string] => [`label #l${n}`, false, 'label .legacy']),
      );
      expect(labels.some((f) => 'omittedNodes' in (f.details ?? {}))).toBe(false);
      expect(r.findings.filter((f) => f.gating).map((f) => f.target)).toEqual([]);
      expect(r.warnings).toEqual([]);
    });
  });

  it('raises nothing on a clean form', async () => {
    const r = await run('clean-form.html');
    expect(summarize(r)).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('marks findings suppressed by rule id, or by rule id plus selector', async () => {
    const byRule = await run('trigger-unlabelled-input.html', { checksConfig: { a11y: { ignore: [{ pattern: 'label' }] } } });
    expect(byRule.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: 'label' } });
    const bySelector = await run('trigger-unlabelled-input.html', { checksConfig: { a11y: { ignore: [{ pattern: 'label form' }] } } });
    expect(bySelector.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: 'label form' } });
    const other = await run('trigger-unlabelled-input.html', { checksConfig: { a11y: { ignore: [{ pattern: 'label #other' }] } } });
    expect(other.findings[0]).toMatchObject({ gating: true });
  });
});
