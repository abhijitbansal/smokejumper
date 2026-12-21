/**
 * The words of a coverage comparison (D419), which the page, the terminal and the Markdown share: the headline by the verdicts
 * and by what changed, one line for every kind, effect and cause, the short counts, and the lines of a spec.
 */
import { describe, expect } from 'vitest';
import { fc, it } from '@fast-check/vitest';
import {
  changeGroups, changeLine, changeWords, checkedWords, coverageHeadline, shortCounts, specLineWords, specsNote, specTitle, softenedWords,
} from '../src/coverage-words';
import type { CoverageChange, CoverageEffect, CoverageKind, SpecDiff } from '../src/html/extras';
import { change, coverageOf, EXAMPLE } from './coverage-fixture';

const cart = { subject: 'cart', route: '/cart' };
const checkout = { ...cart, flow: 'checkout' };

describe('changeWords: the clause of one change, for every kind and effect that can occur', () => {
  it.each<[string, CoverageChange, string]>([
    ['one route left out by a glob', change('route', 'less', { cause: 'exclude' }), '1 route was left out by exclude'],
    ['routes left out by a glob', change('route', 'less', { count: 3, cause: 'exclude' }), '3 routes were left out by exclude'],
    ['one route whose spec was deleted', change('route', 'less', { cause: 'spec-gone' }), '1 route was left out because its spec was deleted'],
    ['routes whose specs were deleted', change('route', 'less', { count: 2, cause: 'spec-gone' }), '2 routes were left out because their specs were deleted'],
    ['a route whose spec was not chosen', change('route', 'less', { cause: 'not-chosen' }), '1 route was left out because its spec was not chosen'],
    ['routes of a run that stopped', change('route', 'less', { count: 2, cause: 'stopped' }), '2 routes were left out because the run stopped early'],
    ['routes past the page limit', change('route', 'less', { count: 4, cause: 'page-limit' }), '4 routes were left out by the page limit of the crawl'],
    ['one route gone for no known cause', change('route', 'less', { cause: 'unknown' }), '1 route is no longer found by the crawl'],
    ['routes gone for no known cause', change('route', 'less', { count: 2, cause: 'unknown' }), '2 routes are no longer found by the crawl'],
    ['routes gone with no cause at all', change('route', 'less', { count: 2 }), '2 routes were left out'],
    ['one route not chosen for this run', change('route', 'narrowed', { cause: 'not-chosen' }), '1 route was not chosen for this run'],
    ['routes not chosen for this run', change('route', 'narrowed', { count: 2 }), '2 routes were not chosen for this run'],
    ['one route more', change('route', 'more'), '1 more route was checked'],
    ['routes more', change('route', 'more', { count: 3 }), '3 more routes were checked'],
    ['one screen size gone', change('size', 'less'), '1 screen size was left out'],
    ['screen sizes gone', change('size', 'less', { count: 2 }), '2 screen sizes were left out'],
    ['a screen size more', change('size', 'more'), '1 screen size was added'],
    ['a check off', change('check', 'less'), '1 check was turned off'],
    ['checks off', change('check', 'less', { count: 2 }), '2 checks were turned off'],
    ['a check on', change('check', 'more'), '1 check was turned on'],
    ['rules off', change('rule', 'less', { count: 2 }), '2 rules were turned off'],
    ['a rule on', change('rule', 'more'), '1 rule was turned on'],
    ['one spec deleted', change('spec', 'less', { cause: 'spec-gone' }), '1 spec was deleted'],
    ['specs deleted', change('spec', 'less', { count: 2, cause: 'spec-gone' }), '2 specs were deleted'],
    ['a spec left out by a glob', change('spec', 'less', { cause: 'exclude' }), '1 spec was left out by exclude'],
    ['a spec gone with no cause', change('spec', 'less'), '1 spec was left out'],
    ['specs not chosen', change('spec', 'narrowed', { count: 2, cause: 'not-chosen' }), '2 specs were not chosen for this run'],
    ['a spec added', change('spec', 'more'), '1 spec was added'],
    ['a flow removed', change('flow', 'less', checkout), 'the flow checkout was removed'],
    ['flows removed', change('flow', 'less', { ...cart, count: 2, names: ['a', 'b'] }), '2 flows were removed'],
    ['a flow added', change('flow', 'more', checkout), 'the flow checkout was added'],
    ['steps lost by a flow', change('step', 'less', { ...checkout, count: 2 }), 'the flow checkout lost 2 steps'],
    ['one step lost by a flow', change('step', 'less', checkout), 'the flow checkout lost 1 step'],
    ['a step gained by a flow', change('step', 'more', checkout), 'the flow checkout gained 1 step'],
    ['steps removed with no flow named', change('step', 'less', { count: 3 }), '3 steps were removed'],
    ['the expectation of a flow lost', change('expect', 'less', checkout), 'the flow checkout lost its expectation'],
    ['expectations lost', change('expect', 'less', { ...checkout, count: 2 }), 'the flow checkout lost 2 expectations'],
    ['an expectation gained', change('expect', 'more', checkout), 'the flow checkout gained an expectation'],
    ['an invariant gone', change('invariant', 'less', cart), '1 invariant of /cart was removed'],
    ['invariants gone', change('invariant', 'less', { ...cart, count: 2 }), '2 invariants of /cart were removed'],
    ['an invariant added', change('invariant', 'more', cart), '1 invariant of /cart was added'],
    ['an invariant of a spec with no route', change('invariant', 'less', { subject: 'cart' }), '1 invariant of the spec cart was removed'],
    ['a setting with two values', change('setting', 'less', { subject: 'crawl.maxPages', then: '50', now: '10' }), 'crawl.maxPages went from 50 to 10'],
    ['a setting that is a list', change('setting', 'less', { subject: 'exclude' }), 'the setting exclude changed'],
    ['a setting whose values are long', change('setting', 'less', { subject: 'exclude', then: 'a'.repeat(100), now: 'b' }), 'the setting exclude changed'],
    ['a softer setting', change('setting', 'softer', { subject: 'checks.a11y.gate', then: 'true', now: 'false' }), 'checks.a11y.gate went from true to false'],
    ['a setting that checks more', change('setting', 'more', { subject: 'crawl.maxPages', then: '10', now: '50' }), 'crawl.maxPages went from 10 to 50'],
    ['a stricter setting', change('setting', 'stricter', { subject: 'perf.gateBudgets', then: 'false', now: 'true' }), 'perf.gateBudgets went from false to true'],
    ['a flag used now', change('flag', 'softer', { subject: '--dev-server' }), 'this run used --dev-server'],
    ['a flag named with no dashes', change('flag', 'softer', { subject: 'no-judge' }), 'this run used --no-judge'],
    ['a flag used before only', change('flag', 'stricter', { subject: '--no-judge' }), 'this run did not use --no-judge'],
    ['a new ignore', change('ignore', 'softer', cart), '1 ignore entry was added for /cart'],
    ['new ignores', change('ignore', 'softer', { ...cart, count: 2 }), '2 ignore entries were added for /cart'],
    ['a new ignore rule of the config', change('ignore', 'softer'), '1 ignore entry was added'],
    ['an ignore taken out', change('ignore', 'stricter', cart), '1 ignore entry was removed for /cart'],
    ['a budget removed', change('budget', 'softer', { ...cart, names: ['lcpMs'], then: '2500' }), 'the LCP budget of /cart was removed'],
    ['a budget raised', change('budget', 'softer', { ...cart, names: ['lcpMs'], then: '2500', now: '4000' }), 'the LCP budget of /cart was raised from 2500 to 4000'],
    ['a budget added', change('budget', 'stricter', { ...cart, names: ['cls'], now: '0.1' }), 'the CLS budget of /cart was added'],
    ['a budget lowered', change('budget', 'stricter', { ...cart, names: ['transferKb'], then: '900', now: '500' }), 'the transfer size budget of /cart was lowered from 900 to 500'],
    ['a softer budget with no values', change('budget', 'softer', { ...cart, names: ['requests'] }), 'the request count budget of /cart was raised or removed'],
    ['budgets with no values', change('budget', 'softer', { ...cart, count: 2, names: ['lcpMs', 'cls'] }), '2 budgets of /cart were raised or removed'],
    ['budgets that judge more strictly', change('budget', 'stricter', { ...cart, count: 2, names: ['lcpMs', 'cls'] }), '2 budgets of /cart were added or lowered'],
    ['a spec set back to draft', change('status', 'softer', { ...cart, then: 'approved', now: 'draft' }), 'the spec of /cart went from approved to draft'],
    ['a draft with no values', change('status', 'softer', cart), 'the spec of /cart is a draft now'],
    ['an approved spec with no values', change('status', 'stricter', cart), 'the spec of /cart is approved now'],
  ])('%s', (_name, given, words) => {
    expect(changeWords(given)).toBe(words);
  });

  const KINDS: CoverageKind[] = ['route', 'size', 'check', 'rule', 'spec', 'flow', 'step', 'expect', 'invariant', 'setting', 'flag', 'ignore', 'budget', 'status'];
  const EFFECTS: CoverageEffect[] = ['less', 'softer', 'narrowed', 'more', 'stricter'];

  it('has words for every pair of a kind and an effect, also one that the data does not make today', () => {
    const said = KINDS.flatMap((kind) => EFFECTS.map((effect) => changeWords(change(kind, effect))));
    expect(said).toHaveLength(70);
    expect(said.filter((line) => line.trim() === '' || /undefined|null|NaN/.test(line))).toEqual([]);
  });
});

