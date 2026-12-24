import {
  changeGroups, checkedWords, COPY, coverageHeadline, isUnheld, lostNote, softenedWords, specLineWords, specsNote, specTitle,
  type ChangeGroup, type CompareNote, type ComparePage, type ComparedRun, type CompareProblem, type CoverageDiff, type CoverageEffect, type CoverageVerdict, type HistoryPoint, type PageList, type ProblemList, type SizesChanged, type SoftenedProblem, type SpecDiff,
} from '@smokejumper/report';
import { plainLine } from '../text';

/** How many rows of a list the terminal shows; the page and the JSON have at most 20 (`COMPARE_LIST_MAX`), and `total` counts them all. */
export const ROWS_SHOWN = 5;
/** How many routes `history --route` names when the route is not known. */
export const NEAREST_SHOWN = 5;

const BYTES_PER_KB = 1024;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const findings = (n: number): string => plural(n, 'finding');

const HOW: Record<ComparedRun['how'], string> = {
  group: 'the previous run of the group',
  'command-and-base-url': 'the previous run of the same command and address',
  chosen: 'the run you chose',
};

const NOTE: Record<CompareNote, string> = {
  'tool-version': 'the tool changed between these runs, so a list may differ for that reason',
  'base-url': 'the two runs are of different addresses',
  command: 'the two runs are of different commands',
  incomplete: 'a run did not complete, so it did not look at every page',
  auth: 'the two runs used a different sign-in',
  'http-access': 'the two runs used a different HTTP access',
  'dev-server': 'the two runs differ in --dev-server, which turns some rules off',
  viewports: 'the two runs used different screen sizes',
  'no-record': 'a run was made before 0.4 and did not record what it looked at, so the comparison is weaker',
};

function problemRow(row: CompareProblem): string {
  const more = row.moreRoutes === undefined ? '' : ` and on ${plural(row.moreRoutes, 'more route')}`;
  return plainLine(`  ${row.level} ${row.source} ${row.route}${more} (${row.viewports.join(', ')}): ${row.message}`);
}

/** A list of findings: its count, then up to 5 rows and how many more. */
function problemList(title: string, list: ProblemList, always: boolean): string[] {
  if (list.total === 0) return always ? [`${title}: none`] : [];
  const lines = [`${title}: ${findings(list.total)}`, ...list.rows.slice(0, ROWS_SHOWN).map(problemRow)];
  const more = list.total - Math.min(list.rows.length, ROWS_SHOWN);
  return more > 0 ? [...lines, `  and ${more} more`] : lines;
}

const kb = (bytes: number | null): string => (bytes === null ? '-' : `${Math.round(bytes / BYTES_PER_KB)} KB`);
const ms = (value: number | null): string => (value === null ? '-' : `${Math.round(value)} ms`);

function pageRow(row: ComparePage): string {
  const parts: string[] = [];
  if (row.changed.includes('lcp')) parts.push(`LCP ${ms(row.before.lcpMs)} to ${ms(row.now.lcpMs)}`);
  if (row.changed.includes('transfer')) parts.push(`transfer ${kb(row.before.transferBytes)} to ${kb(row.now.transferBytes)}`);
  return plainLine(`  ${row.path} at ${row.viewport}: ${parts.join('; ')}`);
}

function pageList(title: string, list: PageList): string[] {
  if (list.total === 0) return [];
  const lines = [`${title}: ${plural(list.total, 'page')}`, ...list.rows.slice(0, ROWS_SHOWN).map(pageRow)];
  const more = list.total - Math.min(list.rows.length, ROWS_SHOWN);
  return more > 0 ? [...lines, `  and ${more} more`] : lines;
}

function notCheckedLines(run: ComparedRun): string[] {
  const n = run.notChecked;
  const parts = [
    n.pages > 0 ? plural(n.pages, 'page') : null,
    n.widths > 0 ? `${plural(n.widths, 'screen size')} on some pages` : null,
    n.checks > 0 ? plural(n.checks, 'check') : null,
  ].filter((part): part is string => part !== null);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
  const clauses = [
    list === '' ? null : `this run did not have ${list} of the earlier run`,
    n.flows > 0 ? `${plural(n.flows, 'flow')} of the earlier run did not run as far` : null,
    n.rules > 0 ? `${plural(n.rules, 'rule')} that ${n.rules === 1 ? 'was' : 'were'} on ${n.rules === 1 ? 'is' : 'are'} off now` : null,
    n.cut > 0 ? `a list was cut on ${plural(n.cut, 'route')}` : null,
  ].filter((clause): clause is string => clause !== null);
  if (n.problems === 0 && clauses.length === 0) return [];
  // what the run did less is not the reason of every problem in the count (a spec can have stopped asking), so it stands beside the count
  return [`not checked in this run: ${[findings(n.problems), ...clauses].join('; ')}`];
}

type ConfigRow = NonNullable<ComparedRun['config']>['rows'][number];

