import { describe, expect, it } from 'vitest';
import type { AskedSpec, FlowResult, Report } from '@smokejumper/core';
import { PERF_BUDGET_RULES, type PerfBudgets } from '@smokejumper/spec';
import { BUDGET_KEYS } from '../src/compare/asked-rule';
import { recordOf } from '../src/compare/record';
import { built,compareBuilt, NOW, THEN, type BuiltPage } from './compare-built';

// "Fixed" is said only when the later run still asked for the thing that failed (D419): a budget, a step or an expectation that is
// gone from the spec, and a flow that ran to its end with fewer steps than the earlier run got through.

/** A spec as `run.asked` records it. */
const asked = (over: Partial<AskedSpec> = {}): AskedSpec => ({
  id: 'home', route: '/a', run: 'yes', status: 'approved', flows: [], invariants: [], ignores: [], digest: 'd', ...over,
});

const recorded = (report: Report, specs: AskedSpec[], more = 0): Report => ({ ...report, run: { ...report.run, asked: { specs, more } } });

/** One result of the earlier or the later findings, with why it was not looked for. */
const told = (outcomes: ReadonlyArray<{ result: string; why?: string }>): string[] => outcomes.map((o) => (o.why === undefined ? o.result : `${o.result}: ${o.why}`));

const passAt = (over: Partial<BuiltPage> = {}): BuiltPage => ({ route: '/a', w: 375, specId: 'home', ...over });

/** A run of the spec of `/a` with these budgets; with `lcpMs` over them the run has the budget finding. */
const budgetRun = (id: string, budgets: PerfBudgets | undefined, lcpMs: number, over: Partial<AskedSpec> = {}): Report =>
  recorded(built(id, [passAt({ ...(budgets ? { budgets } : {}), lcpMs })]), [asked({ ...(budgets ? { budgets } : {}), ...over })]);

const SLOW = 3000;
const FAST = 500;
const LCP: PerfBudgets = { lcpMs: 1000 };

describe('run.asked of a report that is read', () => {
  it('is input: every text of it is redacted and cut again', () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_X0zQ0GQ0E';
    const long = 'x'.repeat(5000);
    const report = recorded(built(THEN, [passAt()]), [asked({ invariants: [long, `use ${token}`], flows: [{ id: 'f', steps: [long] }] })]);

    const got = recordOf(report).asked?.specs[0];

    expect(got?.invariants[0]?.length).toBeLessThan(450);
    expect(got?.flows[0]?.steps[0]?.length).toBeLessThan(450);
    expect(JSON.stringify(got)).not.toContain(token);
  });
});

describe('a budget finding', () => {
  it('is not fixed when the later spec has no such budget, though the page is as slow as before', () => {
    const c = compareBuilt(budgetRun(THEN, LCP, SLOW), budgetRun(NOW, undefined, SLOW));
    expect(told(c.before)).toEqual(['not-checked: spec']);
    expect(c.fixed).toEqual([]);
  });

  it('is not fixed when the later spec keeps another budget only', () => {
    const c = compareBuilt(budgetRun(THEN, LCP, SLOW), budgetRun(NOW, { requests: 50 }, SLOW));
    expect(told(c.before)).toEqual(['not-checked: spec']);
  });

  it('is fixed when the later spec still has the budget and the page is under it (control)', () => {
    const c = compareBuilt(budgetRun(THEN, LCP, SLOW), budgetRun(NOW, LCP, FAST));
    expect(told(c.before)).toEqual(['fixed']);
  });

  it('is not compared when the budget differs: a raised budget can hide it', () => {
    const c = compareBuilt(budgetRun(THEN, LCP, SLOW), budgetRun(NOW, { lcpMs: 9000 }, SLOW));
    expect(told(c.before)).toEqual(['not-compared']);
  });

  it.each([
    ['the later run', budgetRun(THEN, LCP, SLOW), built(NOW, [passAt({ lcpMs: FAST })])],
    ['the earlier run', built(THEN, [passAt({ budgets: LCP, lcpMs: SLOW })]), budgetRun(NOW, LCP, FAST)],
  ])('is not compared when %s did not record its specs', (_name, then, now) => {
    expect(told(compareBuilt(then, now).before)).toEqual(['not-compared']);
  });

  it('is not compared when the list of the later run is cut and does not hold the route', () => {
    const later = recorded(built(NOW, [passAt({ lcpMs: SLOW })]), [asked({ id: 'other', route: '/b' })], 4);
    expect(told(compareBuilt(budgetRun(THEN, LCP, SLOW), later).before)).toEqual(['not-compared']);
  });

  it('a spec that did not run does not ask for its budget', () => {
    const later = recorded(built(NOW, [passAt({ lcpMs: SLOW })]), [asked({ budgets: LCP, run: 'not-chosen' })]);
    expect(told(compareBuilt(budgetRun(THEN, LCP, SLOW), later).before)).toEqual(['not-checked: spec']);
  });

  it('of the later run is not seen before, not new, when the earlier spec had no such budget', () => {
    const c = compareBuilt(budgetRun(THEN, undefined, SLOW), budgetRun(NOW, LCP, SLOW));
    expect(told(c.after)).toEqual(['unseen: spec']);
    expect(c.fresh).toEqual([]);
  });

  it('of the later run is new when the earlier spec had the budget and the page was under it (control)', () => {
    const c = compareBuilt(budgetRun(THEN, LCP, FAST), budgetRun(NOW, LCP, SLOW));
    expect(told(c.after)).toEqual(['fresh']);
  });
});