describe('changeLine: the clause and the names of what changed', () => {
  it.each<[string, CoverageChange, string]>([
    ['routes, with how many are not named', change('route', 'less', { count: 5, names: ['/a', '/b', '/c'], cause: 'exclude' }), '5 routes were left out by exclude: /a, /b, /c and 2 more'],
    ['the steps of a flow of a route', change('step', 'less', { ...checkout, count: 2, names: ['Click Buy', 'Pay'] }), 'the flow checkout of /cart lost 2 steps: Click Buy; Pay'],
    ['a single flow, not named twice', change('flow', 'less', { ...checkout, names: ['checkout'] }), 'the flow checkout of /cart was removed'],
    ['two flows', change('flow', 'less', { ...cart, count: 2, names: ['pay', 'login'] }), '2 flows were removed: pay, login'],
    ['the entries of a setting, whose count is not the entries', change('setting', 'less', { subject: 'exclude', names: ['/blog/**', '/docs/**'] }), 'the setting exclude changed: /blog/**, /docs/**'],
    ['a budget, whose name is in the clause', change('budget', 'softer', { ...cart, names: ['lcpMs'], then: '2500' }), 'the LCP budget of /cart was removed'],
    ['a status', change('status', 'softer', { ...cart, then: 'approved', now: 'draft', names: ['draft'] }), 'the spec of /cart went from approved to draft'],
    ['a name with a line break', change('rule', 'less', { names: ['a11y/\nimage-alt'] }), '1 rule was turned off: a11y/ image-alt'],
  ])('%s', (_name, given, words) => {
    expect(changeLine(given)).toBe(words);
  });

  it('cuts a long name, and lists at most 10 of them', () => {
    const names = Array.from({ length: 12 }, (_, i) => `/${String(i).padStart(2, '0')}${'x'.repeat(200)}`);
    const line = changeLine(change('route', 'less', { count: 12, names, cause: 'exclude' }));
    expect(line).toContain(`/00${'x'.repeat(76)}…, `);
    expect(line).not.toContain('x'.repeat(78));
    expect(line).toContain('/09');
    expect(line).not.toContain('/10x');
    expect(line.endsWith(' and 2 more')).toBe(true);
  });
});