/** The entries of a setting that is a list, 5 of them, under its row. */
function entryLine(label: string, entries: readonly string[] | undefined): string[] {
  if (entries === undefined || entries.length === 0) return [];
  const more = entries.length - ROWS_SHOWN;
  return [plainLine(`    ${label}: ${entries.slice(0, ROWS_SHOWN).join(', ')}${more > 0 ? ` and ${more} more` : ''}`)];
}

const configRow = (r: ConfigRow): string[] => [plainLine(`  ${r.key}: ${r.then} then, ${r.now} now`), ...entryLine('put in', r.added), ...entryLine('taken out', r.removed)];

function configLines(config: ComparedRun['config']): string[] {
  if (config === null) return ['settings: not compared, a run did not store its settings'];
  if (config.total === 0) return [];
  const lines = [`settings that differ: ${config.total}`, ...config.rows.slice(0, ROWS_SHOWN).flatMap(configRow)];
  const more = config.total - Math.min(config.rows.length, ROWS_SHOWN);
  return more > 0 ? [...lines, `  and ${more} more`] : lines;
}

/** A title and up to 5 changes, with how many more there are, the ones the data does not list too; nothing for no change. */
function changeLines(title: string, groups: readonly ChangeGroup[]): string[] {
  const all = groups.flatMap((g) => g.lines);
  const total = groups.reduce((sum, g) => sum + g.lines.length + g.more, 0);
  if (total === 0) return [];
  const shown = all.slice(0, ROWS_SHOWN).map((line) => plainLine(`  ${line}`));
  const more = total - shown.length;
  return [`${title}:`, ...shown, ...(more > 0 ? [`  and ${more} more`] : [])];
}

function specLines(spec: SpecDiff): string[] {
  const shown = spec.lines.slice(0, ROWS_SHOWN).map((line) => plainLine(`  ${line.sign} ${specLineWords(line)}`));
  const more = spec.lines.length + spec.more - shown.length;
  const unheld = isUnheld(spec) ? [`  ${COPY.compare.coverage.unheld}`] : [];
  return [plainLine(specTitle(spec)), ...unheld, ...shown, ...(more > 0 ? [`  and ${more} more lines`] : [])];
}

/** A failing problem that is not fixed and does not fail now: what it is, its id and why (D423). */
const lostRow = (p: SoftenedProblem): string =>
  plainLine(`  ${p.level} ${p.source} ${p.route}${p.moreRoutes === undefined ? '' : ` and on ${plural(p.moreRoutes, 'more route')}`} (${p.viewports.join(', ')}): ${p.message} [${p.id ?? '-'}]: ${softenedWords(p.because)}`);

/** All that the data names of them, at most 20: they are what a PASS does not show. */
function lostLines({ softened, ...coverage }: CoverageDiff): string[] {
  if (softened.total === 0) return [];
  const note = lostNote({ softened, ...coverage });
  const more = softened.total - softened.rows.length;
  const title = `not fixed, and not failing now: ${findings(softened.total)} that failed the earlier run`;
  return [...(note === null ? [] : [note]), title, ...softened.rows.map(lostRow), ...(more > 0 ? [`  and ${more} more`] : [])];
}

/** What was checked (D419): the headline, then less, softer and the other changes, the failing problems that went, then the lines of the specs that differ. */
function coverageLines(run: ComparedRun, nowVerdict: CoverageVerdict | undefined): string[] {
  const { coverage } = run;
  if (coverage === undefined) return [];
  const headline = coverageHeadline(coverage, run.verdict, nowVerdict);
  const groups = changeGroups(coverage);
  const of = (...effects: CoverageEffect[]): ChangeGroup[] => groups.filter((g) => effects.includes(g.effect));
  const specs = coverage.specs.slice(0, ROWS_SHOWN);
  const moreSpecs = Math.max(coverage.specsTotal, coverage.specs.length) - specs.length;
  return [
    ...(headline === null ? [] : [plainLine(headline.text)]),
    ...(run.failedBefore === undefined ? [] : [plainLine(`Run ${run.failedBefore.ref} ${run.failedBefore.what}.`)]),
    ...changeLines('checked less', of('less')),
    ...changeLines('judged more softly', of('softer')),
    ...changeLines('also changed', of('narrowed', 'more', 'stricter', 'neutral')),
    ...lostLines(coverage),
    ...specs.flatMap(specLines),
    ...(moreSpecs > 0 ? [`and ${moreSpecs} more specs differ`] : []),
  ];
}

/**
 * The short result of one comparison, for the terminal: what is new, fixed, fails the run now, still there, not checked (and why), not
 * compared, slower, faster, the settings that differ, and how the two runs differ. Counts are of findings matched by group key (a defect on 20 routes is one).
 * What was checked less or judged more softly comes first (`coverageLines`); `nowVerdict` words its headline.
 * Every value that came from a report goes through `plainLine`. `nowRef` is the newer run; the older one is always "then".
 */
