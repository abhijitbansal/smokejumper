import { describe, expect, it } from 'vitest';
import { problemsOf, type Needs } from '../scripts/ci-verify.ts';

const ok = { result: 'success', outputs: {} };
const skipped = { result: 'skipped', outputs: {} };
const plan = (run: unknown, result = 'success') => ({ result, outputs: { run: typeof run === 'string' ? run : JSON.stringify(run) } });
const all = (over: Partial<Needs> = {}): Needs => ({ plan: plan(['unit', 'types', 'browser', 'eval']), unit: ok, types: ok, browser: ok, eval: ok, ...over });
const texts = (over: Partial<Needs> = {}): Needs => ({ plan: plan(['unit']), unit: ok, types: skipped, browser: skipped, eval: skipped, ...over });

describe('problemsOf, the one required check of a pull request', () => {
  it('passes when every job of the plan passed, and when the plan left the others out', () => {
    expect(problemsOf(all())).toEqual([]);
    expect(problemsOf(texts())).toEqual([]);
  });

  it.each(['failure', 'cancelled', 'skipped', 'something-new', ''])('fails on a planned job that ended as %j', (result) => {
    expect(problemsOf(all({ browser: { result, outputs: {} } }))).toEqual([`browser: planned, but it ended as ${JSON.stringify(result)}`]);
  });

  it('fails on a job that ran though the plan left it out, because then the plan and the workflow disagree', () => {
    expect(problemsOf(texts({ eval: ok }))).toEqual(['eval: not planned, but it ended as "success"']);
  });

  // every job after a broken plan is skipped, which must never read as "nothing to do"
  it.each(['failure', 'cancelled', 'skipped'])('fails when the plan itself ended as %j and the rest was skipped', (result) => {
    expect(problemsOf(texts({ plan: plan(['unit'], result) }))).toEqual([`plan: ended as ${JSON.stringify(result)}, so nothing says what had to run`]);
  });

  it.each([
    ['no output', ''],
    ['no JSON', '[unit'],
    ['no list', '{"unit":true}'],
    ['an empty list', '[]'],
    ['a list without the unit tests', '["types"]'],
    ['a list with something else than names', '["unit",1]'],
  ])('fails when the plan gives %s', (_name, run) => {
    expect(problemsOf(texts({ plan: plan(run) }))).toEqual([`plan: its list of jobs cannot be used: ${JSON.stringify(run)}`]);
  });

  it('fails on a planned job that the workflow does not wait for', () => {
    expect(problemsOf(all({ plan: plan(['unit', 'types', 'browser', 'eval', 'bench']) }))).toEqual(['bench: planned, but verify does not wait for it']);
  });

  it('fails when there is no plan at all', () => {
    expect(problemsOf({ unit: ok })).toEqual(['plan: ended as "missing", so nothing says what had to run']);
  });

  it('names every job that failed', () => {
    expect(problemsOf(all({ unit: { result: 'failure', outputs: {} }, eval: { result: 'cancelled', outputs: {} } }))).toHaveLength(2);
  });
});
