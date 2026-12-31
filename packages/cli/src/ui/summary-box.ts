import { appSourceLabel, countPhrase, countRun, gateCounts, gatePhrase, ranChecks, darkWords, ciNote, reportOnlyNote, type PageResult, type Report } from '@smokejumper/core';
import { cardCounts, mustFixOrder } from '@smokejumper/report';
import { anomalyLine, redirectLines, skippedStepLines } from '../commands/summary';
import { incompleteLines } from '../incomplete';
import { hintText, type Hint } from '../next-steps/types';
import { screensLine, wasSignedIn } from '../screens-note';
import { plainLine } from '../text';
import { fit, visibleWidth, type Style, type Tone } from './style';

export interface SummaryInput {
  report: Report;
  reportPath: string;
  /** the path of the copy that can be sent to someone, when the run wrote one */
  shareablePath?: string;
  /** the warnings follow the box, one per line */
  verbose?: boolean;
  /** how this run compares with an earlier one: the last line of the box before the links, `compare: <text>` */
  compare?: string;
  /** next steps for a person: a `Next` section inside the box, as many of them as fit (`hintRows`) */
  next?: readonly Hint[];
  /** the height of the terminal, when it says: the box never grows past it, so the verdict and the report path stay on screen */
  rows?: number;
}

/** how many fixes and how many slow pages the box lists */
export const SUMMARY_FIXES = 3;
export const SUMMARY_SLOWEST = 3;

/** the widest the box is, however wide the terminal */
const MAX_BOX_COLUMNS = 100;
const COMMIT_CHARS = 7;
/** a piece of a line and the tones it is drawn in, the first innermost: `['FAIL', 'fail', 'bold']` is bold red */
type Part = readonly [text: string, ...tones: Tone[]];

