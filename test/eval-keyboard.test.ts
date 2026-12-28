/** The keyboard section of `eval`: scored apart from the gate, on both fixtures. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gateKeyboard, KEYBOARD_RULE_IDS, lintManifest, scoreKeyboard, scoreRun, type EvalFinding, type ManifestItem, type ScorePage } from '../scripts/eval-score.ts';

const item = (over: Partial<ManifestItem> = {}): ManifestItem => ({ id: 'bug-unreachable', route: '/', check: 'keyboard', expected: 'finding', modes: ['crawl', 'run'], match: { rule: 'unreachable' }, ...over });
const found = (route: string, ruleId: string, message: string): EvalFinding => ({ source: 'keyboard', route, viewports: [1440], status: 'new', gating: false, message, details: { ruleId } });
const pages: ScorePage[] = ['/', '/a'].map((route) => ({ route, viewport: 1440, status: 200 }));
const report = (findings: EvalFinding[]) => ({ findings, pages, summary: { exitCode: 1 } });

describe('the keyboard section of eval', () => {
  it('counts a found bug and fails on a finding that nobody planted', () => {
    const score = scoreKeyboard(report([found('/', 'unreachable', 'a mouse can'), found('/a', 'focus-trap', 'stays inside')]), [item()], 'run');
    expect(score).toMatchObject({ applicable: 1, found: ['bug-unreachable'], missed: [] });
    expect(gateKeyboard(score)).toEqual({ pass: false, reasons: ['1 keyboard false positive(s): focus-trap /a stays inside'] });
  });

  it('keeps keyboard findings and items out of the gate score', () => {
    const opts = { mode: 'run' as const, flows: false, model: false };
    expect(scoreRun(report([found('/', 'unreachable', 'a mouse can')]), [item()], opts)).toEqual(scoreRun(report([]), [], opts));
  });

  it('knows the rules of the check, and refuses an item without one', () => {
    expect(KEYBOARD_RULE_IDS).toEqual(['unreachable', 'invisible-focus', 'focus-trap']);
    expect(lintManifest([item({ match: { messageIncludes: 'mouse' } })])).toEqual(['manifest item bug-unreachable: a keyboard item needs match.rule, one of unreachable, invisible-focus, focus-trap']);
  });

  it('has a planted case and a trap for every rule in buggy-shop', () => {
    const manifest = JSON.parse(readFileSync(new URL('../fixtures/buggy-shop/manifest.json', import.meta.url), 'utf8')) as ManifestItem[];
    const rulesOf = (expected: string) => [...new Set(manifest.filter((i) => i.check === 'keyboard' && i.expected === expected && i.modes.join() === 'crawl,run').map((i) => i.match?.rule))].sort();
    expect(rulesOf('finding')).toEqual([...KEYBOARD_RULE_IDS].sort());
    expect(rulesOf('no-finding')).toEqual([...KEYBOARD_RULE_IDS].sort());
  });
});