describe('coverageHeadline: the sentence of a run that checked less or judged more softly', () => {
  const less = change('route', 'less', { count: 3, cause: 'exclude' });
  const soft = change('flag', 'softer', { subject: '--no-judge' });

  it.each<['PASS' | 'FAIL' | 'INCOMPLETE', 'PASS' | 'FAIL' | 'INCOMPLETE' | undefined, string]>([
    ['FAIL', 'PASS', 'Passes now, but it checked less than the earlier run.'],
    ['INCOMPLETE', 'PASS', 'Passes now, but it checked less than the earlier run.'],
    ['PASS', 'PASS', 'Passes, but it checked less than the earlier run.'],
    ['PASS', 'FAIL', 'This run checked less than the earlier run.'],
    ['FAIL', 'INCOMPLETE', 'This run checked less than the earlier run.'],
    ['PASS', undefined, 'This run checked less than the earlier run.'],
  ])('starts by the verdicts: then %s, now %s', (then, now, lead) => {
    expect(coverageHeadline(coverageOf([less]), then, now)?.lead).toBe(lead);
  });

  it('says "judged more softly" when only that is so', () => {
    expect(coverageHeadline(coverageOf([soft]), 'PASS', 'PASS')?.lead).toBe('Passes, but it judged more softly than the earlier run.');
    expect(coverageHeadline(coverageOf([soft]), 'PASS', 'FAIL')?.lead).toBe('This run judged more softly than the earlier run.');
  });

  it('says both when it checked less and judged more softly, as the example of the design has it', () => {
    const headline = coverageHeadline(coverageOf(EXAMPLE), 'FAIL', 'PASS');
    expect(headline?.text).toBe(
      'Passes now, but it checked less and judged more softly than the earlier run. 3 routes were left out by exclude, the flow checkout lost 2 steps, and the LCP budget of /cart was removed.',
    );
  });

  it.each<[string, CoverageChange[], string]>([
    ['one change', [less], '3 routes were left out by exclude.'],
    ['two changes', [less, soft], '3 routes were left out by exclude and this run used --no-judge.'],
    ['one that starts with a word, which gets a capital', [change('step', 'less', { ...checkout, count: 2 })], 'The flow checkout lost 2 steps.'],
    ['one that starts with a key, which keeps its small letter', [change('setting', 'less', { subject: 'crawl.maxPages', then: '50', now: '10' })], 'crawl.maxPages went from 50 to 10.'],
  ])('lists %s', (_name, changes, detail) => {
    expect(coverageHeadline(coverageOf(changes), 'PASS', 'PASS')?.detail).toBe(detail);
  });

  it('names at most 3 changes and counts the rest', () => {
    const changes = Array.from({ length: 7 }, (_, i) => change('rule', 'less', { count: i + 1 }));
    expect(coverageHeadline(coverageOf(changes), 'PASS', 'PASS')?.detail).toBe('1 rule was turned off, 2 rules were turned off, 3 rules were turned off, and 4 more.');
  });

  it('counts the changes that the data cut off', () => {
    const cut = coverageOf([less], { totals: { less: 9, softer: 2, narrowed: 0, more: 0, stricter: 0, neutral: 0 } });
    const headline = coverageHeadline(cut, 'PASS', 'PASS');
    expect(headline?.detail).toBe('3 routes were left out by exclude and 10 more.');
    expect(headline?.lead).toBe('Passes, but it checked less and judged more softly than the earlier run.');
  });

  it('leaves what was left out for this call, and what checks more, out of the sentence', () => {
    const changes = [less, change('spec', 'narrowed', { count: 2 }), change('route', 'more'), change('budget', 'stricter', cart)];
    expect(coverageHeadline(coverageOf(changes), 'PASS', 'PASS')?.detail).toBe('3 routes were left out by exclude.');
  });

  it.each<[string, Parameters<typeof coverageHeadline>[0]]>([
    ['there is no coverage', undefined],
    ['nothing changed', coverageOf([])],
    ['only this call left specs out, and the rest checks more', coverageOf([change('spec', 'narrowed'), change('route', 'more'), change('ignore', 'stricter')])],
    ['the two runs cannot be compared', coverageOf([less], { comparable: false })],
  ])('is null when %s', (_name, coverage) => {
    expect(coverageHeadline(coverage, 'FAIL', 'PASS')).toBeNull();
  });

  it.prop([fc.boolean(), fc.nat(5), fc.nat(5), fc.nat(5)])('is there exactly when the runs compare and something is less or softer', (comparable, lessN, softerN, otherN) => {
    const coverage = coverageOf([], { comparable, totals: { less: lessN, softer: softerN, narrowed: otherN, more: otherN, stricter: otherN, neutral: otherN } });
    expect(coverageHeadline(coverage, 'PASS', 'PASS') === null).toBe(!comparable || lessN + softerN === 0);
  });
});

