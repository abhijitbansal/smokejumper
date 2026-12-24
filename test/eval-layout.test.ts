import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LAYOUT_RULE_IDS, gateLayout, lintManifest, scoreLayout, scoreRun, type EvalFinding, type ManifestItem, type ScorePage } from '../scripts/eval-score.ts';

const item = (over: Partial<ManifestItem> = {}): ManifestItem => ({ id: 'bug-covered', route: '/', check: 'layout', expected: 'finding', modes: ['crawl', 'run'], match: { rule: 'covered', messageIncludes: 'Buy' }, ...over });
const layoutFinding = (route: string, ruleId: string, message: string): EvalFinding => ({ source: 'layout', route, viewports: [375], status: 'new', gating: false, message, selector: 'div', details: { ruleId } });
const pages: ScorePage[] = ['/', '/a'].map((route) => ({ route, viewport: 375, status: 200 }));
const report = (findings: EvalFinding[]) => ({ findings, pages, summary: { exitCode: 1 } });

describe('the layout section of eval', () => {
  it('counts a found bug and fails on a finding that nobody planted', () => {
    const score = scoreLayout(report([layoutFinding('/', 'covered', 'covers "Buy"'), layoutFinding('/a', 'spills', 'runs over')]), [item()], 'run');
    expect(score).toMatchObject({ applicable: 1, found: ['bug-covered'], missed: [] });
    expect(gateLayout(score)).toEqual({ pass: false, reasons: ['1 layout false positive(s): spills /a runs over'] });
  });

  it('fails when the planted bug is not found', () => {
    expect(gateLayout(scoreLayout(report([]), [item()], 'run')).reasons).toEqual(['layout recall 0%, missed: bug-covered']);
  });

  it('keeps layout findings and items out of the gate score', () => {
    const opts = { mode: 'run' as const, flows: false, model: false };
    expect(scoreRun(report([layoutFinding('/', 'covered', 'covers "Buy"')]), [item()], opts)).toEqual(scoreRun(report([]), [], opts));
  });

  it('refuses a layout item without a known rule', () => {
    expect(lintManifest([item({ match: { messageIncludes: 'Buy' } })])).toEqual([`manifest item bug-covered: a layout item needs match.rule, one of ${LAYOUT_RULE_IDS.join(', ')}`]);
  });

  it('scores the cookie bar over the button of the held-out app, which no check found before', () => {
    const manifest = JSON.parse(readFileSync(new URL('../fixtures/held-out-vite/manifest.json', import.meta.url), 'utf8')) as ManifestItem[];
    const planted = manifest.find((i) => i.id === 'bug-cookie-banner-covers-cta');
    expect(planted).toMatchObject({ check: 'layout', match: { rule: 'covered', messageIncludes: 'Start a project' } });
    expect(planted?.pending).toBeUndefined();
  });
});
