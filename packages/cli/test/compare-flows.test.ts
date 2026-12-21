import { fc, it } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import type { FlowResult } from '@smokejumper/core';
import { notCheckedOf } from '../src/compare/notes';
import { recordOf, type RunRec } from '../src/compare/record';
import { classify, compareRuns } from '../src/compare/rule';
import { finding, flow, run } from './compare-fixture';
import { built, compareBuilt, NOW, shape, THEN, type BuiltPage } from './compare-built';

/**
 * A flow is a spec and a flow id (finding F4): two specs of one route can have a flow of one id, and the comparison asks of a flow
 * what it asked of the flow of the same spec. Examples over reports that a run makes, examples over the digest, and a property over
 * every outcome of two specs in either order of the report.
 */
const NUMBER_OF_RUNS = 1500;
const PASSES = ['passed', 'passed', 'passed'] as const;

/** A flow of a spec, with the status of each of its steps. */
function flowOf(specId: string, status: FlowResult['status'], steps: Array<FlowResult['steps'][number]['status']>): FlowResult {
  return {
    specId,
    route: '/p/[id]',
    flowId: 'buy',
    viewport: 375,
    status,
    attempts: 1,
    steps: steps.map((s, index) => ({ index, text: `step ${index}`, status: s })),
    modelCalls: 0,
    durationMs: 1,
  };
}

const spec = (specId: string, kind: 'page' | 'flows', over: Partial<BuiltPage> = {}): BuiltPage => ({ route: '/p/[id]', w: 375, path: specId === 'A' ? '/p/1' : '/p/2', specId, kind, ...over });
const boom = { target: 'boom', message: 'boom at step 3 of B', gating: false };
/** both specs are of /p/[id] and have a flow `buy`; B had a problem on its flows pass then */
const thenRun = (flows: FlowResult[]) => built(THEN, [spec('A', 'page'), spec('B', 'page'), spec('A', 'flows'), spec('B', 'flows', { raws: [boom] })], { flows });
const nowRun = (flows: FlowResult[]) => built(NOW, [spec('A', 'page'), spec('B', 'page'), spec('A', 'flows'), spec('B', 'flows')], { flows });

describe('finding F4, over reports that a run makes', () => {
  it.each([
    ['B stands before A in the report', [flowOf('B', 'passed', [...PASSES]), flowOf('A', 'passed', [...PASSES])], [flowOf('B', 'failed', ['failed']), flowOf('A', 'passed', [...PASSES])]],
    ['A stands before B in the report', [flowOf('A', 'passed', [...PASSES]), flowOf('B', 'passed', [...PASSES])], [flowOf('A', 'passed', [...PASSES]), flowOf('B', 'failed', ['failed'])]],
  ])('B passed then and stops at step 1 now, A passes in both; %s: the problem of B is not checked, never fixed', (_name, thenFlows, nowFlows) => {
    const c = shape(compareBuilt(thenRun(thenFlows), nowRun(nowFlows)));
    expect(c).toMatchObject({ fixed: [], notChecked: 1 });
  });

  it('the digest records the spec of each flow and the file of the spec that found a finding', () => {
    const flowFinding = { checkId: 'flow' as const, target: 'buy step 2', message: 'step 2 of buy failed', details: { flowId: 'buy' }, evidence: { specFile: 'specs/b.md' } };
    const report = built(THEN, [spec('A', 'page'), spec('B', 'flows', { raws: [flowFinding] })], { flows: [flowOf('A', 'passed', [...PASSES]), flowOf('B', 'failed', ['failed'])] });
    const rec = recordOf(report);
    expect(rec.flows.map((f) => [f.specId, f.flowId])).toEqual([['A', 'buy'], ['B', 'buy']]);
    expect(rec.findings.map((f) => [f.source, f.flowId, f.specFile])).toEqual([['flow', 'buy', 'specs/b.md']]);
  });

  it('a flow finding of spec B is not paired with a flow finding of spec A that has the same route and flow id', () => {
    const find = (file: string, target: string) => ({ checkId: 'flow' as const, target, message: `${target} failed`, details: { flowId: 'buy' }, evidence: { specFile: file } });
    const then = built(THEN, [spec('A', 'flows', { raws: [find('specs/a.md', 'step 2')] }), spec('B', 'flows')], { flows: [flowOf('A', 'failed', ['failed']), flowOf('B', 'failed', ['failed'])] });
    const now = built(NOW, [spec('A', 'flows'), spec('B', 'flows', { raws: [find('specs/b.md', 'step 3')] })], { flows: [flowOf('A', 'failed', ['failed']), flowOf('B', 'failed', ['failed'])] });
    expect(shape(compareBuilt(then, now)).still).toBe(0);
  });

  it('control: the same spec file with another step that failed is one flow finding that changed', () => {
    const find = (target: string) => ({ checkId: 'flow' as const, target, message: `${target} failed`, details: { flowId: 'buy' }, evidence: { specFile: 'specs/a.md' } });
    const then = built(THEN, [spec('A', 'flows', { raws: [find('step 2')] })], { flows: [flowOf('A', 'failed', ['failed'])] });
    const now = built(NOW, [spec('A', 'flows', { raws: [find('step 3')] })], { flows: [flowOf('A', 'failed', ['failed'])] });
    expect(shape(compareBuilt(then, now)).still).toBe(1);
  });

  it('control: B runs to its end in both orders of the report, so its problem is fixed', () => {
    const both = [flowOf('B', 'passed', [...PASSES]), flowOf('A', 'passed', [...PASSES])];
    expect(shape(compareBuilt(thenRun(both), nowRun(both)))).toMatchObject({ fixed: ['/p/[id] boom at step 3 of B'], notChecked: 0 });
  });
});

