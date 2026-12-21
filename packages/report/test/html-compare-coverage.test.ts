/**
 * What the page says of a comparison that checked less or judged more softly (D419): the marked block above the result, the
 * section with the changes, the specs that differ, the settings' entries, the Overview's line and the history's Checked column.
 */
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import {
  COMPARE_LIST_MAX, COVERAGE_LINES_MAX, COVERAGE_NAMES_MAX, COVERAGE_SPECS_MAX,
  type ComparedRun, type CompareExtras, type SoftenedProblem, type SpecDiff,
} from '../src/html/extras';
import { COVERAGE_PAGE_LINES_MAX } from '../src/html/compare-coverage';
import { compareOf, busyRun, calmRun, historyOf, HOSTILE, pageReport, problem, runId } from './compare-fixture';
import { change, coverageOf, EXAMPLE } from './coverage-fixture';
import { dataValues, report, tab, textOf } from './helpers';

/** A page of a run that passed, or of the failing run of the fixtures. */
const passing = () => report([], { summary: { ...report([]).summary, exitCode: 0, gating: 0 } });
const pageOf = (compare: CompareExtras, run = passing()): string => renderHtml(run, { compare });
const compareTabOf = (runs: ComparedRun[], over: Partial<CompareExtras> = {}, run = passing()): string => tab(pageOf(compareOf(runs, over), run), 'compare');
const part = (html: string, name: string): string => new RegExp(`<(div|section|p) [^>]*data-part="${name}"[^>]*>[\\s\\S]*?</\\1>`).exec(html)?.[0] ?? '';
const sectionOf = (html: string): string => /<section data-part="cmp-coverage"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';

const warned = (over: Partial<ComparedRun> = {}): ComparedRun => calmRun(2, { coverage: coverageOf(EXAMPLE), ...over });

const spec = (id: string, lines: number, over: Partial<SpecDiff> = {}): SpecDiff => ({
  id, route: `/${id}`, change: 'changed', more: 0,
  lines: Array.from({ length: lines }, (_, i) => ({ sign: i % 2 === 0 ? ('-' as const) : ('+' as const), part: 'step' as const, flow: 'pay', text: `${id} step ${i + 1}` })),
  ...over,
});
const softened = (i: number, because: SoftenedProblem['because']): SoftenedProblem => ({ ...problem(i), because });

describe('the marked block of the Compare tab', () => {
  it('says the headline above the result sentence and links to the changes', () => {
    const html = compareTabOf([warned()]);
    expect(textOf(part(html, 'cmp-warn'))).toBe(
      'Passes now, but it checked less and judged more softly than the earlier run. 3 routes were left out by exclude, the flow checkout lost 2 steps, and the LCP budget of /cart was removed. See what changed in what was checked',
    );
    expect(html.indexOf('data-part="cmp-warn"')).toBeLessThan(html.indexOf('data-part="cmp-result"'));
    expect(part(html, 'cmp-warn')).toContain('href="#cmp-cov-0"');
    expect(sectionOf(html)).toContain('id="cmp-cov-0"');
  });

  it('words it by the verdict of this run', () => {
    const failing = tab(pageOf(compareOf([warned()]), pageReport()), 'compare');
    expect(textOf(part(failing, 'cmp-warn'))).toContain('This run checked less and judged more softly than the earlier run.');
  });

  it.each<[string, ComparedRun]>([
    ['only this call left specs out, and the rest checks more', calmRun(2, { coverage: coverageOf([change('spec', 'narrowed'), change('route', 'more')]) })],
    ['the runs cannot be compared', warned({ coverage: coverageOf(EXAMPLE, { comparable: false }) })],
  ])('is not there when %s, while the changes still are', (_name, run) => {
    const html = compareTabOf([run]);
    expect(html).not.toContain('data-part="cmp-warn"');
    expect(sectionOf(html)).toContain('data-cov="');
  });
});

