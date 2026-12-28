/** `CheckPlugin.judgeRun`: what a check takes back, or says only of the run as a whole, once its last page is done (D582). */
import { describe, expect, it } from 'vitest';
import { applyRunRules, type CheckPlugin, type PlacedFinding } from '../src/index';

const finding = (route: string): PlacedFinding => ({ checkId: 'page-basics', severity: 'low', gating: false, message: route, target: 'x', route, url: `http://app.test${route}`, viewport: 375, evidence: {} });
const looked = { checks: ['page-basics'], rulesOff: [] };

describe('applyRunRules and judgeRun', () => {
  it('hands each check the findings and the pages of the run, and keeps what it gives back', () => {
    const check = {
      id: 'page-basics',
      judgeRun: (findings: readonly PlacedFinding[], pages: ReadonlyArray<{ facts: readonly string[] }>) => [...findings.filter((f) => f.route !== '/a'), ...pages.flatMap((p) => p.facts.map(finding))],
    } as unknown as CheckPlugin;
    const judged = applyRunRules([check], [{ facts: ['/c'] }], [finding('/a'), finding('/b')], looked);
    expect(judged.findings.map((f) => f.route)).toEqual(['/b', '/c']);
    expect(judged.looked).toEqual(looked);
  });
});
