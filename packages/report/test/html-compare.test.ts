import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { COMPARE_LIST_MAX, COMPARE_MESSAGE_MAX, type CompareExtras, type ComparedRun, type PreviousNone } from '../src/html/extras';
import { TAB_IDS } from '../src/html/context';
import { dataValues, tab, textOf } from './helpers';
import { busyRun, calmRun, compareOf, fullRun, HOSTILE, hostileRun, pageReport, problem, runId } from './compare-fixture';

const compareTab = (extras: CompareExtras | undefined): string => tab(renderHtml(pageReport(), extras === undefined ? {} : { compare: extras }), 'compare');
/** The sections of the comparisons, one text each, in page order. */
const sectionsOf = (html: string): string[] => html.split('<section class="cmp-run"').slice(1);
/** `needle` appears in `text` at a place, and each later needle after the one before it. */
function inOrder(text: string, needles: string[]): void {
  let at = -1;
  for (const needle of needles) {
    const found = text.indexOf(needle, at + 1);
    expect(found, `"${needle}" comes after the one before it`).toBeGreaterThan(at);
    at = found;
  }
}

describe('the Compare tab in the strip', () => {
  it('stands right after Findings, with the id compare', () => {
    expect(TAB_IDS).toEqual(['overview', 'findings', 'compare', 'routes', 'performance', 'network', 'anomalies', 'review']);
    const html = renderHtml(pageReport(), { compare: compareOf([busyRun(1)]) });
    const links = [...html.matchAll(/<li><a href="#([a-z]+)"/g)].map((m) => m[1]);
    expect(links.slice(0, 3)).toEqual(['overview', 'findings', 'compare']);
    expect(html).toContain('<section id="compare" class="tab" aria-labelledby="t-compare"><p class="tab-title" id="t-compare">Compare</p>');
  });

  it('counts the new problems against the run it shows: two words on the tab, and the full words as the name of the tab', () => {
    const html = renderHtml(pageReport(), { compare: compareOf([busyRun(2), busyRun(1, { fresh: { rows: [problem(9)], total: 1 } })]) });
    expect(html).toContain('<a href="#compare" aria-label="Compare 2 new findings">Compare <span class="tab-c">2 new</span></a>');
    const picked = renderHtml(pageReport(), { compare: compareOf([busyRun(2), busyRun(1, { fresh: { rows: [problem(9)], total: 1 } })], { selected: runId(1) }) });
    expect(picked).toContain('<a href="#compare" aria-label="Compare 1 new finding">Compare <span class="tab-c">1 new</span></a>');
  });

  it('says the same two words and the same name in the data that the script puts on the tab when the choice changes', () => {
    const html = compareTab(compareOf([busyRun(2), calmRun(1)]));
    expect(dataValues(html, 'count-label')).toEqual(['2 new', '0 new']);
    expect(dataValues(html, 'count-name')).toEqual(['2 new findings', '0 new findings']);
  });

  it('gives no other tab a name of its own: their counts are short enough to be read as they stand', () => {
    const html = renderHtml(pageReport(), { compare: compareOf([busyRun(2)]) });
    expect(html.match(/<a href="#[a-z]+" aria-label=/g)).toHaveLength(1);
  });

  it('shows no number when there is no comparison to count', () => {
    for (const compare of [undefined, compareOf([])]) {
      const html = renderHtml(pageReport(), compare === undefined ? {} : { compare });
      expect(html).toContain('<a href="#compare">Compare</a>');
    }
  });
});

// "problem" is what the header counts (a card); a comparison matches by group key, so it may hold more than the header does
describe('what a comparison calls the things it counts', () => {
  it('calls them findings, and says once how they relate to the problems of the header', () => {
    const text = textOf(compareTab(compareOf([busyRun(3)])));
    expect(text).toContain('A finding here is counted once, on however many routes it is; one problem of the header can hold several.');
    expect(text).toContain('New findings (2)');
    expect(text).toContain('Fixed findings (2)');
    expect(text).not.toContain('New problems');
  });
});