describe('the section with what changed', () => {
  it('lists the changes under their effects, less first', () => {
    const changes = [...EXAMPLE, change('spec', 'narrowed', { count: 2 }), change('route', 'more'), change('budget', 'stricter', { route: '/pay', names: ['cls'], now: '0.1' })];
    const html = sectionOf(compareTabOf([calmRun(2, { coverage: coverageOf(changes) })]));
    expect(dataValues(html, 'cov')).toEqual(['less', 'softer', 'narrowed', 'more', 'stricter']);
    expect(textOf(html)).toBe(
      'What changed in what was checked Checked less 3 routes were left out by exclude: /a, /b, /c the flow checkout of /cart lost 2 steps: Click Buy; Pay ' +
        'Judged more softly the LCP budget of /cart was removed Left out for this run only 2 specs were not chosen for this run Checked more 1 more route was checked ' +
        'Judged more strictly the CLS budget of /pay was added',
    );
  });

  it('counts the changes that the data cut off', () => {
    const coverage = coverageOf([change('route', 'less')], { totals: { less: 4, softer: 0, narrowed: 0, more: 0, stricter: 0, neutral: 0 } });
    expect(textOf(sectionOf(compareTabOf([calmRun(2, { coverage })])))).toContain('and 3 more changes, not listed');
  });

  it('lists the problems that no longer fail the run, with why, and the ones ignored now', () => {
    const coverage = coverageOf([], {
      softened: { rows: [softened(1, 'baseline'), softened(2, 'draft'), softened(3, 'unknown')], total: 5 },
      ignoredNow: { rows: [problem(4, { level: 'ignored' })], total: 1 },
    });
    const text = textOf(sectionOf(compareTabOf([calmRun(2, { coverage })])));
    expect(text).toContain('Problems that no longer fail the run (5) Must fix Content 1 does not fit the screen /shop/route-1 accepted in the baseline');
    expect(text).toContain('/shop/route-2 its spec is a draft now');
    expect(text).toContain('/shop/route-3 the reports do not say why');
    expect(text).toContain('and 2 more, not listed');
    expect(text).toContain('Ignored now (1) Ignored Content 4 does not fit the screen /shop/route-4');
  });

  it('shows each spec that differs in an open expander, with its signs and the same signs in words', () => {
    const coverage = coverageOf([], { specs: [spec('cart', 2)], specsTotal: 1 });
    const html = sectionOf(compareTabOf([calmRun(2, { coverage })]));
    expect(html).toContain('<details class="cmp-spec" data-spec="cart" open><summary>spec cart (/cart): changed, 1 line taken out, 1 line put in</summary>');
    expect(html).toContain('<li data-sign="-"><span class="cmp-sign" aria-hidden="true">-</span><span class="vh">Taken out: </span><span class="cmp-line-text">step of pay: cart step 1</span></li>');
    expect(html).toContain('<li data-sign="+"><span class="cmp-sign" aria-hidden="true">+</span><span class="vh">Put in: </span><span class="cmp-line-text">step of pay: cart step 2</span></li>');
  });

  it('says when a report does not hold the text, and counts the lines and specs left out', () => {
    const coverage = coverageOf([], { specs: [spec('a', 0, { notStored: true }), spec('b', 2, { more: 8 })], specsTotal: 6 });
    const text = textOf(sectionOf(compareTabOf([calmRun(2, { coverage })])));
    expect(text).toContain('The text of this spec is too long for a report to hold, so its lines do not show.');
    expect(text).toContain('and 8 more lines, not listed');
    expect(text).toContain('Specs that differ (6)');
    expect(text).toContain('and 4 more specs, not listed');
  });

  it('says that the earlier run did not record its specs, and never that nothing changed', () => {
    const coverage = coverageOf([], { specsRecorded: { then: false, now: true } });
    const html = compareTabOf([calmRun(2, { coverage })]);
    expect(textOf(sectionOf(html))).toBe('What changed in what was checked The earlier run did not record its specs, so a change of a spec does not show here.');
    expect(textOf(html)).not.toContain('This run looked at everything that the earlier run did.');
  });

  it('is left out when both runs recorded their specs and nothing differs, and the page keeps its sentence', () => {
    const html = compareTabOf([calmRun(2, { coverage: coverageOf([]) })]);
    expect(html).not.toContain('cmp-coverage');
    expect(textOf(html)).toContain('This run looked at everything that the earlier run did.');
  });

  it.each(['less', 'narrowed'] as const)('takes back "looked at everything" when something is %s', (effect) => {
    const html = compareTabOf([calmRun(2, { coverage: coverageOf([change('step', effect)]) })]);
    expect(textOf(html)).not.toContain('This run looked at everything');
  });

  it('gives each comparison a block and an anchor of its own', () => {
    const html = compareTabOf([warned(), calmRun(1, { coverage: coverageOf(EXAMPLE) })]);
    expect(dataValues(html, 'part').filter((p) => p === 'cmp-warn')).toHaveLength(2);
    expect(html).toContain('href="#cmp-cov-1"');
    expect(html).toContain('id="cmp-cov-1"');
  });
});