describe('the budget rules of perf', () => {
  it('each has the key of the budget it reads, so that a new rule is not judged without one', () => {
    expect(Object.keys(BUDGET_KEYS)).toEqual([...PERF_BUDGET_RULES]);
  });
});

interface Flowing {
  steps: string[];
  /** the step that fails; `steps.length` is the expectation */
  failsAt?: number;
  expect?: string;
}

/** A flow as the report holds it: a flow that fails at a step has no step after it (the step loop stops there). */
function flowOf({ steps, failsAt, expect: expected }: Flowing): FlowResult {
  const ran = failsAt === undefined || failsAt >= steps.length ? steps : steps.slice(0, failsAt + 1);
  const judged = expected !== undefined && (failsAt === undefined || failsAt >= steps.length);
  return {
    specId: 'home', route: '/a', flowId: 'checkout', viewport: 375, status: failsAt === undefined ? 'passed' : 'failed', attempts: 1,
    steps: ran.map((text, index) => ({ index, text, status: index === failsAt ? 'failed' : 'passed' })),
    ...(judged ? { expect: { text: expected, status: failsAt === steps.length ? 'failed' : 'passed' } } : {}),
    modelCalls: 0, durationMs: 1,
  };
}

/** A run of one flow; a flow that fails has the finding the flow pass makes of it. */
function flowRun(id: string, flow: Flowing, raws: NonNullable<BuiltPage['raws']> = []): Report {
  const own = flow.failsAt === undefined
    ? []
    : [{ checkId: 'flow' as const, target: `flow:checkout:${flow.failsAt}`, message: 'Flow "checkout" failed', details: { flowId: 'checkout', stepIndex: flow.failsAt, attempts: 1 } }];
  return built(id, [passAt({ raws: [...own, ...raws] })], { flows: [flowOf(flow)] });
}

const PAY = ['open the cart', 'click Pay', 'wait for the receipt'];

describe('a flow finding, read from the flows of the two reports alone', () => {
  it.each<[string, Flowing, Flowing, string]>([
    ['the failing step was deleted', { steps: PAY, failsAt: 1 }, { steps: ['open the cart', 'wait for the receipt'] }, 'not-checked: spec'],
    ['the failing step was reworded', { steps: PAY, failsAt: 1 }, { steps: ['open the cart', 'click Buy', 'wait for the receipt'] }, 'not-checked: spec'],
    ['one of two equal steps was deleted, and the second one had failed', { steps: ['click Next', 'click Next'], failsAt: 1 }, { steps: ['click Next', 'see the end'] }, 'not-checked: spec'],
    ['the failing expectation was removed', { steps: PAY, expect: 'the total is $10', failsAt: 3 }, { steps: PAY }, 'not-checked: spec'],
    ['the failing expectation was reworded', { steps: PAY, expect: 'the total is $10', failsAt: 3 }, { steps: PAY, expect: 'a page shows' }, 'not-checked: spec'],
    ['the step is still asked for and passes (control)', { steps: PAY, failsAt: 1 }, { steps: PAY }, 'fixed'],
    ['another step was reworded (control)', { steps: PAY, failsAt: 1 }, { steps: ['open the basket', 'click Pay', 'wait for the receipt'] }, 'fixed'],
    ['the expectation is still asked for and holds (control)', { steps: PAY, expect: 'the total is $10', failsAt: 3 }, { steps: PAY, expect: 'the total is $10' }, 'fixed'],
  ])('%s', (_name, earlier, later, result) => {
    expect(told(compareBuilt(flowRun(THEN, earlier), flowRun(NOW, later)).before)).toEqual([result]);
  });

  it('of the later run is not seen before when the earlier flow did not have the step it failed at', () => {
    const c = compareBuilt(flowRun(THEN, { steps: PAY }), flowRun(NOW, { steps: [...PAY.slice(0, 2), 'check the total', PAY[2] as string], failsAt: 2 }));
    expect(told(c.after)).toEqual(['unseen: spec']);
  });

  it('of the later run is new when the earlier flow had the step and it passed (control)', () => {
    const c = compareBuilt(flowRun(THEN, { steps: PAY }), flowRun(NOW, { steps: PAY, failsAt: 1 }));
    expect(told(c.after)).toEqual(['fresh']);
  });
});