describe('changeGroups: the changes by what they do', () => {
  it('puts them under their titles, less first, and counts what the data cut off', () => {
    const coverage = coverageOf([change('route', 'less'), change('ignore', 'softer'), change('spec', 'narrowed'), change('route', 'more'), change('budget', 'stricter', cart)], {
      totals: { less: 3, softer: 1, narrowed: 1, more: 1, stricter: 1, neutral: 0 },
    });
    expect(changeGroups(coverage).map((g) => [g.effect, g.title, g.lines.length, g.more])).toEqual([
      ['less', 'Checked less', 1, 2],
      ['softer', 'Judged more softly', 1, 0],
      ['narrowed', 'Left out for this run only', 1, 0],
      ['more', 'Checked more', 1, 0],
      ['stricter', 'Judged more strictly', 1, 0],
    ]);
  });

  it('has no group for an effect with no change', () => {
    expect(changeGroups(coverageOf([change('route', 'more')])).map((g) => g.effect)).toEqual(['more']);
    expect(changeGroups(coverageOf([]))).toEqual([]);
  });
});

describe('shortCounts: the counts of the closing line of a run', () => {
  it('adds the counts by kind, in the order they come', () => {
    const coverage = coverageOf([
      change('route', 'less', { count: 2, cause: 'exclude' }), change('step', 'less', { count: 2 }), change('route', 'less', { cause: 'stopped' }),
      change('setting', 'less', { subject: 'exclude', count: 40 }), change('ignore', 'softer', { count: 3 }), change('budget', 'softer'),
    ]);
    expect(shortCounts(coverage, 'less')).toBe('3 routes, 2 steps, 1 setting');
    expect(shortCounts(coverage, 'softer')).toBe('3 ignore entries, 1 budget');
  });

  it.each<[CoverageKind, number, string]>([
    ['size', 1, '1 screen size'], ['check', 2, '2 checks'], ['rule', 1, '1 rule'], ['spec', 2, '2 specs'], ['flow', 1, '1 flow'], ['step', 1, '1 step'],
    ['expect', 2, '2 expectations'], ['invariant', 1, '1 invariant'], ['flag', 1, '1 flag'], ['status', 2, '2 spec statuses'], ['ignore', 1, '1 ignore entry'],
  ])('names %s in words', (kind, count, words) => {
    expect(shortCounts(coverageOf([change(kind, 'less', { count })]), 'less')).toBe(words);
  });

  it('is empty when nothing has that effect', () => {
    expect(shortCounts(coverageOf([change('route', 'more')]), 'less')).toBe('');
  });

  it('says that there are more when the data cut the list', () => {
    const cut = coverageOf([change('route', 'less', { count: 2 })], { totals: { less: 5, softer: 0, narrowed: 0, more: 0, stricter: 0, neutral: 0 } });
    expect(shortCounts(cut, 'less')).toBe('2 routes and more');
  });
});

