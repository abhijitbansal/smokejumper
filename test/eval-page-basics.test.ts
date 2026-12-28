/** The page-basics section of `eval`: scored apart from the gate, on both fixtures. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PAGE_BASICS_RULES } from '../packages/spec/src/page-basics';
import { gatePageBasics, lintManifest, PAGE_BASICS_RULE_IDS, scorePageBasics, scoreRun, type EvalFinding, type ManifestItem, type ScorePage } from '../scripts/eval-score.ts';

const item = (over: Partial<ManifestItem> = {}): ManifestItem => ({ id: 'bug-title', route: '/', check: 'page-basics', expected: 'finding', modes: ['crawl', 'run'], match: { rule: 'missing-title' }, ...over });
const found = (route: string, ruleId: string, message: string): EvalFinding => ({ source: 'page-basics', route, viewports: [375], status: 'new', gating: false, message, details: { ruleId } });
const pages: ScorePage[] = ['/', '/a'].map((route) => ({ route, viewport: 375, status: 200 }));
const report = (findings: EvalFinding[]) => ({ findings, pages, summary: { exitCode: 1 } });

describe('the page-basics section of eval', () => {
  it('counts a found bug and fails on a finding that nobody planted', () => {
    const score = scorePageBasics(report([found('/', 'missing-title', 'no title'), found('/a', 'missing-icon', 'no icon')]), [item()], 'run');
    expect(score).toMatchObject({ applicable: 1, found: ['bug-title'], missed: [] });
    expect(gatePageBasics(score)).toEqual({ pass: false, reasons: ['1 page-basics false positive(s): missing-icon /a no icon'] });
  });

  it('keeps page-basics findings and items out of the gate score', () => {
    const opts = { mode: 'run' as const, flows: false, model: false };
    expect(scoreRun(report([found('/', 'missing-title', 'no title')]), [item()], opts)).toEqual(scoreRun(report([]), [], opts));
  });

  it('knows the rules of the check, and refuses an item without one', () => {
    expect(PAGE_BASICS_RULE_IDS).toEqual(PAGE_BASICS_RULES);
    expect(lintManifest([item({ match: { messageIncludes: 'title' } })])).toEqual([`manifest item bug-title: a page-basics item needs match.rule, one of ${PAGE_BASICS_RULE_IDS.join(', ')}`]);
  });

  it('has a trap for every rule in buggy-shop, and a planted case for every rule a site on this machine can show', () => {
    const manifest = JSON.parse(readFileSync(new URL('../fixtures/buggy-shop/manifest.json', import.meta.url), 'utf8')) as ManifestItem[];
    const rulesOf = (expected: string) => [...new Set(manifest.filter((i) => i.check === 'page-basics' && i.expected === expected && i.modes.join() === 'crawl,run').map((i) => i.match?.rule))].sort();
    // loopback is internal, so description, icon and link preview are never asked for there, and axe reports a missing language
    expect(rulesOf('finding')).toEqual(['missing-title', 'repeated-title']);
    expect(rulesOf('no-finding')).toEqual([...PAGE_BASICS_RULES].sort());
  });

  it('counts the title that every route of the held-out app shares as a fault of that app', () => {
    const manifest = JSON.parse(readFileSync(new URL('../fixtures/held-out-vite/manifest.json', import.meta.url), 'utf8')) as ManifestItem[];
    expect(manifest.filter((i) => i.check === 'page-basics').map((i) => [i.expected, i.route, i.match?.rule])).toEqual([['finding', '/', 'repeated-title']]);
  });
});