// Over the digest, as the rule reads it.

function thenResult(then: RunRec, now: RunRec): { result: string; why?: string } {
  const outcome = classify(then, now).before.find((o) => o.finding.id === 'f1');
  if (outcome === undefined) throw new Error('no earlier finding f1');
  return outcome.why === undefined ? { result: outcome.result } : { result: outcome.result, why: outcome.why };
}

const F = (over: Parameters<typeof finding>[0] = {}) => finding({ id: 'f1', ...over });
const same = { routes: ['/a'], widths: [375] };
const ofSpec = (specId: string, over: Parameters<typeof flow>[2] = {}) => flow('/a', 375, { flowId: 'buy', specId, ...over });
const stopped = (reached: number) => ({ finished: false, reached });
const FLOW_NOT_CHECKED = { result: 'not-checked', why: 'flow' };

describe('finding F4, over the digest', () => {
  it.each<[string, () => [RunRec, RunRec], { result: string; why?: string }]>([
    [
      'two specs share a flow id; the one that saw the problem stopped at step 1 now while the other ran to its end: not checked, whichever stands first in the report',
      () => [run({ ...same, findings: [F()], flows: [ofSpec('a'), ofSpec('b')] }), run({ ...same, flows: [ofSpec('b', stopped(0)), ofSpec('a')] })],
      FLOW_NOT_CHECKED,
    ],
    [
      'the same two specs with the other order of the report: not checked',
      () => [run({ ...same, findings: [F()], flows: [ofSpec('a'), ofSpec('b')] }), run({ ...same, flows: [ofSpec('a'), ofSpec('b', stopped(0))] })],
      FLOW_NOT_CHECKED,
    ],
    [
      'a spec that ran now is not the spec that ran then: the flow of the earlier spec was not run, so not checked',
      () => [run({ ...same, findings: [F()], flows: [ofSpec('a')] }), run({ ...same, flows: [ofSpec('b')] })],
      FLOW_NOT_CHECKED,
    ],
    [
      'both specs ran to their ends in both runs: fixed (control)',
      () => [run({ ...same, findings: [F()], flows: [ofSpec('a'), ofSpec('b')] }), run({ ...same, flows: [ofSpec('b'), ofSpec('a')] })],
      { result: 'fixed' },
    ],
    [
      'the flow finding of a spec whose flow id another spec of the route has too: not checked while the other flow did not finish',
      () => [
        run({ ...same, findings: [F({ source: 'flow', flowId: 'buy', specFile: 'specs/a.md' })], flows: [ofSpec('a', stopped(1)), ofSpec('b')] }),
        run({ ...same, flows: [ofSpec('a'), ofSpec('b', stopped(1))] }),
      ],
      FLOW_NOT_CHECKED,
    ],
    [
      'the flow finding of the spec, when every flow of that id finished now: fixed (control)',
      () => [
        run({ ...same, findings: [F({ source: 'flow', flowId: 'buy', specFile: 'specs/a.md' })], flows: [ofSpec('a', stopped(1)), ofSpec('b')] }),
        run({ ...same, flows: [ofSpec('a'), ofSpec('b')] }),
      ],
      { result: 'fixed' },
    ],
  ])('%s', (_name, build, result) => {
    const [then, now] = build();
    expect(thenResult(then, now).result).toBe(result.result);
    if (result.why !== undefined) expect(thenResult(then, now).why).toBe(result.why);
  });

  it('two flow findings of one route and one flow id in two spec files are not one finding that changed its message', () => {
    const [a, b] = [
      F({ id: 'f1', source: 'flow', flowId: 'buy', specFile: 'specs/a.md', fingerprint: 'fp-then', groupKey: 'gk-then' }),
      F({ id: 'f2', source: 'flow', flowId: 'buy', specFile: 'specs/b.md', fingerprint: 'fp-now', groupKey: 'gk-now' }),
    ];
    const then = run({ ...same, findings: [a], flows: [ofSpec('a', stopped(1)), ofSpec('b', stopped(1))] });
    const now = run({ ...same, findings: [b], flows: [ofSpec('a', stopped(1)), ofSpec('b', stopped(1))] });
    expect(compareRuns(then, now).still).toBe(0);
  });

  it('control: the same flow finding in the same spec file with another fingerprint is one finding that changed its message', () => {
    const [a, b] = [
      F({ id: 'f1', source: 'flow', flowId: 'buy', specFile: 'specs/a.md', fingerprint: 'fp-then', groupKey: 'gk-then' }),
      F({ id: 'f2', source: 'flow', flowId: 'buy', specFile: 'specs/a.md', fingerprint: 'fp-now', groupKey: 'gk-now' }),
    ];
    const then = run({ ...same, findings: [a], flows: [ofSpec('a', stopped(1))] });
    const now = run({ ...same, findings: [b], flows: [ofSpec('a', stopped(1))] });
    expect(compareRuns(then, now).still).toBe(1);
  });
});

