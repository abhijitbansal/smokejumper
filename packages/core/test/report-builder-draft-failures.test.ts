/** `summary.draftFailures`: what would fail the run if the draft specs were approved, so a page can say why a run passes (D449). */
import { describe, expect, it } from 'vitest';
import { buildReport } from '../src/index';
import { build, meta, outcome, raw, spec, type Raw } from './report-builder-helpers';

const specs = [spec('a', 'approved'), spec('d', 'draft'), spec('e', 'draft')];
const draft = (over: Partial<Raw> = {}): Raw => raw({ specId: 'd', route: '/d', ...over });
const journey = (specId: string, flowId: string): Raw => raw({ checkId: 'flow', specId, route: `/${specId}`, target: `flow:${flowId}:1` });

describe('buildReport: what would fail if the drafts were approved (D449)', () => {
  it('counts the draft specs, their findings and their failed journeys, and leaves the run passing', () => {
    const r = build(
      [draft({ target: 'x' }), draft({ target: 'y' }), draft({ target: 'x', viewport: 768 }), journey('d', 'buy'), journey('e', 'search')],
      specs,
    );
    expect(r.summary.draftFailures).toEqual({ specs: 2, findings: 2, journeys: 2 });
    expect(r.summary).toMatchObject({ gating: 0, exitCode: 0 });
  });

  it.each<[string, Raw]>([
    ['a finding the check does not gate', draft({ gating: false })],
    ['a finding a spec or the config ignores', draft({ suppressedBy: { pattern: '.card' } })],
    ['a finding of an approved spec', raw({ specId: 'a' })],
    ['a finding of a page with no spec', raw({ specId: undefined })],
  ])('does not count %s', (_label, one) => {
    expect(build([one], specs).summary).not.toHaveProperty('draftFailures');
  });

  it('does not count a finding the baseline already holds', () => {
    const first = build([draft()], specs);
    const known = { version: 1 as const, createdAt: meta.runId, entries: [{ fingerprint: first.findings[0]!.fingerprint, source: 'overflow' as const, route: '/d', message: 'm' }] };
    expect(build([draft()], specs, known).summary).not.toHaveProperty('draftFailures');
  });

  it('does not count a finding that also gates through an approved spec', () => {
    expect(build([raw({ specId: 'a', route: '/d' }), draft({ viewport: 768 })], specs).summary).not.toHaveProperty('draftFailures');
  });

  it('does not count a finding an ignore rule of the config takes out', () => {
    const r = buildReport(outcome([draft({ selector: '.card' })]), meta, {
      baseline: null,
      specs,
      ignore: { rules: [{ check: 'overflow', match: '.card', reason: 'known' }], entries: [] },
    });
    expect(r.findings[0]!.status).toBe('suppressed');
    expect(r.summary).not.toHaveProperty('draftFailures');
  });
});
