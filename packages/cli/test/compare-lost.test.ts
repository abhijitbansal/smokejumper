// Every problem that failed the earlier run, does not fail this one and is not fixed is named, with why, on every surface (D423,
// review C3, C4, C5 and C15).
import { describe, expect, it } from 'vitest';
import type { AskedSpec, FlowResult, Report } from '@smokejumper/core';
import { NOW, THEN, type BuiltPage } from './compare-built';
import { at, reportOf, spec, type Told } from './compare-coverage-run';
import { surfaces, type Surfaces } from './compare-surfaces';

type Raw = NonNullable<BuiltPage['raws']>[number];

const boom: Raw = { checkId: 'console', target: 'TypeError boom', message: 'TypeError boom' };
const bang: Raw = { checkId: 'overflow', target: '.hero', message: 'bang' };
const cartWith = (...raws: Raw[]): BuiltPage[] => [{ route: '/cart', w: 375, raws }];

type Change = (f: Report['findings'][number]) => Partial<Report['findings'][number]>;
const accepted: Change = () => ({ status: 'baseline', gating: false });
const ignored: Change = () => ({ status: 'suppressed', gating: false });

/** The report with its findings changed so that none of them fails the run, as a baseline or an ignore entry leaves them. */
function passing(report: Report, change: Change): Report {
  const findings = report.findings.map((f) => ({ ...f, ...change(f) }));
  return { ...report, findings, summary: { ...report.summary, gating: 0, exitCode: 0 } };
}

const failed = (told: Told = {}, ...raws: Raw[]): Report => reportOf(THEN, cartWith(...(raws.length === 0 ? [boom] : raws)), { exitCode: 1, ...told });
const green = (pages: readonly BuiltPage[] = at('/cart'), told: Told = {}): Report => reportOf(NOW, pages, { exitCode: 0, ...told });

const ALL = (got: Surfaces): string[] => [got.warn, got.overview, got.terminal, got.markdown];

/** The problem is named with its level, message, route, id and why on the page, in the terminal and in summary.md. */
function names(got: Surfaces, message: string, why: string): void {
  const row = got.run.coverage!.softened.rows.find((r) => r.message === message);
  expect(row).toMatchObject({ level: 'must', route: '/cart', id: expect.any(String) });
  for (const said of [got.page, got.terminal, got.markdown]) {
    expect(said).toContain(message);
    expect(said).toContain('/cart');
    expect(said).toContain(row?.id as string);
    expect(said).toContain(why);
  }
}

describe('a failing problem that was accepted in the baseline', () => {
  const run = () => surfaces(passing(reportOf(NOW, cartWith(boom)), accepted), failed());
  const SENTENCE = 'Passes now, but 1 finding that failed the earlier run was accepted in the baseline.';

  it('makes the headline although nothing is less or softer', async () => {
    const got = await run();

    expect(got.run.coverage?.totals).toMatchObject({ less: 0, softer: 0 });
    expect(got.warn).toContain(SENTENCE);
    expect(got.overview).toContain(SENTENCE);
    expect(got.terminal.split('\n')[1]).toBe(SENTENCE);
    expect(got.markdown).toContain(`**${SENTENCE}**`);
    // the list under it counts what a comparison counts, in the same word as the sentence
    expect(got.markdown).toContain('Not fixed, and not failing now: 1 finding that failed the earlier run.');
  });

  it('is named, and counted at the end of the closing line', async () => {
    const got = await run();

    names(got, 'TypeError boom', 'accepted in the baseline');
    expect(got.closing.endsWith('; accepted in the baseline: 1 finding that failed then')).toBe(true);
    expect(got.run.fixed.total).toBe(0);
  });

  it('is not followed by a result sentence that says nothing changed', async () => {
    const got = await run();

    expect(got.page).toContain('Nothing is new, fixed, slower or faster since then. 1 finding that failed the earlier run does not fail this one, and is not fixed.');
  });
});

describe('a failing problem that is ignored now', () => {
  it('makes the headline, is named once and is not in the list of the other ignored ones', async () => {
    const got = await surfaces(passing(reportOf(NOW, cartWith(boom)), ignored), failed());

    for (const said of ALL(got)) expect(said).toContain('1 finding that failed the earlier run is ignored now.');
    names(got, 'TypeError boom', 'ignored now');
    expect(got.run.coverage?.ignoredNow.total).toBe(0);
    expect(got.closing.endsWith('; ignored now: 1 finding that failed then')).toBe(true);
  });

  it('a warning that is ignored now is a list and no headline (near miss)', async () => {
    const warned: Raw = { ...boom, gating: false, severity: 'medium' };
    const got = await surfaces(passing(reportOf(NOW, cartWith(warned)), ignored), reportOf(THEN, cartWith(warned), { exitCode: 0 }));

    expect(got.run.coverage?.ignoredNow.total).toBe(1);
    expect(got.run.coverage?.softened.total).toBe(0);
    expect(got.warn).toBe('');
    expect(got.overview).toBe('');
    expect(got.closing).not.toContain('failed then');
  });
});