describe('finding F4, in the count of flows that did not get as far', () => {
  it('two specs of one route with one flow id, both lost: two flows, not one', () => {
    const then = run({ ...same, flows: [ofSpec('a'), ofSpec('b')] });
    const now = run({ ...same, flows: [] });
    expect(notCheckedOf(then, now, { notChecked: 0 }).flows).toBe(2);
  });

  it('control: one of the two specs lost: one flow', () => {
    const then = run({ ...same, flows: [ofSpec('a'), ofSpec('b')] });
    const now = run({ ...same, flows: [ofSpec('a')] });
    expect(notCheckedOf(then, now, { notChecked: 0 }).flows).toBe(1);
  });

  it('a flow of one spec at two widths is one flow', () => {
    const wide = flow('/a', 1440, { flowId: 'buy', specId: 'a' });
    const then = run({ routes: ['/a'], widths: [375, 1440], flows: [ofSpec('a'), wide] });
    const now = run({ routes: ['/a'], widths: [375, 1440], flows: [] });
    expect(notCheckedOf(then, now, { notChecked: 0 }).flows).toBe(1);
  });
});

// Over every outcome of two specs that share a flow id.

const FLOW_STATES = ['absent', 'end', 'stopped'] as const;
type FlowState = (typeof FLOW_STATES)[number];
const SPECS = ['A', 'B'] as const;

function flowsOfState(specId: string, state: FlowState): FlowResult[] {
  if (state === 'absent') return [];
  return state === 'end' ? [flowOf(specId, 'passed', [...PASSES])] : [flowOf(specId, 'failed', ['failed'])];
}

/** B has a problem on its pages in the earlier run only; both specs have a page and a flows pass in both runs, in the order given */
function flowRun(id: string, states: Record<(typeof SPECS)[number], FlowState>, order: readonly (typeof SPECS)[number][], withProblem: boolean) {
  const pageOf = (specId: string, kind: 'page' | 'flows'): BuiltPage => spec(specId, kind, withProblem && specId === 'B' && kind === 'flows' ? { raws: [boom] } : {});
  return built(id, order.flatMap((s) => [pageOf(s, 'page'), pageOf(s, 'flows')]), { flows: order.flatMap((s) => flowsOfState(s, states[s])) });
}

/** a flow got as far as another: it ran to the end, or it stopped at the same step or later; a flow the earlier run did not start asks nothing */
const gotAsFar = (now: FlowState, then: FlowState): boolean => then === 'absent' || now === 'end' || (then === 'stopped' && now === 'stopped');

describe('finding F4, over any outcome of two specs that share a flow id, in any order of the report', () => {
  const state = fc.constantFrom(...FLOW_STATES);
  const states = fc.record({ A: state, B: state });
  const order = fc.constantFrom<Array<(typeof SPECS)[number]>>(['A', 'B'], ['B', 'A']);

  it.prop([states, states, order, order], { numRuns: NUMBER_OF_RUNS })(
    'a problem found on the pages of the route is fixed exactly when every flow of every spec of the route got as far as it did, and not checked otherwise',
    (a, b, thenOrder, nowOrder) => {
      const c = compareBuilt(flowRun(THEN, a, thenOrder, true), flowRun(NOW, b, nowOrder, false));
      const asFar = SPECS.every((s) => gotAsFar(b[s], a[s]));
      expect({ fixed: c.fixed.length, notChecked: c.notChecked }).toEqual(asFar ? { fixed: 1, notChecked: 0 } : { fixed: 0, notChecked: 1 });
    },
  );

  it('control of the oracle: B stops at its first step now while A runs to the end in both runs, in either order of the report', () => {
    for (const order of [['A', 'B'], ['B', 'A']] as const) {
      const c = compareBuilt(flowRun(THEN, { A: 'end', B: 'end' }, order, true), flowRun(NOW, { A: 'end', B: 'stopped' }, order, false));
      expect({ fixed: c.fixed.length, notChecked: c.notChecked }).toEqual({ fixed: 0, notChecked: 1 });
    }
  });

  it('control of the oracle: both specs run to their ends in both runs, in either order of the report: fixed', () => {
    for (const order of [['A', 'B'], ['B', 'A']] as const) {
      const c = compareBuilt(flowRun(THEN, { A: 'end', B: 'end' }, order, true), flowRun(NOW, { A: 'end', B: 'end' }, order, false));
      expect({ fixed: c.fixed.length, notChecked: c.notChecked }).toEqual({ fixed: 1, notChecked: 0 });
    }
  });
});
