// Specs, flows, steps, expectations, invariants, ignore entries, budgets and status of `ComparedRun.coverage`, and the diff of each
// changed spec (D419).
import { describe, expect, it } from 'vitest';
import type { AskedSpec } from '@smokejumper/core';
import { at, between, lines, spec } from './compare-coverage-run';

const PAY = { id: 'pay', steps: ['open the cart', 'click Pay', 'wait'], expect: 'a receipt shows' };
const home = (over: Partial<AskedSpec> = {}): AskedSpec => spec('home', '/a', { flows: [PAY], invariants: ['one', 'two'], budgets: { lcpMs: 2000, requests: 50 }, ...over });
const change = (then: AskedSpec[], now: AskedSpec[], moreThen = 0, moreNow = 0) =>
  between([at('/a'), { asked: then, moreSpecs: moreThen }], [at('/a'), { asked: now, moreSpecs: moreNow }]);

describe('a spec', () => {
  it('that is unchanged says nothing', () => {
    expect(change([home()], [home()])).toMatchObject({ changes: [], specs: [], specsTotal: 0 });
  });

  it('that is gone while its route is still loaded is one change, not also its flows', () => {
    const got = change([home(), spec('extra', '/a', { flows: [PAY] })], [home()]);
    expect(lines(got)).toEqual(['less spec 1 extra spec-gone']);
    expect(got.specs.map((s) => [s.id, s.change])).toEqual([['extra', 'removed']]);
  });

  it('that is new is more', () => {
    const got = change([home()], [home(), spec('extra', '/a')]);
    expect(lines(got)).toEqual(['more spec 1 extra']);
    expect(got.specs.map((s) => [s.id, s.change])).toEqual([['extra', 'added']]);
  });

  it('that may be past the last recorded one is not called gone (near miss)', () => {
    const got = change([home(), spec('extra', '/a')], [home()], 0, 3);
    expect(got.changes).toEqual([]);
    expect(got.specs).toEqual([]);
  });

  it('not chosen for this call while its route was loaded is narrowed', () => {
    const got = change([home(), spec('extra', '/a')], [home(), spec('extra', '/a', { run: 'not-chosen' })]);
    expect(lines(got)).toEqual(['narrowed spec 1 extra not-chosen']);
  });

  it('left out by exclude while its route was loaded is less', () => {
    const got = change([home(), spec('extra', '/a')], [home(), spec('extra', '/a', { run: 'excluded' })]);
    expect(lines(got)).toEqual(['less spec 1 extra exclude']);
  });

  it('that ran in neither run changes its text without a change of coverage', () => {
    const got = change([home({ run: 'not-chosen' })], [home({ run: 'not-chosen', flows: [] })]);
    expect(got.changes).toEqual([]);
    expect(got.specs.map((s) => s.id)).toEqual(['home']);
  });
});

describe('flows, steps, expectations and invariants', () => {
  it('a flow that is gone is one change, a new one is more', () => {
    expect(lines(change([home()], [home({ flows: [] })]))).toEqual(['less flow home 1 pay']);
    expect(lines(change([home({ flows: [] })], [home()]))).toEqual(['more flow home 1 pay']);
  });

  it('steps taken out of a flow are counted, with their texts', () => {
    const got = change([home()], [home({ flows: [{ ...PAY, steps: ['open the cart'] }] })]);
    expect(lines(got)).toEqual(['less step home pay 2 click Pay|wait']);
  });

  it('a reworded step is no change of coverage, and one line out and one in', () => {
    const got = change([home()], [home({ flows: [{ ...PAY, steps: ['open the cart', 'press Pay', 'wait'] }] })]);
    expect(got.changes).toEqual([]);
    expect(got.specs[0]?.lines).toEqual([
      { sign: '-', part: 'step', flow: 'pay', text: 'click Pay' },
      { sign: '+', part: 'step', flow: 'pay', text: 'press Pay' },
    ]);
  });

  it('an expectation that is gone is less, a new one more, a reworded one neither', () => {
    const none = { id: 'pay', steps: PAY.steps };
    expect(lines(change([home()], [home({ flows: [none] })]))).toEqual(['less expect home pay 1 a receipt shows']);
    expect(lines(change([home({ flows: [none] })], [home()]))).toEqual(['more expect home pay 1 a receipt shows']);
    expect(change([home()], [home({ flows: [{ ...PAY, expect: 'the receipt is shown' }] })]).changes).toEqual([]);
  });

  it('an invariant that is gone is less', () => {
    expect(lines(change([home()], [home({ invariants: ['two'] })]))).toEqual(['less invariant home 1 one']);
    expect(change([home()], [home({ invariants: ['two', 'one'] })]).changes).toEqual([]);
  });

  it('says nothing of flows when a run was a crawl, which runs none (near miss)', () => {
    const got = between([at('/a'), { asked: [home()], run: { mode: 'crawl' } }], [at('/a'), { asked: [home({ flows: [], invariants: [] })], run: { mode: 'crawl' } }]);
    expect(got.changes).toEqual([]);
  });

  it('says nothing of the texts of a spec a report did not keep', () => {
    const got = change([home()], [home({ cut: true, flows: [], invariants: [] })]);
    expect(got.changes).toEqual([]);
    expect(got.specs).toEqual([expect.objectContaining({ id: 'home', change: 'changed', notStored: true, lines: [] })]);
  });

  it('says a text changed past what a report holds when the text was cut and only the digest differs', () => {
    const long = home({ invariants: ['x'.repeat(320)] });
    expect(change([long], [{ ...long, digest: 'other' }]).specs).toEqual([expect.objectContaining({ notStored: true, lines: [] })]);
  });

  it('does not say so of a spec whose texts are all whole (near miss)', () => {
    const got = change([home()], [{ ...home(), digest: 'other' }]).specs;

    expect(got).toEqual([expect.objectContaining({ change: 'changed', lines: [] })]);
    expect(got[0]).not.toHaveProperty('notStored');
  });
});

