// Dark mode (D572, issue #16): which passes a page gets, and how the findings of two schemes are folded.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { screenPasses } from '../src/color-scheme';
import { carryOverEntries, fingerprint, writeBaseline, type Baseline } from '../src/index';
import { build, pageOf, raw, spec } from './report-builder-helpers';

const passes = (widths: number[], schemes?: Array<'light' | 'dark'>) =>
  screenPasses(widths, schemes).map((p) => `${p.width}${p.colorScheme ? ' dark' : ''}${p.beside ? ' beside' : ''}${p.widest ? ' widest' : ''}`);

describe('screenPasses', () => {
  it('is one pass for each width without the key, and with light alone', () => {
    expect(passes([375, 768, 1440])).toEqual(['375', '768', '1440 widest']);
    expect(passes([375, 768, 1440], ['light'])).toEqual(['375', '768', '1440 widest']);
  });

  it('adds dark at the narrowest and the widest width only, after every light pass', () => {
    expect(passes([768, 375, 1440], ['light', 'dark'])).toEqual(['768', '375', '1440 widest', '375 dark beside', '1440 dark beside']);
    expect(passes([768, 375, 1440], ['dark', 'light'])).toEqual(['768', '375', '1440 widest', '375 dark beside', '1440 dark beside']);
  });

  it('adds one dark pass for a page with one width', () => {
    expect(passes([375], ['light', 'dark'])).toEqual(['375 widest', '375 dark beside']);
  });

  it('runs dark alone at every width, as the passes that measure', () => {
    expect(passes([375, 768, 1440], ['dark'])).toEqual(['375 dark', '768 dark', '1440 dark widest']);
  });
});

const dark = { colorScheme: 'dark' as const };
const identityHash = (parts: string[]): string => createHash('sha256').update(parts.join('\u0000')).digest('hex');

describe('findings of two schemes', () => {
  it('keeps one finding for a fault seen in both, identical to the one of a light run', () => {
    const light = build([raw({ evidence: { screenshot: 'light.png' } })]);
    // the dark pass is at a narrower width and sorts first by everything but its scheme
    const both = build([raw({ viewport: 320, evidence: { screenshot: 'dark.png' }, ...dark }), raw({ evidence: { screenshot: 'light.png' } })]);
    expect(both.findings).toEqual([{ ...light.findings[0], viewports: [320, 375] }]);
  });

  it('names a finding seen only in dark, with a fingerprint that holds the scheme', () => {
    const light = build([raw()]).findings[0]!;
    const found = build([raw(dark), raw({ viewport: 1440, ...dark })]).findings;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ colorSchemes: ['dark'], viewports: [375, 1440] });
    expect(found[0]!.fingerprint).toBe(identityHash(['overflow', '/a', 'clip:.card', 'dark']));
    expect(found[0]!.id).toBe(found[0]!.fingerprint.slice(0, 12));
    expect(light.fingerprint).toBe(identityHash(['overflow', '/a', 'clip:.card']));
    expect(light.colorSchemes).toBeUndefined();
    expect(found[0]!.groupKey).not.toBe(light.groupKey);
    expect(fingerprint('overflow', '/a', 'clip:.card', 'dark')).toBe(found[0]!.fingerprint);
  });

  it('does not let a light baseline cover a dark-only finding, and takes a baseline of its own', () => {
    const specs = [spec('a', 'approved')];
    const baselineOf = (fp: string) => ({ version: 1 as const, createdAt: '2026-12-01T00:00:00.000Z', entries: [{ fingerprint: fp, source: 'overflow' as const, route: '/a', message: 'm' }] });
    const lightKnown = build([raw(dark)], specs, baselineOf(fingerprint('overflow', '/a', 'clip:.card')));
    expect(lightKnown.findings[0]).toMatchObject({ status: 'new', gating: true });
    const darkKnown = build([raw(dark)], specs, baselineOf(fingerprint('overflow', '/a', 'clip:.card', 'dark')));
    expect(darkKnown.findings[0]).toMatchObject({ status: 'baseline', gating: false });
  });

  describe('a baseline of a run of dark alone (D620)', () => {
    const specs = [spec('a', 'approved')];
    const accepted = async (first: ReturnType<typeof build>) =>
      writeBaseline(join(await makeTempDir('sj-base-'), 'b.json'), first.findings);
    const statusOf = (report: ReturnType<typeof build>) => report.findings.map((f) => [f.status, f.gating]);
    const withLight = (baseline: Baseline) => build([raw(), raw(dark)], specs, baseline, { pages: [pageOf(), pageOf(dark)] });

    it('covers the same fault once light is checked, and changes no light fingerprint', async () => {
      const baseline = await accepted(build([raw(dark)], specs, null, { pages: [pageOf(dark)] }));
      expect(statusOf(withLight(baseline))).toEqual([['baseline', false]]);
      expect(withLight(baseline).findings[0]!.fingerprint).toBe(identityHash(['overflow', '/a', 'clip:.card']));
    });

    it.each([
      ['answered 500', { status: 500 }],
      ['was refused', { status: 429, incomplete: ['refused'] }],
      ['did not finish the check', { incomplete: ['overflow'] }],
    ])('covers it too when the light pass %s, so light was not read', async (_name, over) => {
      const baseline = await accepted(build([raw(dark)], specs, null, { pages: [pageOf(over), pageOf(dark)] }));
      expect(statusOf(withLight(baseline))).toEqual([['baseline', false]]);
    });

    it('does not cover light when the run that accepted it checked light and saw no fault there', async () => {
      const baseline = await accepted(build([raw(dark)], specs, null, { pages: [pageOf(), pageOf(dark)] }));
      expect(statusOf(withLight(baseline))).toEqual([['new', true]]);
    });

    it('stops covering light once a new baseline checked light and saw no fault there', async () => {
      const baseline = await accepted(build([raw(dark)], specs, null, { pages: [pageOf(dark)] }));
      const ran = { run: { looked: { checks: ['overflow'], rulesOff: [] } }, pages: [pageOf()] };
      const { kept } = carryOverEntries(baseline, new Set(['/a']), false, () => false, ran);
      expect(kept).toEqual([{ fingerprint: fingerprint('overflow', '/a', 'clip:.card', 'dark'), source: 'overflow', route: '/a', message: 'm', colorSchemes: ['dark'] }]);
    });
  });

  it('counts a dark-only finding of a draft spec among the draft failures', () => {
    const report = build([raw({ gating: true, ...dark })], [spec('a', 'draft')]);
    expect(report.summary.draftFailures).toEqual({ specs: 1, findings: 1, journeys: 0 });
  });

  it('keeps the scheme on the page entry of a dark pass', () => {
    const report = build([], undefined, null, { pages: [pageOf(), pageOf(dark)] });
    expect(report.pages.map((p) => p.colorScheme)).toEqual([undefined, 'dark']);
  });
});