describe('the settings that differ', () => {
  it('lists the entries put in and taken out of a setting that is a list', () => {
    const config = { rows: [{ key: 'exclude', now: '2 entries', then: '1 entry', added: ['/blog/**', '/docs/**'], removed: ['/old'] }], total: 1 };
    const html = compareTabOf([calmRun(2, { config })]);
    expect(textOf(part(html, 'cmp-entries'))).toBe('Put in: /blog/**, /docs/**');
    expect(textOf(/<li data-setting="exclude">[\s\S]*?<\/li>/.exec(html)![0])).toBe('exclude then 1 entry now 2 entries Put in: /blog/**, /docs/** Taken out: /old');
  });

  it(`lists at most ${COVERAGE_NAMES_MAX} entries and counts the rest`, () => {
    const added = Array.from({ length: 200 }, (_, i) => `/e${String(i).padStart(3, '0')}${'x'.repeat(400)}`);
    const html = compareTabOf([calmRun(2, { config: { rows: [{ key: 'exclude', now: 'n', then: 't', added }], total: 1 } })]);
    const text = textOf(part(html, 'cmp-entries'));
    expect(text).toContain('/e009');
    expect(text).not.toContain('/e010');
    expect(text).toContain('and 190 more');
    expect(text.length).toBeLessThan(2500);
  });
});

describe('the line beside the verdict on the Overview', () => {
  const overview = (compare: CompareExtras, run = passing()): string => tab(pageOf(compare, run), 'overview');

  it('says the lead of the headline and links to the Compare tab', () => {
    const html = overview(compareOf([warned()]));
    expect(textOf(part(html, 'cov-line'))).toBe('Passes now, but it checked less and judged more softly than the earlier run. See what changed');
    expect(part(html, 'cov-line')).toContain('<a href="#compare">');
    expect(html.indexOf('data-part="cov-line"')).toBeGreaterThan(html.indexOf('data-part="verdict"'));
    expect(html.indexOf('data-part="cov-line"')).toBeLessThan(html.indexOf('class="covered"'));
  });

  it('is for the comparison the page opens on alone', () => {
    const calm = calmRun(2);
    const other = calmRun(1, { coverage: coverageOf(EXAMPLE) });
    expect(overview(compareOf([calm, other]))).not.toContain('cov-line');
    expect(overview(compareOf([calm, other], { selected: runId(1) }))).toContain('cov-line');
  });

  it.each<[string, CompareExtras]>([
    ['the run has no comparison', compareOf([])],
    ['nothing is less or softer', compareOf([calmRun(2, { coverage: coverageOf([change('route', 'more')]) })])],
  ])('is not there when %s', (_name, compare) => {
    expect(overview(compare)).not.toContain('cov-line');
  });
});

describe('the Checked column of the history', () => {
  const historyTab = (history: CompareExtras['history']): string => /<section data-part="cmp-history"[\s\S]*?<\/section>/.exec(compareTabOf([calmRun(2)], { history }))![0];

  it('says what each run was asked to check, and "not recorded" where a run has none', () => {
    const history = historyOf(3, (i) => (i === 2 ? {} : { checked: { routes: 12 - i, flows: i === 0 ? 3 : null, steps: i === 0 ? 27 : null } }));
    const text = textOf(historyTab(history));
    expect(text).toContain('Run Result Must fix Should fix Median LCP Checked');
    expect(text).toContain('2.0 s 12 routes, 3 flows, 27 steps');
    expect(text).toContain('2.1 s 11 routes');
    expect(text).toContain('2.2 s not recorded');
  });

  it('is not there when no run holds the counts', () => {
    expect(historyTab(historyOf(3))).not.toContain('Checked');
  });
});