/** what a listener check finds on the way of a flow, and what the page pass alone finds */
const ON_THE_WAY = { checkId: 'console' as const, target: 'TypeError in the receipt' };
const OF_THE_PAGE = { checkId: 'overflow' as const, target: 'h1.title' };

describe('a flow that ran to its end with fewer steps than the earlier run got through', () => {
  it('did not get as far: what was found on its way is not checked', () => {
    const c = compareBuilt(flowRun(THEN, { steps: PAY }, [ON_THE_WAY]), flowRun(NOW, { steps: ['open the cart'] }));
    expect(told(c.before)).toEqual(['not-checked: flow']);
  });

  it('did not get as far after a failure either: it stopped at the third step, and now ends after one', () => {
    const c = compareBuilt(flowRun(THEN, { steps: PAY, failsAt: 2 }, [ON_THE_WAY]), flowRun(NOW, { steps: ['open the cart'] }));
    expect(told(c.before).sort()).toEqual(['not-checked: flow', 'not-checked: spec']);
  });

  it('leaves what the page pass alone finds as it is: fixed', () => {
    const c = compareBuilt(flowRun(THEN, { steps: PAY }, [OF_THE_PAGE]), flowRun(NOW, { steps: ['open the cart'] }));
    expect(told(c.before)).toEqual(['fixed']);
  });

  it('with as many steps as before, what was found on its way is fixed (control)', () => {
    const c = compareBuilt(flowRun(THEN, { steps: PAY }, [ON_THE_WAY]), flowRun(NOW, { steps: PAY }));
    expect(told(c.before)).toEqual(['fixed']);
  });

  it('in the earlier run: what a longer flow finds on its way is not seen before, and what the page pass finds is new', () => {
    const c = compareBuilt(flowRun(THEN, { steps: ['open the cart'] }), flowRun(NOW, { steps: PAY }, [ON_THE_WAY, OF_THE_PAGE]));
    expect(c.after.map((o) => `${o.finding.source} ${o.result}`).sort()).toEqual(['console unseen', 'overflow fresh']);
  });
});

// 0.10.0: a pull request from a fork has no login, so its crawl does not look at the page of a spec that signs in
describe('a later crawl that GitHub gave no secrets', () => {
  const signedIn = (run: AskedSpec['run']) => asked({ run, auth: 'user' });
  const crawl = (report: Report, run: AskedSpec['run']): Report => recorded({ ...report, run: { ...report.run, mode: 'crawl' } }, [signedIn(run)]);
  const earlier = () => crawl(budgetRun(THEN, LCP, SLOW), 'yes');

  it('does not call a finding fixed when the page of the spec was not loaded', () => {
    const c = compareBuilt(earlier(), crawl(built(NOW, [passAt({ route: '/login', specId: undefined })]), 'not-chosen'));
    expect(c.fixed).toEqual([]);
    expect(told(c.before)).toEqual([expect.stringMatching(/^not-checked/)]);
  });

  it('does not when the start page was loaded signed out either', () => {
    const c = compareBuilt(earlier(), crawl(built(NOW, [passAt({ specId: undefined })]), 'not-chosen'));
    expect(c.fixed).toEqual([]);
    expect(told(c.before)).toEqual([expect.stringMatching(/^not-checked/)]);
  });
});