export function compareLines(run: ComparedRun, nowRef: string, nowVerdict?: CoverageVerdict): string[] {
  const lines = [`compare: ${plainLine(nowRef)} (now) with ${plainLine(run.ref)} (then), ${HOW[run.how]}`];
  lines.push(...coverageLines(run, nowVerdict));
  lines.push(...problemList('new', run.fresh, true));
  lines.push(...problemList('fixed', run.fixed, true));
  lines.push(...problemList('fails the run now, and did not then', run.nowGating, false));
  lines.push(run.still === 0 ? 'still there: none' : `still there: ${findings(run.still)}`);
  // a problem that this run ignores is not one of the still there: the two counts are apart, as on the page and in the JSON
  if (run.nowIgnored > 0) lines.push(`ignored now: ${findings(run.nowIgnored)}`);
  lines.push(...notCheckedLines(run));
  if (run.notCompared > 0) lines.push(`not compared: ${findings(run.notCompared)} (a list was cut in one of the runs, or a limit that can hide them differs)`);
  if (run.unseen > 0) lines.push(`not seen before: ${findings(run.unseen)} (the earlier run did not look for them)`);
  lines.push(...pageList('slower', run.slower), ...pageList('faster', run.faster));
  lines.push(...configLines(run.config));
  for (const note of run.notes) lines.push(plainLine(`note: ${note === 'viewports' && run.sizes !== undefined ? sizesLine(run.sizes) : NOTE[note]}`));
  // last: a note on what the two reports can tell, after what is known to differ
  const specs = run.coverage === undefined ? null : specsNote(run.coverage);
  if (specs !== null) lines.push(`note: ${specs}`);
  return lines;
}

/** The `viewports` note with the sizes in words; a height alone does not mean that the sizes differ. */
function sizesLine({ added, removed, resized }: SizesChanged): string {
  const { list, heights } = COPY.compare.sizes;
  return [
    added.length + removed.length === 0 ? '' : NOTE.viewports,
    added.length === 0 ? '' : `new in this run: ${list(added)}`,
    removed.length === 0 ? '' : `not used in this run: ${list(removed)}`,
    resized.length === 0 ? '' : heights(resized),
  ].filter((part) => part !== '').join('; ');
}

function table(rows: string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((row) => row[i]?.length ?? 0)));
  return rows.map((row) => row.map((text, i) => (i === row.length - 1 ? text : text.padEnd(widths[i] ?? 0))).join('  '));
}

/**
 * The runs over time, oldest first, one row each; the newest, which the history is of, is marked `(latest)`. CHECKED, what a run
 * was asked to check, is there when a run holds the counts, and is `-` for a run that does not.
 */
export function historyLines(points: readonly HistoryPoint[]): string[] {
  const checked = points.some((p) => p.checked !== undefined);
  const rows = points.map((p) => [
    `${plainLine(p.ref)}${p.current ? ' (latest)' : ''}`, plainLine(p.startedAt), p.verdict, String(p.must), String(p.should), String(p.pages), p.medianLcpMs === null ? '-' : ms(p.medianLcpMs),
    ...(checked ? [p.checked === undefined ? '-' : checkedWords(p.checked)] : []),
  ]);
  return table([['REF', 'STARTED', 'VERDICT', 'MUST', 'SHOULD', 'PAGES', 'MEDIAN LCP', ...(checked ? ['CHECKED'] : [])], ...rows]);
}

/** One page pass of one run of a route: the values `history --route` shows. */
export interface RoutePoint {
  ref: string;
  startedAt: string;
  viewport: number;
  lcpMs: number | null;
  cls: number | null;
  inpMs: number | null;
  transferBytes: number | null;
}

const cls = (value: number | null): string => (value === null ? '-' : String(Math.round(value * 1000) / 1000));

/** A route over the runs: one table for each screen size, oldest run first, `-` for a value a run does not have. */
export function routeLines(route: string, points: readonly RoutePoint[]): string[] {
  const lines = [`route ${plainLine(route)}`];
  const widths = [...new Set(points.map((p) => p.viewport))].sort((a, b) => a - b);
  for (const width of widths) {
    const rows = points.filter((p) => p.viewport === width).map((p) => [plainLine(p.ref), plainLine(p.startedAt), ms(p.lcpMs), cls(p.cls), ms(p.inpMs), kb(p.transferBytes)]);
    lines.push(`${width} px`, ...table([['REF', 'STARTED', 'LCP', 'CLS', 'INP', 'TRANSFER'], ...rows]).map((line) => `  ${line}`));
  }
  return lines;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min((row[j] as number) + 1, (next[j - 1] as number) + 1, (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length] as number;
}

/** The routes nearest to a typed one, by edit distance and then by text, at most 5. */
export function nearestRoutes(route: string, routes: readonly string[]): string[] {
  const unique = [...new Set(routes)];
  return unique
    .map((candidate) => ({ candidate, d: distance(route, candidate) }))
    .sort((a, b) => a.d - b.d || (a.candidate < b.candidate ? -1 : a.candidate > b.candidate ? 1 : 0))
    .slice(0, NEAREST_SHOWN)
    .map((entry) => entry.candidate);
}