describe('a comparison with no coverage', () => {
  it('draws none of the new parts', () => {
    const html = pageOf(compareOf([busyRun(2)]));
    for (const mark of ['data-part="cmp-warn"', 'data-part="cmp-coverage"', 'data-part="cov-line"', 'data-part="cmp-entries"', '>Checked</th>']) expect(html).not.toContain(mark);
  });
});

describe('what a report says is input', () => {
  const hostile = (): ComparedRun => {
    const coverage = coverageOf(
      [change('route', 'less', { names: [HOSTILE], cause: 'exclude' }), change('budget', 'softer', { subject: HOSTILE, route: HOSTILE, names: [HOSTILE], then: HOSTILE })],
      {
        specs: [{ id: HOSTILE, route: HOSTILE, change: 'changed', lines: [{ sign: '-', part: 'step', flow: HOSTILE, text: HOSTILE }], more: 0 }],
        specsTotal: 1,
        softened: { rows: [{ ...problem(1, { message: HOSTILE, route: HOSTILE, id: HOSTILE }), because: 'draft' }], total: 1 },
        ignoredNow: { rows: [problem(2, { message: HOSTILE, route: HOSTILE, groupKey: HOSTILE })], total: 1 },
      },
    );
    return calmRun(2, { coverage, config: { rows: [{ key: HOSTILE, now: HOSTILE, then: HOSTILE, added: [HOSTILE], removed: [HOSTILE] }], total: 1 } });
  };

  it('is never markup, on the Compare tab or the Overview', () => {
    const html = pageOf(compareOf([hostile()]));
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>alert');
    expect(sectionOf(tab(html, 'compare'))).toContain('&lt;img src=x');
  });

  it('is cut to the caps of the data, however much it holds', () => {
    const specs = Array.from({ length: 90 }, (_, i) => spec(`s${i}`, 500));
    const rows = Array.from({ length: 300 }, (_, i) => softened(i, 'baseline'));
    const changes = Array.from({ length: 900 }, () => change('route', 'less'));
    const coverage = coverageOf(changes, { specs, specsTotal: 90, softened: { rows, total: 300 }, ignoredNow: { rows: rows.map(({ because: _, ...p }) => p), total: 300 } });
    const html = sectionOf(compareTabOf([calmRun(2, { coverage })]));
    expect(html.match(/<details class="cmp-spec"/g)).toHaveLength(COVERAGE_SPECS_MAX);
    expect(html.match(/data-sign=/g)).toHaveLength(COVERAGE_SPECS_MAX * COVERAGE_LINES_MAX);
    expect(html.match(/data-cmp-row="softened"/g)).toHaveLength(COMPARE_LIST_MAX);
    expect(html.match(/data-cmp-row="ignored-now"/g)).toHaveLength(COMPARE_LIST_MAX);
    expect(html.match(/<li data-change/g)).toHaveLength(60);
  });

  it('lists a limited number of spec lines on the whole page, the comparison that shows first before the others', () => {
    const full = (n: number): ComparedRun => calmRun(n, { coverage: coverageOf([], { specs: Array.from({ length: COVERAGE_SPECS_MAX }, (_, i) => spec(`s${i}`, COVERAGE_LINES_MAX)), specsTotal: COVERAGE_SPECS_MAX }) });
    const html = compareTabOf([full(3), full(2), full(1)], { selected: runId(1) });
    expect(html.match(/data-sign=/g)).toHaveLength(COVERAGE_PAGE_LINES_MAX);
    const sections = html.split('<section class="cmp-run"').slice(1);
    const shown = sections.map((s) => s.match(/data-sign=/g)?.length ?? 0);
    // the chosen one is drawn in full; the rest share what is left, in page order
    expect(shown[2]).toBe(COVERAGE_SPECS_MAX * COVERAGE_LINES_MAX);
    expect(shown[0]).toBe(COVERAGE_PAGE_LINES_MAX - COVERAGE_SPECS_MAX * COVERAGE_LINES_MAX);
    expect(textOf(sections[1]!)).toContain(`and ${COVERAGE_LINES_MAX} more lines, not listed`);
  });
});