describe('the Compare tab without a comparison', () => {
  it('is not empty: one sentence says why, and the command is named, when the page was drawn with no comparison', () => {
    const html = compareTab(undefined);
    expect(dataValues(html, 'part')).toEqual(expect.arrayContaining(['hint', 'cmp-none', 'cmp-command']));
    expect(textOf(html)).toContain(COPY.compare.none.absent);
    expect(textOf(html)).toContain('To compare with any other run, use smokejumper compare --with <run>.'); // names the flag: the bare command does not say how
    expect(html).not.toContain('cmp-pick');
    expect(html).not.toContain('data-compare-run');
  });

  it.each<[PreviousNone | undefined]>([['no-earlier-run'], ['outside-runs-dir'], ['unreadable'], ['no-pages'], [undefined]])('says its own sentence for a comparison with no run and the reason %s', (none) => {
    const html = compareTab(compareOf([], none === undefined ? {} : { none }));
    expect(textOf(html)).toContain(COPY.compare.none[none ?? 'no-earlier-run']);
    expect(textOf(html)).toContain('smokejumper compare --with <run>');
  });

  it('gives each reason words of its own', () => {
    const reasons = [...Object.values(COPY.compare.none)];
    expect(new Set(reasons).size).toBe(reasons.length);
  });
});

describe('the picker and the comparisons it chooses between', () => {
  const runs = Array.from({ length: 12 }, (_, i) => busyRun(12 - i));
  const html = compareTab(compareOf(runs));

  it('is a labelled select, hidden until the script shows it, with the date, the result and the reference of at most 10 runs', () => {
    expect(html).toContain('<div class="cmp-pick" data-part="cmp-pick" hidden><label for="cmp-run">Compare with</label><select id="cmp-run">');
    const options = [...html.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)];
    expect(options).toHaveLength(10);
    expect(options[0]![3]).toBe(`2026-12-12 10:00 UTC · Failed · ${runId(12)}`);
    expect(options.map((o) => o[2] !== undefined)).toEqual([true, ...Array(9).fill(false)]); // the first run is the choice when none was named
  });

  it('puts every comparison on the page, one under another, each under a heading of its own', () => {
    const sections = sectionsOf(html);
    expect(sections).toHaveLength(10);
    expect(sections.map((s) => /<h2 id="(cmp-h-\d+)">([^<]*)<\/h2>/.exec(s)![2])).toEqual(runs.slice(0, 10).map((r) => `Compared with ${r.ref}`));
    expect(new Set(dataValues(html, 'compare-run')).size).toBe(10);
    expect(sections.some((s) => /\shidden[\s>]/.test(s.slice(0, s.indexOf('>'))))).toBe(false); // nothing is hidden by the markup: without the script all are seen
  });

  it('marks the run that `selected` names, and the first when it names none or one that is not there', () => {
    const marked = (selected: string | null): string => {
      const page = compareTab(compareOf(runs, { selected }));
      return /<option value="([^"]*)" selected>/.exec(page)![1]!;
    };
    expect(marked(runId(7))).toBe(runId(7));
    expect(marked(null)).toBe(runId(12));
    expect(marked('not-a-run')).toBe(runId(12));
  });
});