describe('the lines of a spec, and the sentences beside them', () => {
  const spec = (over: Partial<SpecDiff>): SpecDiff => ({ id: 'cart', route: '/cart', change: 'changed', lines: [], more: 0, ...over });

  it.each<[string, SpecDiff, string]>([
    ['lines out and in', spec({ lines: [{ sign: '-', part: 'step', text: 'a' }, { sign: '-', part: 'step', text: 'b' }, { sign: '+', part: 'step', text: 'c' }] }), 'spec cart (/cart): changed, 2 lines taken out, 1 line put in'],
    ['a new spec', spec({ change: 'added' }), 'spec cart (/cart): new'],
    ['a deleted spec', spec({ change: 'removed' }), 'spec cart (/cart): deleted'],
    ['a list that was cut, which counts every line', spec({ lines: [{ sign: '-', part: 'step', text: 'a' }], more: 44 }), 'spec cart (/cart): changed, 45 lines'],
    ['a change that the report does not hold', spec({ notStored: true }), 'spec cart (/cart): changed'],
  ])('titles %s', (_name, given, words) => {
    expect(specTitle(given)).toBe(words);
  });

  it.each<[Parameters<typeof specLineWords>[0], string]>([
    [{ sign: '-', part: 'step', flow: 'checkout', text: 'Click Buy' }, 'step of checkout: Click Buy'],
    [{ sign: '+', part: 'expect', flow: 'checkout', text: 'Order placed' }, 'expectation of checkout: Order placed'],
    [{ sign: '-', part: 'invariant', text: 'The total is shown' }, 'invariant: The total is shown'],
    [{ sign: '-', part: 'size', text: '375' }, 'screen width: 375'],
    [{ sign: '+', part: 'ignore', text: 'a11y/\tcontrast' }, 'ignore: a11y/ contrast'],
  ])('writes the line %o', (line, words) => {
    expect(specLineWords(line)).toBe(words);
  });

  it.each<[boolean, boolean, string | null]>([
    [false, true, 'The earlier run did not record its specs, so a change of a spec does not show here.'],
    [true, false, 'This run did not record its specs, so a change of a spec does not show here.'],
    [false, false, 'Neither run recorded its specs, so a change of a spec does not show here.'],
    [true, true, null],
  ])('says which run has no specs (earlier recorded: %s, this one: %s)', (then, now, words) => {
    expect(specsNote(coverageOf([], { specsRecorded: { then, now } }))).toBe(words);
  });

  it.each([
    ['baseline', 'accepted in the baseline'],
    ['draft', 'its spec is a draft now'],
    ['setting', 'a setting that decides it changed'],
    ['unknown', 'the reports do not say why'],
  ] as const)('says why a problem stopped failing the run: %s', (because, words) => {
    expect(softenedWords(because)).toBe(words);
  });

  it.each<[Parameters<typeof checkedWords>[0], string]>([
    [{ routes: 12, flows: 3, steps: 27 }, '12 routes, 3 flows, 27 steps'],
    [{ routes: 1, flows: 1, steps: 1 }, '1 route, 1 flow, 1 step'],
    [{ routes: 0, flows: 0, steps: 0 }, '0 routes'],
    [{ routes: 4, flows: null, steps: null }, '4 routes'],
    [{ routes: 2, sizes: 3, flows: 0, steps: 0 }, '2 routes at 3 sizes'],
    [{ routes: 1, sizes: 1, flows: 2, steps: 9 }, '1 route at 1 size, 2 flows, 9 steps'],
    [{ routes: 0, sizes: 0, flows: null, steps: null }, '0 routes'],
  ])('writes what a run was asked to check: %o', (counts, words) => {
    expect(checkedWords(counts)).toBe(words);
  });
});