describe('ignore entries, budgets and status', () => {
  const ignore = [{ check: 'console', pattern: 'ResizeObserver', reason: 'a quirk' }];

  it('a new ignore entry is softer, a removed one stricter, another reason neither', () => {
    expect(lines(change([home()], [home({ ignores: ignore })]))).toEqual(['softer ignore home 1 console: ResizeObserver']);
    expect(lines(change([home({ ignores: ignore })], [home()]))).toEqual(['stricter ignore home 1 console: ResizeObserver']);
    expect(change([home({ ignores: ignore })], [home({ ignores: [{ ...ignore[0]!, reason: 'another' }] })]).changes).toEqual([]);
  });

  it('a budget raised or removed is softer, with both values', () => {
    const raised = change([home()], [home({ budgets: { lcpMs: 4000, requests: 50 } })]).changes;
    expect(raised).toEqual([expect.objectContaining({ effect: 'softer', kind: 'budget', subject: 'home', route: '/a', names: ['lcpMs'], then: '2000', now: '4000' })]);
    const removed = change([home()], [home({ budgets: { requests: 50 } })]).changes;
    expect(removed).toEqual([expect.objectContaining({ effect: 'softer', names: ['lcpMs'], then: '2000' })]);
    expect(removed[0]).not.toHaveProperty('now');
  });

  it('a budget lowered or added is stricter', () => {
    expect(lines(change([home()], [home({ budgets: { lcpMs: 1000, requests: 50, cls: 0.1 } })]))).toEqual(['stricter budget home 1 cls', 'stricter budget home 1 lcpMs']);
  });

  it('a spec moved back to draft is softer, the reverse stricter', () => {
    expect(change([home()], [home({ status: 'draft' })]).changes).toEqual([expect.objectContaining({ effect: 'softer', kind: 'status', subject: 'home', then: 'approved', now: 'draft' })]);
    expect(lines(change([home({ status: 'draft' })], [home()]))).toEqual(['stricter status home 1 home']);
  });
});

describe('the diff of a changed spec', () => {
  it('lists the lines by part, a flow with its steps in order', () => {
    const now = home({ flows: [], budgets: { requests: 50 }, status: 'draft', viewports: [375] });
    const [diff] = change([home()], [now]).specs;
    expect(diff?.lines.map((l) => `${l.sign} ${l.part} ${l.text}`)).toEqual([
      '- status approved', '+ status draft', '- size the sizes of the config', '+ size 375 px',
      '- flow pay', '- step open the cart', '- step click Pay', '- step wait', '- expect a receipt shows',
      '- budget lcpMs 2000',
    ]);
    expect(diff).toMatchObject({ id: 'home', route: '/a', change: 'changed', more: 0 });
  });

  it('cuts to forty lines and counts the rest, and to thirty specs', () => {
    const long = { id: 'f', steps: Array.from({ length: 60 }, (_, i) => `step ${i}`) };
    expect(change([home({ flows: [] })], [home({ flows: [long] })]).specs[0]).toMatchObject({ more: 21 });
    const many = Array.from({ length: 35 }, (_, i) => spec(`s${String(i).padStart(2, '0')}`, '/a'));
    const got = change(many, [home()]);
    expect(got.specs).toHaveLength(30);
    expect(got.specsTotal).toBe(36);
  });
});