describe('what a comparison says, in order', () => {
  const html = compareTab(compareOf([busyRun(3, { notes: ['incomplete'] })]));
  const run = sectionsOf(html)[0]!;

  it('goes from the notes to the result, then what fails now, new, fixed, slower and faster, then the counts, what was not checked and the settings', () => {
    inOrder(run, ['data-part="cmp-notes"', 'data-part="cmp-result"', 'data-cmp-list="gating"', 'data-cmp-list="fresh"', 'data-cmp-list="fixed"', 'data-cmp-list="slower"', 'data-cmp-list="faster"', 'data-part="cmp-counts"', 'data-part="cmp-not-checked"', 'data-part="cmp-config"']);
  });

  it('says the result in one sentence that does not read as a verdict on the run', () => {
    const sentence = textOf(/<p class="cmp-result"[^>]*>([\s\S]*?)<\/p>/.exec(run)![1]!);
    expect(sentence).toBe('Since then: 2 new findings, 1 finding that now fails the run, 2 findings fixed, 1 page slower, 1 page faster.');
    expect(sentence).not.toMatch(/\b(good|better|worse|passed|clean|green)\b/i);
  });

  it('says that nothing changed in the result sentence alone for a calm comparison: no list, no heading of one, no count, and one short line for what was not checked and for the settings', () => {
    const calm = sectionsOf(compareTab(compareOf([calmRun(4)])))[0]!;
    expect(textOf(/<p class="cmp-result"[^>]*>([\s\S]*?)<\/p>/.exec(calm)![1]!)).toBe('Nothing is new, fixed, slower or faster since then.');
    expect(dataValues(calm, 'cmp-empty')).toEqual(['not-checked', 'config']);
    expect(calm).not.toContain('<h4');
    expect(calm).not.toContain('data-cmp-list');
    expect(calm).not.toContain('cmp-nothing-else');
    expect(calm).not.toContain('data-part="cmp-lists"');
    expect(calm).not.toContain('cmp-counts');
    expect(textOf(calm)).not.toContain('Counts');
    expect(textOf(calm)).not.toContain('(0)');
    expect(calm).not.toContain('<ul data-part="cmp-not-checked">');
  });

  it.each<[string, Partial<ComparedRun>]>([
    ['a note says that the runs differ (rules off with --dev-server)', { notes: ['dev-server'] }],
    ['a different sign-in', { notes: ['auth'] }],
    ['a list was cut in one of the runs', { notCompared: 2 }],
  ])('finding L5: does not say that this run looked at everything when %s', (_name, over) => {
    const html = sectionsOf(compareTab(compareOf([calmRun(4, over)])))[0]!;
    expect(textOf(html)).not.toContain(COPY.compare.notChecked.none);
    expect(dataValues(html, 'cmp-empty')).not.toContain('not-checked');
  });

  it('finding L5: says it when the only note is that the tool changed (that note is not about what was looked at)', () => {
    const html = sectionsOf(compareTab(compareOf([calmRun(4, { notes: ['tool-version'], toolVersion: '0.2.0' })])))[0]!;
    expect(dataValues(html, 'cmp-empty')).toContain('not-checked');
  });

  it('leaves out an empty list and closes the lists with one sentence that names what was looked for and is empty', () => {
    const some = sectionsOf(compareTab(compareOf([busyRun(4, { nowGating: { rows: [], total: 0 }, slower: { rows: [], total: 0 }, faster: { rows: [], total: 0 } })])))[0]!;
    expect(dataValues(some, 'cmp-list')).toEqual(['fresh', 'fixed']);
    expect(textOf(some)).not.toContain('(0)');
    expect(textOf(/<p class="[^"]*" data-part="cmp-nothing-else">([\s\S]*?)<\/p>/.exec(some)![1]!)).toBe('Nothing else: no finding that fails the run only now, no page slower or faster.');
    // the sentence closes the lists: it stands after the last of them and before the counts
    expect(some.indexOf('data-cmp-list="fixed"')).toBeLessThan(some.indexOf('data-part="cmp-nothing-else"'));
    expect(some.indexOf('data-part="cmp-nothing-else"')).toBeLessThan(some.indexOf('data-part="cmp-counts"'));
  });

  it.each<[string, Partial<ComparedRun>, string]>([
    ['slower', { slower: { rows: [], total: 0 } }, 'Nothing else: no page slower.'],
    ['faster', { faster: { rows: [], total: 0 } }, 'Nothing else: no page faster.'],
    ['new problems', { fresh: { rows: [], total: 0 } }, 'Nothing else: no new finding.'],
    ['fixed problems', { fixed: { rows: [], total: 0 } }, 'Nothing else: no finding fixed.'],
  ])('names a single empty list in its own words (%s)', (_name, over, sentence) => {
    const html = sectionsOf(compareTab(compareOf([busyRun(4, over)])))[0]!;
    expect(textOf(/<p class="[^"]*" data-part="cmp-nothing-else">([\s\S]*?)<\/p>/.exec(html)![1]!)).toBe(sentence);
  });

  it('writes no closing sentence when every list has rows', () => {
    expect(sectionsOf(compareTab(compareOf([busyRun(4)])))[0]).not.toContain('cmp-nothing-else');
  });

  it('keeps the heading of the lists when the tool changed, also when no list has a row (the change of tool is the news)', () => {
    const html = sectionsOf(compareTab(compareOf([calmRun(4, { notes: ['tool-version'], toolVersion: '0.2.0' })])))[0]!;
    expect(html).toContain('data-tool-changed');
    expect(html).not.toContain('<h4');
  });

  it('leaves out a count of zero, and the whole block when all four are zero', () => {
    const html = sectionsOf(compareTab(compareOf([busyRun(4, { still: 0, unseen: 0 })])))[0]!;
    expect(textOf(/<dl class="cmp-counts"[^>]*>([\s\S]*?)<\/dl>/.exec(html)![1]!)).toBe('Ignored now 1 in both runs, and ignored on purpose in this one Not compared 3 a list was cut in one of the runs, or a limit that can hide them differs, so they cannot be told apart');
    expect(sectionsOf(compareTab(compareOf([busyRun(4, { still: 0, unseen: 0, nowIgnored: 0, notCompared: 0 })])))[0]).not.toContain('cmp-counts');
  });

  it('counts the problems that are still there, ignored now, not seen before and not compared, each with what it means', () => {
    const counts = textOf(/<dl class="cmp-counts"[^>]*>([\s\S]*?)<\/dl>/.exec(run)![1]!);
    expect(counts).toBe('Still there 12 in both runs Ignored now 1 in both runs, and ignored on purpose in this one Not seen before 2 in this run only, and the earlier run did not look for them Not compared 3 a list was cut in one of the runs, or a limit that can hide them differs, so they cannot be told apart');
  });

  it('says what was not checked in this run: pages, screen sizes, checks, user journeys, rules, cut lists and problems', () => {
    const list = textOf(/<ul data-part="cmp-not-checked">([\s\S]*?)<\/ul>/.exec(run)![1]!);
    expect(list).toBe('38 pages of the earlier run were not in this run 1 screen size of the earlier run was not used on some pages 2 checks of the earlier run did not run 1 user journey of the earlier run did not run as far 3 rules that were on in the earlier run are off in this run A list was cut by its own limit in one of the runs on 2 routes, so a problem there can be missing 4 findings of the earlier run cannot be called fixed, because this run did not look for them');
  });

  it.each<[string, Partial<ComparedRun['notChecked']>, string]>([
    ['a rule that was on in the earlier run is off', { rules: 1 }, '1 rule that was on in the earlier run is off in this run'],
    ['a list was cut on a route', { cut: 1 }, 'A list was cut by its own limit in one of the runs on 1 route, so a problem there can be missing'],
    ['a flow stopped earlier than it did', { flows: 1 }, '1 user journey of the earlier run did not run as far'],
    ['a screen size is not used on one page', { widths: 1 }, '1 screen size of the earlier run was not used on some pages'],
  ])('finding F9: says what is true when %s, and not that this run looked at everything', (_name, over, line) => {
    const html = sectionsOf(compareTab(compareOf([calmRun(4, { notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, rules: 0, cut: 0, ...over } })])))[0]!;
    expect(textOf(/<ul data-part="cmp-not-checked">([\s\S]*?)<\/ul>/.exec(html)![1]!)).toBe(line);
    expect(textOf(html)).not.toContain(COPY.compare.notChecked.none);
  });

  it('lists the settings that differ, then and now, and says when a run did not record its config', () => {
    expect(textOf(/<ul class="cmp-config"[^>]*>([\s\S]*?)<\/ul>/.exec(run)![1]!)).toBe('viewports then [375,768,1440] now [390]');
    const unknown = sectionsOf(compareTab(compareOf([busyRun(5, { config: null })])))[0]!;
    expect(textOf(unknown)).toContain(COPY.compare.config.unknown);
    expect(unknown).not.toContain('cmp-config');
  });

  it('names the run, the date, the result, the command, the address, the commit and how the run was picked', () => {
    expect(textOf(/<dl class="cmp-meta">([\s\S]*?)<\/dl>/.exec(run)![1]!)).toBe('Made 2026-12-03 10:00 UTC Result Failed Command crawl Address http://localhost:3100 Commit c0ffee1 on main Picked the earlier run of this group');
  });
});

describe('the problems of a comparison', () => {
  const html = compareTab(compareOf([busyRun(3)]));
  const rows = (kind: string): string[] => [...html.matchAll(new RegExp(`<li data-cmp-row="${kind}"[\\s\\S]*?</li>`, 'g'))].map((m) => m[0]);

  it('links a new problem and one that fails now to its card on the Findings tab, and a fixed one to nothing', () => {
    expect(rows('fresh')[0]).toContain('<a href="#finding-abc123def456">Content 1 does not fit the screen</a>');
    expect(rows('gating')[0]).toContain('<a href="#finding-abc123def456">Content 5 does not fit the screen</a>');
    expect(rows('fresh')[1]).not.toContain('<a '); // no id: the problem has no card to go to
    expect(rows('fixed').join('')).not.toContain('<a ');
  });

  it('links a fixed problem to nothing even when its id is that of a card of this run (control: the same id links in a new problem)', () => {
    const page = compareTab(compareOf([busyRun(3, { fixed: { rows: [problem(1, { id: 'abc123def456' })], total: 1 } })]));
    const fixed = [...page.matchAll(/<li data-cmp-row="fixed"[\s\S]*?<\/li>/g)].map((m) => m[0]);
    expect(fixed).toHaveLength(1);
    expect(fixed[0]).not.toContain('#finding-');
    expect(page).toContain('href="#finding-abc123def456"');
  });

  it('links only to a card that is on the page: an id that is not a finding of this run gets no link', () => {
    const page = compareTab(compareOf([busyRun(3, { fresh: { rows: [problem(1, { id: 'zzzzzzzzzzzz' })], total: 1 } })]));
    expect(page).not.toContain('#finding-zzzzzzzzzzzz');
  });

  it('tells each state by a word, and a fixed problem by a plain level word with no level colour and no mark of a level', () => {
    expect(rows('fresh').every((r) => r.includes('<span class="cmp-state">New</span>'))).toBe(true);
    expect(rows('gating')[0]).toContain('<span class="cmp-state">Fails now</span>');
    const fixed = rows('fixed');
    expect(fixed.every((r) => r.includes('<span class="cmp-state">Fixed</span>'))).toBe(true);
    expect(fixed[0]).toContain('<span class="cmp-level">Must fix</span>');
    expect(fixed.join('')).not.toContain('<svg');
    expect(fixed.join('')).not.toContain('data-level');
    expect(rows('fresh')[0]).toContain('data-level="must"'); // control: a new problem does carry the mark of its level
  });

  it('says where a problem is: its route, the routes beyond it and the screen sizes', () => {
    expect(textOf(rows('fresh')[0]!)).toContain('/shop/route-1 and 2 more routes');
    expect(textOf(rows('fresh')[1]!)).toContain('/shop/route-2 at 375 px');
  });

  it('cuts a list to its cap and says how many more there are, also when the data holds more rows than the cap', () => {
    const many = Array.from({ length: COMPARE_LIST_MAX + 5 }, (_, i) => problem(i));
    const page = compareTab(compareOf([busyRun(3, { fresh: { rows: many, total: 80 } })]));
    expect(page.match(/data-cmp-row="fresh"/g)).toHaveLength(COMPARE_LIST_MAX);
    expect(textOf(page)).toContain(`New findings (80)`);
    expect(textOf(page)).toContain('and 60 more, not listed');
    expect(page).toContain('data-cmp-more="fresh"');
  });

  it('cuts a message to 200 characters', () => {
    const long = 'm'.repeat(COMPARE_MESSAGE_MAX + 50);
    const page = compareTab(compareOf([busyRun(3, { fresh: { rows: [problem(1, { message: long })], total: 1 } })]));
    expect(page).toContain(`${'m'.repeat(COMPARE_MESSAGE_MAX - 1)}…`);
    expect(page).not.toContain('m'.repeat(COMPARE_MESSAGE_MAX));
  });

  it('lists the pages that got slower and faster with the numbers of both runs, and says when transfer was not compared', () => {
    expect(textOf(/<li data-cmp-page[^>]*data-cmp-row="slower"[\s\S]*?<\/li>/.exec(html)![0])).toBe('/shop/route-6 at 375 px LCP 3.1 s, was 1.5 s; transfer 2.4 MB, was 1.1 MB');
    expect(textOf(/<li data-cmp-page[^>]*data-cmp-row="faster"[\s\S]*?<\/li>/.exec(html)![0])).toBe('/shop/route-7 at 375 px LCP 1.5 s, was 3.1 s; transfer 1.1 MB, was 2.4 MB');
    expect(html).not.toContain('data-part="cmp-transfer"');
    const noTransfer = compareTab(compareOf([busyRun(3, { transferCompared: false })]));
    expect(textOf(noTransfer)).toContain(COPY.compare.page.transferNotCompared);
  });

  it('says that a value is not measured when a run has none', () => {
    const page = compareTab(compareOf([busyRun(3, { slower: { rows: [{ ...pageOf(), before: { lcpMs: null, transferBytes: null } }], total: 1 } })]));
    expect(textOf(page)).toContain('LCP 3.1 s, was not measured; transfer 2.4 MB, was not measured');
  });
});

function pageOf(): ComparedRun['slower']['rows'][number] {
  return { route: '/a', path: '/a', viewport: 375, before: { lcpMs: 1, transferBytes: 1 }, now: { lcpMs: 3100, transferBytes: 2_500_000 }, changed: ['lcp', 'transfer'] };
}

describe('the notes of a comparison', () => {
  const notes: Array<[ComparedRun['notes'][number], string]> = [
    ['base-url', 'The two runs scanned different addresses (then http://old.test, now http://localhost:3100).'],
    ['command', 'The two runs were made by different commands (then run, now crawl).'],
    ['incomplete', 'At least one of the two runs did not finish.'],
    ['auth', 'The two runs had a different sign-in.'],
    ['http-access', 'The two runs had a different HTTP access'],
    ['dev-server', 'One of the runs was made against a dev server'],
    ['viewports', 'The two runs used different screen sizes.'],
    ['no-record', 'One of the runs was made before 0.4 and does not record which checks ran, so this comparison is weaker'],
  ];

  it.each(notes)('says the note %s as a plain sentence, and what it means for the reader', (note, start) => {
    const html = sectionsOf(compareTab(compareOf([calmRun(2, { notes: [note], toolVersion: '0.2.0', baseURL: 'http://old.test', command: 'run' })])))[0]!;
    const sentence = textOf(new RegExp(`<li data-note="${note}">([\\s\\S]*?)</li>`).exec(html)![1]!);
    expect(sentence.startsWith(start)).toBe(true);
    expect(sentence.length).toBeGreaterThan(start.length - 5);
    expect(sentence).toMatch(/\b(not|no|fewer|only|may|can|weaker)\b/); // each says what the difference means
  });

  it('puts the notes before the result', () => {
    const html = sectionsOf(compareTab(compareOf([calmRun(2, { notes: ['auth', 'incomplete'] })])))[0]!;
    expect(dataValues(html, 'note')).toEqual(['auth', 'incomplete']);
    expect(html.indexOf('data-part="cmp-notes"')).toBeLessThan(html.indexOf('data-part="cmp-result"'));
  });

  it('puts the lists under a heading that says the tool changed when the version differs, and under a plain one when it does not', () => {
    const changed = sectionsOf(compareTab(compareOf([calmRun(2, { notes: ['tool-version'], toolVersion: '0.2.0' })])))[0]!;
    expect(textOf(/<section data-part="cmp-lists"[^>]*>\s*<h3[^>]*>([\s\S]*?)<\/h3>/.exec(changed)![1]!)).toBe('The tool changed between these runs (then 0.2.0, now 0.0.0): a change in how problems are matched can show as fixed and new at once');
    expect(changed).toContain('data-tool-changed');
    const plain = sectionsOf(compareTab(compareOf([busyRun(2)])))[0]!;
    expect(textOf(/<section data-part="cmp-lists"[^>]*>\s*<h3[^>]*>([\s\S]*?)<\/h3>/.exec(plain)![1]!)).toBe('What changed');
    expect(plain).not.toContain('data-tool-changed');
  });

  it('says that the tool changed once, in the heading of the lists, and not again as a note before the result', () => {
    const html = sectionsOf(compareTab(compareOf([calmRun(2, { notes: ['tool-version', 'auth'], toolVersion: '0.2.0' })])))[0]!;
    expect(dataValues(html, 'note')).toEqual(['auth']);
    expect(html).not.toContain('different versions of smokejumper');
    expect(html.match(/0\.2\.0/g)).toHaveLength(1);
    const alone = sectionsOf(compareTab(compareOf([calmRun(2, { notes: ['tool-version'], toolVersion: '0.2.0' })])))[0]!;
    expect(alone).not.toContain('data-part="cmp-notes"'); // no empty list of notes when this was the only one
  });

  it('says once, for the whole tab, that one comparison is one sample and that AI review results are not compared', () => {
    const html = compareTab(compareOf([busyRun(1), busyRun(2)]));
    expect(html.split(COPY.compare.oneSample).length - 1).toBe(1);
    expect(html.split(COPY.compare.aiNotCompared).length - 1).toBe(1);
  });
});

describe('the commands the tab prints', () => {
  /** The line under the picker, as the markup holds it (the angle brackets of the placeholder are escaped). */
  const OTHER_RUN = 'smokejumper compare --with &lt;run&gt;';
  const commands = (html: string): string[] => [...html.matchAll(/<p class="muted" data-part="cmp-command">[\s\S]*?<code>([^<]*)<\/code>/g)].map((m) => m[1]!);

  it('holds the id of a run only when it matches the pattern of one', () => {
    const named = { ...pageReport(), run: { ...pageReport().run, id: runId(9), runName: 'pr-42' } };
    const html = tab(renderHtml(named, { compare: compareOf([calmRun(4)]) }), 'compare');
    expect(commands(html)).toEqual([OTHER_RUN, `smokejumper compare pr-42/${runId(9)} --with ${runId(4)}`]);
  });

  it('prints the plain command for a reference that does not match, and never a reference with markup in it', () => {
    const html = compareTab(compareOf([calmRun(4, { ref: HOSTILE }), calmRun(5, { ref: 'x y' }), calmRun(6, { ref: '../../etc' })]));
    expect(commands(html)).toEqual([OTHER_RUN, 'smokejumper compare', 'smokejumper compare', 'smokejumper compare']);
    expect(html).not.toContain('--with <img');
  });

  it('prints the plain command when this run has no id of the right shape', () => {
    const odd = { ...pageReport(), run: { ...pageReport().run, id: 'shop-42' } };
    const html = tab(renderHtml(odd, { compare: compareOf([calmRun(4)]) }), 'compare');
    expect(commands(html)).toEqual([OTHER_RUN, 'smokejumper compare']);
  });
});

describe('every text of a comparison is written as text', () => {
  const html = compareTab(compareOf([hostileRun(2)]));

  it('holds no markup of the report: no element, no script, no attribute break-out', () => {
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    // the text holds `onerror=` as text, also inside a quoted attribute value; no element has the attribute itself
    expect(html.replace(/"[^"]*"/g, '""')).not.toMatch(/<[a-z][^>]*\sonerror=/i);
    expect(html).not.toContain('"\'');
  });

  it('shows the text as it was written, in the heading, the notes, the rows, the pages and the settings', () => {
    const text = textOf(html);
    expect(text.split(HOSTILE).length - 1).toBeGreaterThanOrEqual(12);
    expect(text).toContain(`Compared with ${HOSTILE}2`);
  });

  it('links no card for an id that the page does not hold', () => {
    expect(html).not.toMatch(/href="#finding-[^"]*&lt;/);
  });
});

describe('the size of the Compare tab at its bounds', () => {
  it('writes each comparison once: 10 full comparisons, none a second time for print', () => {
    const html = compareTab(compareOf(Array.from({ length: 10 }, (_, i) => fullRun(i + 1))));
    expect(html.match(/data-compare-run="/g)).toHaveLength(10);
    expect(html.match(/data-cmp-list="fresh"/g)).toHaveLength(10);
    expect(html.match(/data-cmp-row="fresh"/g)).toHaveLength(10 * COMPARE_LIST_MAX);
  });
});