/** The word of the verdict and its colour, as the plain summary names them: exit 0 PASS, exit 1 FAIL, any other INCOMPLETE. */
function verdictOf(exitCode: number): { word: string; tone: Tone } {
  if (exitCode === 0) return { word: 'PASS', tone: 'ok' };
  return exitCode === 1 ? { word: 'FAIL', tone: 'fail' } : { word: 'INCOMPLETE', tone: 'warn' };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** A number, in `tone` when it is above 0. */
const count = (n: number, tone: Tone): Part => (n > 0 ? [String(n), tone] : [String(n)]);

/** The lines of the commit and the app of the run, each as the parts of one line. */
function provenanceParts(report: Report): Part[][] {
  const lines: Part[][] = [];
  const { git } = report.run;
  if (git) {
    const where = git.branch === null ? ' (detached)' : ` on ${plainLine(git.branch)}`;
    const line: Part[] = [[`commit ${plainLine(git.commit.slice(0, COMMIT_CHARS))}${where}`]];
    if (git.dirty === true) {
      const files = git.changedFiles === null ? '' : `: ${plural(git.changedFiles, 'file', 'files')} not committed`;
      line.push([`  dirty${files}`, 'warn']);
    } else if (git.dirty === null) {
      line.push(['  uncommitted changes not checked', 'dim']);
    }
    lines.push(line);
  }
  if (report.run.app) lines.push([[`app ${plainLine(report.run.app.version)} (${appSourceLabel(report.run.app.source)})`]]);
  return lines;
}

const pageRan = (p: PageResult): boolean => p.kind === 'page' && ranChecks(p);

/** One line of the box: every part is plain text cut together to `columns`, then toned, then padded with spaces to `columns`. */
function boxLine(parts: Part[], columns: number, style: Style): string {
  const ellipsis = style.mode.unicode ? '…' : '...';
  const plain = fit(parts.map(([text]) => text).join(''), columns, ellipsis);
  let rest = plain;
  let drawn = '';
  for (const [text, ...tones] of parts) {
    const shown = rest.slice(0, text.length);
    rest = rest.slice(shown.length);
    drawn += tones.reduce((t, tone) => style.tone(tone, t), shown);
  }
  // an ellipsis longer than the last part's cut-off text is what is left over
  drawn += rest;
  return `${drawn}${' '.repeat(Math.max(0, columns - visibleWidth(plain)))}`;
}

/** `open <path>`: the path cut to the line, drawn as a link whose target is the whole path. */
function linkParts(label: string, path: string, columns: number, style: Style): string {
  const room = columns - label.length;
  const ellipsis = style.mode.unicode ? '…' : '...';
  const shown = fit(plainLine(path), room, ellipsis);
  const drawn = `${label}${style.link(shown, path)}`;
  return `${drawn}${' '.repeat(Math.max(0, columns - label.length - visibleWidth(shown)))}`;
}

const HINT_INDENT = '  ';

/**
 * The lines one hint takes in the box: `reason: command` on one line when it fits, else the reason (cut to the box if need be) and
 * the command below it, indented. A command is never cut: a cut command is worse than none, so a hint whose command does not fit
 * even alone (a narrow window) is left out of the box.
 */
export function hintRows(hint: Hint, inner: number): string[] {
  const one = `${HINT_INDENT}${plainLine(hintText(hint))}`;
  if (hint.command === null || visibleWidth(one) <= inner) return [one];
  const command = `${HINT_INDENT}${HINT_INDENT}${plainLine(hint.command)}`;
  return visibleWidth(command) > inner ? [] : [`${HINT_INDENT}${plainLine(hint.reason)}`, command];
}

/** The `Next` section: its header and as many hints as fit in `room` rows, in order; nothing when not even the header and one hint fit. */
function nextSection(hints: readonly Hint[], inner: number, room: number): string[] {
  const taken: string[] = [];
  for (const hint of hints) {
    const rows = hintRows(hint, inner);
    if (rows.length === 0) continue;
    if (taken.length + rows.length + 1 > room) break;
    taken.push(...rows);
  }
  return taken.length === 0 ? [] : ['Next', ...taken];
}

type Add = (...parts: Part[]) => void;
type SummaryReport = SummaryInput['report'];

/** The count phrase, its user journeys on a row of their own when the box is too narrow for one: how they ended must not be cut off. */
function countRows(report: SummaryReport, inner: number): string[] {
  const phrase = countPhrase(countRun(report));
  const at = phrase.indexOf(', plus ');
  if (at === -1 || visibleWidth(phrase) <= inner) return [phrase];
  return [phrase.slice(0, at), `${HINT_INDENT}${phrase.slice(at + 2)}`];
}

/** How strong the gate was (D563), in as many rows as it needs, broken after its commas: no part of it may be cut off. */
function gateRows(report: SummaryReport, inner: number): string[] {
  const rows: string[] = [];
  for (const part of `Gate: ${gatePhrase(gateCounts(report))}`.split(/(?<=,) /)) {
    const joined = rows.length === 0 ? part : `${rows[rows.length - 1]} ${part}`;
    if (rows.length > 0 && visibleWidth(joined) > inner) rows.push(`${HINT_INDENT}${part}`);
    else rows[Math.max(0, rows.length - 1)] = joined;
  }
  return rows;
}

/** The verdict, the counts and what the run did not finish. */
function addHead(report: SummaryReport, add: Add, inner: number): void {
  const { word, tone } = verdictOf(report.summary.exitCode);
  add([word, tone, 'bold'], [`  exit ${report.summary.exitCode}`]);
  const only = reportOnlyNote(report);
  if (only !== null) for (const row of wordRows(only, inner)) add([row, 'warn']);
  for (const row of [...gateRows(report, inner), ...countRows(report, inner)]) add([row]);
  // cards, as the header of the report page and `history` count them: one word, one number
  const { must, should } = cardCounts(report);
  add(
    ['Must fix '], count(must, 'fail'),
    ['   Should fix '], count(should, 'warn'),
    [`   ${report.summary.suppressed} suppressed, ${report.summary.baseline} baseline`, 'dim'],
  );
  for (const line of incompleteLines(report)) add([plainLine(line), 'warn']);
  const ci = ciNote(report);
  if (ci !== null) for (const row of wordRows(plainLine(ci), inner)) add([row, 'warn']);
}

/** A sentence in as many rows as it needs, broken between words: no part of what CI left out may be cut off. */
function wordRows(text: string, inner: number): string[] {
  const rows: string[] = [];
  for (const word of text.split(' ')) {
    const joined = rows.length === 0 ? word : `${rows[rows.length - 1]} ${word}`;
    if (rows.length > 0 && visibleWidth(joined) > inner) rows.push(`${HINT_INDENT}${word}`);
    else rows[Math.max(0, rows.length - 1)] = joined;
  }
  return rows;
}

/** The fixes that must be made first, in the order of the report page, as many as the box shows. */
function addFixes(report: SummaryReport, add: Add, style: Style): void {
  const fixes = mustFixOrder(report);
  if (fixes.length > 0) {
    add(['Fix first', 'bold']);
    fixes.slice(0, SUMMARY_FIXES).forEach(({ first: f, findings }, i) => {
      const others = findings > 1 ? ` and ${findings - 1} more` : '';
      add([`  ${i + 1}. [${f.severity}] ${f.source} ${plainLine(f.route)}@${f.viewports.join(',')}${darkWords(f)}${others}: ${plainLine(f.message)}`]);
    });
    // a row is one fix and may mend several findings; the rest are counted as findings, and say so
    const rest = fixes.slice(SUMMARY_FIXES).reduce((sum, fix) => sum + fix.findings, 0);
    if (rest > 0) add([`  ${style.mode.unicode ? '…' : '...'} and ${plural(rest, 'more finding', 'more findings')}`]);
  }
}

/** The slowest pages. */
function addSlowest(report: SummaryReport, add: Add): void {
  const slowest = report.pages.filter(pageRan).sort((a, b) => b.durationMs - a.durationMs).slice(0, SUMMARY_SLOWEST);
  if (slowest.length > 0) {
    add(['Slowest pages', 'bold']);
    for (const p of slowest) add([`  ${plainLine(p.route)}@${p.viewport}${p.colorScheme === undefined ? '' : ' dark'}  ${(p.durationMs / 1000).toFixed(1)}s`]);
  }
}

/** `compare: <text>` in as many rows as it needs, broken at its `; `: what was checked less stands at its end and must not be cut off. */
function compareRows(text: string, inner: number): string[] {
  const rows: string[] = [];
  for (const clause of `compare: ${plainLine(text)}`.split(/(?<=;) /)) {
    const joined = rows.length === 0 ? clause : `${rows[rows.length - 1]} ${clause}`;
    if (rows.length > 0 && visibleWidth(joined) > inner) rows.push(`${HINT_INDENT}${clause}`);
    else rows[Math.max(0, rows.length - 1)] = joined;
  }
  return rows;
}

/** The commit and app, the warnings line and the run compared with. */
function addNotes(input: SummaryInput, add: Add, inner: number): void {
  const { report } = input;
  for (const parts of provenanceParts(report)) add(...parts);
  for (const line of skippedStepLines(report)) add([line]);
  for (const line of redirectLines(report)) add([line]);

  const warnings = report.warnings.length;
  if (warnings > 0) {
    add([`${plural(warnings, 'warning', 'warnings')} ${input.verbose === true ? '(listed below)' : '(see the report, or use --verbose)'}`]);
  }
  if (input.compare !== undefined) for (const row of compareRows(input.compare, inner)) add([row]);
  const anomalies = anomalyLine(report);
  if (anomalies !== undefined) add([anomalies]);
}

/**
 * The box that closes a run on a terminal (D340, design 8.8): the verdict, what was counted, how many fixes are due and the first
 * ones, the slowest pages, the commit and app, the next steps, and where the report is. Every value from the report is one line of
 * plain text and every line is cut to the box. The next steps come last in the body and only while the whole output fits in the
 * terminal's rows, so they never push the verdict or the report path off the screen. After the box, outside it and with no escape,
 * come the note on what the copy shows, `shareable copy:` and `report:`, the lines a person reads and copies; `report:` is last and is
 * the line the plain layout prints.
 */
export function renderSummaryBox(input: SummaryInput, style: Style): string[] {
  const { report, reportPath, shareablePath } = input;
  const width = Math.min(style.width(), MAX_BOX_COLUMNS);
  const inner = width - 4;
  const { box } = style.glyph;
  const body: string[] = [];
  const add = (...parts: Part[]): void => void body.push(boxLine(parts, inner, style));

  addHead(report, add, inner);
  addFixes(report, add, style);
  addSlowest(report, add);
  addNotes(input, add, inner);

  // what the copy shows, said once after the box and before the path, with the words the plain layout uses; it may wrap, so its rows are counted
  const screens = screensLine('copy', wasSignedIn(report));
  // the rows the box takes without its next steps: both borders, the body, the open line, the copy line, the warnings of --verbose, the note on the screens, `shareable copy:`, `report:`
  const copies = shareablePath === undefined ? 0 : 2 + Math.ceil(screens.length / Math.max(1, style.width()));
  const fixed = body.length + 2 + 1 + copies + (input.verbose === true ? report.warnings.length : 0) + 1;
  // one row stays free for the prompt; unknown rows (a terminal that does not say) put no limit on it
  const room = input.rows === undefined ? Number.POSITIVE_INFINITY : input.rows - 1 - fixed;
  const next = nextSection(input.next ?? [], inner, room);
  next.forEach((text, i) => add(i === 0 ? [text, 'bold'] : [text]));

  const edge = (text: string): string => `${box.v} ${text} ${box.v}`;
  const lines = [
    `${box.tl}${box.h.repeat(width - 2)}${box.tr}`,
    ...body.map(edge),
    edge(linkParts('open ', reportPath, inner, style)),
    ...(shareablePath === undefined ? [] : [edge(linkParts('copy ', shareablePath, inner, style))]),
    `${box.bl}${box.h.repeat(width - 2)}${box.br}`,
  ];
  if (input.verbose === true) for (const w of report.warnings) lines.push(style.tone('dim', `  ${plainLine(w)}`));
  if (shareablePath !== undefined) lines.push(screens, `shareable copy: ${plainLine(shareablePath)}`);
  lines.push(`report: ${reportPath}`);
  return lines;
}