describe('a failing problem that was not looked for', () => {
  it('on a page left out: named, and the headline says both', async () => {
    const got = await surfaces(green([], { run: { excluded: { patterns: ['/cart'], paths: ['/cart'], more: 0 } } }), failed());

    for (const said of [got.warn, got.terminal, got.markdown]) {
      expect(said).toContain('1 route was left out by exclude.');
      expect(said).toContain('1 finding that failed the earlier run was not looked for.');
    }
    expect(got.overview).toContain('Passes now, but it checked less');
    names(got, 'TypeError boom', 'its page was left out');
    expect(got.closing.endsWith('; not checked: 1 finding that failed then')).toBe(true);
  });

  it('by a check that is off', async () => {
    const got = await surfaces(green(at('/cart'), { checks: ['overflow'] }), failed());

    names(got, 'TypeError boom', 'its check did not run');
  });

  const flowRaw: Raw = { checkId: 'flow', target: 'pay', message: 'flow pay: the total is not 30', details: { flowId: 'pay', stepIndex: 1 } };
  const paid = (expectation: string, status: 'passed' | 'failed'): FlowResult => ({
    specId: 'cart', route: '/cart', flowId: 'pay', viewport: 375, status, attempts: 1, modelCalls: 0, durationMs: 1,
    steps: [{ index: 0, text: 'click Pay', status: 'passed' }],
    expect: { text: expectation, status },
  });
  const cart = (expectation: string): AskedSpec => spec('cart', '/cart', { flows: [{ id: 'pay', steps: ['click Pay'], expect: expectation }] });

  it('by an expectation made softer, with no change that counts as less', async () => {
    const then = failed({ asked: [cart('total is 30')], flows: [paid('total is 30', 'failed')] }, flowRaw);
    const got = await surfaces(green(at('/cart'), { asked: [cart('the page shows')], flows: [paid('the page shows', 'passed')] }), then);

    expect(got.run.coverage?.changes).toEqual([]);
    for (const said of ALL(got)) expect(said).toContain('Passes now, but 1 finding that failed the earlier run was not looked for.');
    names(got, 'flow pay: the total is not 30', 'its spec no longer asks for it');
  });
});

describe('a spec that went back to draft', () => {
  it('says the cause once: the change names it, the sentence of the problem does not', async () => {
    const asked = (status: 'approved' | 'draft'): Told => ({ asked: [spec('cart', '/cart', { status })] });
    const now = passing(reportOf(NOW, cartWith(boom), asked('draft')), () => ({ gating: false }));
    const got = await surfaces(now, failed(asked('approved')));

    expect(got.warn).toContain('The spec of /cart went from approved to draft. 1 finding that failed the earlier run no longer fails the run.');
    expect(got.warn.match(/draft/g)).toHaveLength(1);
    names(got, 'TypeError boom', 'its spec is a draft now');
    expect(got.closing.endsWith('; no longer failing: 1 finding that failed then')).toBe(true);
  });
});

describe('several reasons at once', () => {
  const both = () => {
    const now = passing(reportOf(NOW, cartWith(boom, bang)), (f) => (f.source === 'overflow' ? { status: 'baseline', gating: false } : { status: 'suppressed', gating: false }));
    return surfaces(now, failed({}, boom, bang));
  };

  it('are one sentence with a count of each', async () => {
    const got = await both();

    for (const said of ALL(got)) expect(said).toContain('2 findings that failed the earlier run no longer fail: 1 accepted in the baseline, 1 ignored now.');
    expect(got.closing.endsWith('; no longer failing, not fixed: 2 findings that failed then')).toBe(true);
    names(got, 'TypeError boom', 'ignored now');
    names(got, 'bang', 'accepted in the baseline');
  });
});

