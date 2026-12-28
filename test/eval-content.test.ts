/** The content section of `eval`: scored apart from the gate, on both fixtures, with a planted case and a trap for each rule. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTENT_RULE_IDS, gateContent, lintManifest, scoreContent, scoreRun, type EvalFinding, type ManifestItem, type ScorePage } from '../scripts/eval-score.ts';

const item = (over: Partial<ManifestItem> = {}): ManifestItem => ({ id: 'bug-nan', route: '/', check: 'content', expected: 'finding', modes: ['crawl', 'run'], match: { rule: 'raw-value', messageIncludes: 'Total' }, ...over });
const found = (route: string, ruleId: string, message: string): EvalFinding => ({ source: 'content', route, viewports: [375], status: 'new', gating: false, message, selector: 'p', details: { ruleId } });
const pages: ScorePage[] = ['/', '/a'].map((route) => ({ route, viewport: 375, status: 200 }));
const report = (findings: EvalFinding[]) => ({ findings, pages, summary: { exitCode: 1 } });

describe('the content section of eval', () => {
  it('counts a found bug and fails on a finding that nobody planted', () => {
    const score = scoreContent(report([found('/', 'raw-value', '"Total: NaN"'), found('/a', 'stuck-loading', 'still loading')]), [item()], 'run');
    expect(score).toMatchObject({ applicable: 1, found: ['bug-nan'], missed: [] });
    expect(gateContent(score)).toEqual({ pass: false, reasons: ['1 content false positive(s): stuck-loading /a still loading'] });
  });

  it('keeps content findings and items out of the gate score', () => {
    const opts = { mode: 'run' as const, flows: false, model: false };
    expect(scoreRun(report([found('/', 'raw-value', '"Total: NaN"')]), [item()], opts)).toEqual(scoreRun(report([]), [], opts));
  });

  it('refuses a content item without a known rule', () => {
    expect(lintManifest([item({ match: { messageIncludes: 'Total' } })])).toEqual([`manifest item bug-nan: a content item needs match.rule, one of ${CONTENT_RULE_IDS.join(', ')}`]);
  });

  it('has a planted case and a trap for every rule in buggy-shop, for both modes', () => {
    const manifest = JSON.parse(readFileSync(new URL('../fixtures/buggy-shop/manifest.json', import.meta.url), 'utf8')) as ManifestItem[];
    const rulesOf = (expected: string) => manifest.filter((i) => i.check === 'content' && i.expected === expected && i.modes.join() === 'crawl,run').map((i) => i.match?.rule).sort();
    expect(rulesOf('finding')).toEqual([...CONTENT_RULE_IDS].sort());
    expect(rulesOf('no-finding')).toEqual([...CONTENT_RULE_IDS].sort());
  });
});