describe('runs that get no headline', () => {
  const SENTENCE = '1 finding that failed the earlier run was not looked for.';

  it.each([
    ['a run narrowed to some specs', green(at('/a'), { asked: [spec('cart', '/cart', { run: 'not-chosen' }), spec('home', '/a')] })],
    ['a run of another command', green([], { run: { command: 'crawl' } })],
  ])('%s says the same in neutral words', async (_name, now) => {
    const got = await surfaces(now, failed({ asked: [spec('cart', '/cart'), spec('home', '/a')] }));

    expect(got.warn).toBe('');
    expect(got.overview).toBe('');
    for (const said of [got.page, got.terminal, got.markdown]) {
      expect(said).toContain(SENTENCE);
      expect(said).not.toContain('Passes now');
    }
    expect(got.closing.endsWith('; not checked: 1 finding that failed then')).toBe(true);
  });
});

describe('many such problems', () => {
  const many = Array.from({ length: 25 }, (_, i): Raw => ({ checkId: 'overflow', target: `.box-${i}`, message: `box ${String(i).padStart(2, '0')} is wide` }));

  it('names 20 and counts them all', async () => {
    const got = await surfaces(passing(reportOf(NOW, cartWith(...many)), accepted), failed({}, ...many));

    expect(got.run.coverage?.softened.rows).toHaveLength(20);
    expect(got.run.coverage?.softened.total).toBe(25);
    expect(got.terminal.match(/ is wide /g)).toHaveLength(20);
    expect(got.markdown.match(/ is wide /g)).toHaveLength(20);
    for (const said of [got.page, got.terminal, got.markdown]) expect(said).toContain('and 5 more');
    expect(got.warn).toContain('25 findings that failed the earlier run were accepted in the baseline.');
  });
});

describe('a hostile message of such a problem', () => {
  it('stays text in summary.md and on the page', async () => {
    const hostile: Raw = { ...boom, message: '<img src=x onerror=alert(1)> @everyone [x](http://evil.test) \u001b[31m' };
    const got = await surfaces(passing(reportOf(NOW, cartWith(hostile)), accepted), failed({}, hostile));

    expect(got.markdown).not.toContain('<img');
    expect(got.markdown).not.toContain('@everyone');
    expect(got.markdown).toContain('\\[x\\](');
    expect(got.terminal).not.toContain('\u001b');
    expect(got.page).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('a lost problem that is also on a route where it never failed (L10)', () => {
  const on = (route: string): BuiltPage => ({ route, w: 375, raws: [boom] });
  /** The findings on these routes accepted in the baseline; the others stay as they are. */
  const acceptedOn = (report: Report, ...routes: string[]): Report => ({
    ...report,
    findings: report.findings.map((f) => (routes.includes(f.route) ? { ...f, status: 'baseline', gating: false } : f)),
  });
  const leftOut = (route: string): Told => ({ exitCode: 0, run: { excluded: { patterns: [route], paths: [route], more: 0 } } });
  const then = (failing: string, other: string): Report => acceptedOn(reportOf(THEN, [on(failing), on(other)], { exitCode: 1 }), other);

  it('is shown on the route where it failed, and is not counted as still there', async () => {
    const earlier = then('/c', '/b');
    const got = await surfaces(acceptedOn(reportOf(NOW, [on('/b')], leftOut('/c')), '/b'), earlier);
    const id = earlier.findings.find((f) => f.route === '/c')?.id;

    expect(got.run.coverage?.softened.rows).toMatchObject([{ route: '/c', routes: 1, id, because: 'exclude' }]);
    expect({ still: got.run.still, notChecked: got.run.notChecked.problems }).toEqual({ still: 0, notChecked: 1 });
    expect(got.terminal).toContain(`must console /c (375): TypeError boom [${id}]: its page was left out`);
    expect(got.closing).toContain('0 still there');
  });

  it('that is accepted where it failed is shown there, and is still there', async () => {
    const got = await surfaces(acceptedOn(reportOf(NOW, [on('/a'), on('/c')], { exitCode: 0 }), '/a', '/c'), then('/c', '/a'));

    expect(got.run.coverage?.softened.rows).toMatchObject([{ route: '/c', routes: 1, because: 'baseline' }]);
    expect(got.run.still).toBe(1);
  });

  it('that was fixed where it failed is still there on the other route, and is no lost problem (near miss)', async () => {
    const got = await surfaces(acceptedOn(reportOf(NOW, [...at('/c'), on('/b')], { exitCode: 0 }), '/b'), then('/c', '/b'));

    expect(got.run.still).toBe(1);
    expect(got.run.coverage?.softened.total).toBe(0);
  });
});

describe('a problem that still fails the run (near miss)', () => {
  it('is named nowhere', async () => {
    const got = await surfaces(reportOf(NOW, cartWith(boom), { exitCode: 1 }), failed());

    expect(got.run.coverage?.softened.total).toBe(0);
    expect(got.warn).toBe('');
    expect(got.closing).not.toContain('failed then');
  });
});
