import { appSourceLabel, countPhrase, countRun, gateCounts, isCheckId, pagesPhrase, strengthPhrase, redactText, darkWords, ciNote, reportOnlyNote, shownStatus, type Finding, type FlowResult, type Judgment, type Report } from '@smokejumper/core';
import { GUIDE_URL, SOURCE_URL } from './home';
import { ANOMALIES_END, ANOMALIES_START } from './anomalies';
import { cardCounts } from './card-counts';
import { levelOf } from './classify';
import { lostNote } from './coverage-lost';
import { changeGroups, coverageHeadline, softenedWords } from './coverage-words';
import { crashMessage } from './crash';
import { COMMENT_MARKER } from './github';
import { groupFindings, moreAlike, seenOn, type FindingGroup } from './groups';
import { redirectsOf, redirectWords } from './redirects';
import { COPY } from './html/copy';
import type { ComparedRun, CoverageDiff } from './html/extras';
import { draftJourneys } from './html/overview-explain';
import { failSentence } from './html/overview-health';
import { shownReport } from './html/shown';
import { thingOf } from './html/thing';
import { firstFixes } from './first-fixes';
import { groupedWarnings } from './warnings';
import { siteRows, type SiteProblem } from './site-wide';
import { incompleteCauses, joinCauses } from './incomplete';
import { renderFixBlock } from './markdown-fixes';
import { codeSpan, escapeMarkdown, LONE_SURROGATE, oneLine } from './markdown-text';
import { renderReviewBlock, REVIEW_END, REVIEW_START } from './review-line';

export interface MarkdownOptions {
  /** the text of each draft spec by its `drafts[].file`; page-controlled, so escaped */
  draftTexts?: Record<string, string>;
  /** The CI run that holds the full report (http or https). Linked near the top, so a cut never drops it. */
  runUrl?: string;
  /**
   * The specs folder the adopt line names, already redacted. Default `smokejumper/specs`; null when it must not be named (it came
   * from the environment), and the line says "your specs folder".
   */
  specsDir?: string | null;
  /** The last commit of the pull request, when the run was made on the merge of it that GitHub checks out. Named in place of that merge. */
  pullCommit?: string;
  /** Rows per table (findings, flows, judgments, impact, new routes, warnings). Default 20. */
  maxRows?: number;
  /** The most characters of the body. Default 60,000; half of it for each part of a comment on two runs. */
  maxChars?: number;
  /** The comparison the page opens on. What it checked less or judged more softly is written under the verdict (D419). */
  comparison?: Pick<ComparedRun, 'verdict' | 'coverage' | 'failedBefore'>;
}

const DEFAULT_MAX_ROWS = 20;
/** The most changes of the comparison that are listed under the headline. */
const COVERAGE_ROWS = 5;
const CELL_CHARS = 140;
const MAX_BODY_CHARS = 60_000;
/** Characters of one draft shown in the comment (escaped, so as written in the <pre> block). */
const MAX_DRAFT_CHARS = 8000;
const TRUNCATED_NOTE = '\n\n_(truncated: the full report lists everything)_\n';
const FILES_PER_SPEC = 5;
const DEFAULT_SPECS_DIR = 'smokejumper/specs';

const FLOW_RANK: Record<FlowResult['status'], number> = {
  failed: 0,
  error: 0,
  'skipped-budget': 1,
  'skipped-no-model': 1,
  healed: 2,
  passed: 3,
};
const VERDICT_RANK: Record<Judgment['verdict'], number> = { fail: 0, unsure: 1, 'skipped-budget': 2, pass: 3 };

/** One line of text, cut at 140 characters (code points). */
function clip(value: unknown): string {
  const text = oneLine(value);
  const chars = Array.from(text);
  return chars.length > CELL_CHARS ? `${chars.slice(0, CELL_CHARS - 1).join('')}…` : text;
}

/**
 * One table cell or inline value: clipped before escaping, so no escape is ever split, then
 * escaped so it renders as the literal text and never as markup.
 */
function cell(value: unknown): string {
  return escapeMarkdown(clip(value));
}

/**
 * Page-controlled multi-line text for a <pre> block: control characters go and `&`, `<` and `>` are
 * HTML-escaped, so the text cannot close the block or open a tag. Nothing else is changed: GitHub
 * links no mention, URL or issue reference inside <pre>, and a zero-width space there would travel
 * with a copy and break the spec pasted from it.
 */
function preText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(LONE_SURROGATE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * The draft as the text of a <pre> block: redacted, escaped, and at most MAX_DRAFT_CHARS characters,
 * cut at a line end (at a character only when the first line alone is longer, and then never
 * inside an entity). `cut` says whether anything was left out.
 */
function draftPre(text: string): { pre: string; cut: boolean } {
  const lines = redactText(text.trimEnd()).split('\n').map(preText);
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    const next = size + line.length + (kept.length > 0 ? 1 : 0);
    if (next > MAX_DRAFT_CHARS) break;
    kept.push(line);
    size = next;
  }
  if (kept.length === lines.length) return { pre: kept.join('\n'), cut: false };
  if (kept.length > 0) return { pre: kept.join('\n'), cut: true };
  // one first line longer than the limit: cut it by code points, then drop a half entity (`&`, `&am`, `&amp`)
  const head = Array.from(lines[0] as string).slice(0, MAX_DRAFT_CHARS).join('');
  return { pre: head.replace(/&[a-z]{0,3}$/, ''), cut: true };
}

const SHORT_COMMIT_CHARS = 7;

/**
 * The line about the commit, the dirty tree and the app version (D346, D347), or null when the run has neither `git` as an
 * object nor `app`. Every value from the report is a code span of a one-line text, so none can end the span, make a link, an
 * image or a mention, or start a new line (the schema holds the commit and the version to their patterns when a report is
 * read; the span is the second defence for a report object that did not come through it).
 */
function provenanceLine(run: Report['run'], pullCommit?: string): string | null {
  const sentences: string[] = [];
  const git = run.git;
  if (git !== undefined && git !== null) {
    const commit = codeSpan(oneLine(String(pullCommit ?? git.commit).slice(0, SHORT_COMMIT_CHARS)));
    const place = pullCommit !== undefined ? 'merged with the base branch' : git.branch === null ? '(detached)' : `on ${codeSpan(oneLine(git.branch))}`;
    // git-lfs files that read modified and were left out of the count (D346 (6)): a count only, read as a positive whole number
    const left = Number.isInteger(git.notCompared) && (git.notCompared as number) >= 1 ? (git.notCompared as number) : 0;
    const notCompared = left === 0 ? '' : `${left} git-lfs ${left === 1 ? 'file was' : 'files were'} not compared`;
    if (git.dirty === true) {
      const count = git.changedFiles === null ? 'some files were' : `${git.changedFiles} ${git.changedFiles === 1 ? 'file was' : 'files were'}`;
      sentences.push(`Commit ${commit} ${place}, **dirty: ${count} not committed**${notCompared === '' ? '' : `, and ${notCompared}`}.`);
    } else if (git.dirty === null) {
      sentences.push(`Commit ${commit} ${place} (uncommitted changes were not checked${notCompared === '' ? '' : `: ${notCompared}`}).`);
    } else {
      sentences.push(`Commit ${commit}${pullCommit === undefined ? '' : ','} ${place}.`);
    }
  }
  if (run.app !== undefined) {
    const label = appSourceLabel(run.app.source);
    // `ai` reads "read from the page ..." on its own; the code sources read "from <where>"
    const where = run.app.source === 'ai' ? label : `from ${label}`;
    sentences.push(`App version ${codeSpan(oneLine(run.app.version))} (${where}).`);
  }
  return sentences.length === 0 ? null : sentences.join(' ');
}

/** The specs folder as the adopt line names it: no trailing slash, then one. */
function folderLabel(specsDir: string | null): string {
  if (specsDir === null) return 'your specs folder';
  return `${cell(specsDir.replace(/[\\/]+$/, ''))}/`;
}

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

/** A table cell that is already safe markup, built from `cell()` parts, so `table` writes it as it is. */
interface RawCell {
  raw: string;
}
const isRawCell = (value: unknown): value is RawCell => typeof value === 'object' && value !== null && 'raw' in value;

/** How a check starts the reason why a finding does not gate, at the end of its message. */
const NOT_GATING = ' (not gating: ';
/** The most characters of such a reason; a longer tail is the page's own text, and is cut as any other. */
const MAX_REASON_CHARS = 250;

/** A finding's message in its cell: the reason that ends it is kept whole when the text before it is cut (D454). */
function messageCell(message: string): RawCell {
  const at = message.lastIndexOf(NOT_GATING);
  if (at < 0 || !message.endsWith(')') || message.length - at > MAX_REASON_CHARS) return { raw: cell(message) };
  return { raw: `${cell(message.slice(0, at))}${escapeMarkdown(message.slice(at))}` };
}

function table(header: readonly string[], rows: ReadonlyArray<readonly unknown[]>, maxRows: number): string[] {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.slice(0, maxRows).map((row) => `| ${row.map((value) => (isRawCell(value) ? value.raw : cell(value))).join(' | ')} |`),
  ];
}

/**
 * The block of an agent's analysis (D269), from `ANOMALIES_START` to `ANOMALIES_END`, lines joined with a newline and no
 * final one. Every text of the model goes through `cell()`, so none can hold a marker; at most `maxRows` rows, then a
 * line that says how many more `report.json` holds.
 */
export function renderAnomaliesMarkdown(analysis: NonNullable<Report['analysis']>, maxRows: number = DEFAULT_MAX_ROWS): string {
  if (!Number.isSafeInteger(maxRows) || maxRows < 1) {
    throw new RangeError(`renderAnomaliesMarkdown: maxRows must be a positive integer, got ${maxRows}`);
  }
  const by = [analysis.reviewer.model, analysis.reviewer.harness].filter((x): x is string => x !== undefined).map(cell);
  const who = by.length === 0 ? '' : ` (${by.join(', ')})`;
  const lines = [ANOMALIES_START, '### Anomalies (advisory)', '', `An agent analysed the network and performance statistics of this run${who}. Advisory: never gating.`, ''];
  const found = analysis.anomalies;
  if (found.length === 0) {
    lines.push('The analysis found no anomalies.');
  } else {
    lines.push(
      ...table(['Severity', 'Kind', 'Route', 'Anomaly', 'Evidence', 'Suggestion'], found.map((a) => [a.severity, a.kind, a.route, a.title, a.evidence, a.suggestion]), maxRows),
    );
    if (found.length > maxRows) lines.push(`…and ${found.length - maxRows} more in report.json.`);
  }
  lines.push(ANOMALIES_END);
  return lines.join('\n');
}

/** The route of a finding row; a defect on several routes says so and folds the route list away. */
function routeCell(group: FindingGroup, maxRows: number): string | RawCell {
  const seen = seenOn(group);
  if (seen === null) return group.first.route;
  const shown = group.routes.slice(0, maxRows).map(cell);
  const hidden = group.routes.length - shown.length;
  if (hidden > 0) shown.push(`…and ${plural(hidden, 'more route')}`);
  return { raw: `<details><summary>${seen}</summary>${shown.join('<br>')}</details>` };
}

function httpHref(runUrl: string): string {
  let url: URL | null = null;
  try {
    url = new URL(runUrl);
  } catch {
    url = null;
  }
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new RangeError(`renderMarkdown: runUrl must be an http(s) URL, got ${JSON.stringify(runUrl)}`);
  }
  // A serialised URL never holds <, > or whitespace, so it is safe inside <...>.
  return url.href;
}

/** The element or request of a row; a row that joins several elements says how many more beside the first (D457). */
function rowTarget(group: FindingGroup): string | RawCell {
  // a row that joins several problems of one card names each place of them (D472)
  if (new Set(group.members.map((m) => m.groupKey)).size > 1) return placesCell(group);
  const more = moreAlike(group.members);
  return more === 0 ? target(group.first) : `${target(group.first)} ${COPY.findings.moreAlike(more)}`;
}

/** The most elements one row of the comment lists, so that long rows do not push later ones out of it; the full report lists all. */
const PLACES_PER_ROW = 10;

/** A finding that names no element and no request, as a speed tip may, is named by what it says. */
function placesCell(group: FindingGroup): RawCell {
  // a dead link is known by its address, which its message says, and not by where it stands
  const isLinks = group.first.source === 'broken-links';
  const places = [...new Set(group.members.map((m) => (isLinks ? '' : target(m)) || m.message))];
  const word = isLinks ? 'dead link' : group.members.every((m) => m.selector !== undefined) ? 'element' : 'place';
  const shown = places.slice(0, PLACES_PER_ROW).map(cell);
  const hidden = places.length - shown.length;
  if (hidden > 0) shown.push(`…and ${plural(hidden, `more ${word}`)} in the full report`);
  return { raw: `<details><summary>${plural(places.length, word)}</summary>${shown.join('<br>')}</details>` };
}

function target(f: Finding): string {
  if (f.selector !== undefined) return f.selector;
  if (f.request === undefined) return '';
  const r = f.request;
  return `${r.method} ${r.url}${r.status === undefined ? '' : ` ${r.status}`}${r.failure === undefined ? '' : ` (${r.failure})`}`;
}

function flowDetail(f: FlowResult): string {
  switch (f.status) {
    case 'failed':
    case 'error': {
      const step = f.steps.find((s) => s.status === 'failed');
      if (step) return `step ${step.index + 1} "${step.text}": ${step.error ?? 'failed'}`;
      if (f.expect?.status === 'failed') return `expect "${f.expect.text}": ${f.expect.error ?? 'failed'}`;
      return f.error ?? f.status;
    }
    case 'skipped-budget':
      return 'the model or time budget ran out';
    case 'skipped-no-model': {
      const step = f.steps.find((s) => s.reason !== undefined);
      if (step === undefined) return 'a step needs a model and none is configured';
      return `step ${step.index + 1} "${step.text}" ${step.cause === 'ambiguous' ? 'names more than one element' : 'needs a model'}: ${step.reason}`;
    }
    case 'healed': {
      const healed = f.steps.filter((s) => s.status === 'healed').map((s) => s.index + 1);
      if (healed.length === 0) return 'healed; commit the updated cache';
      return `healed ${healed.length === 1 ? 'step' : 'steps'} ${healed.join(', ')}; commit the updated cache`;
    }
    default:
      return '';
  }
}

function changedFiles(files: readonly string[]): string {
  if (files.length <= FILES_PER_SPEC) return files.join(', ');
  return `${files.slice(0, FILES_PER_SPEC).join(', ')} and ${files.length - FILES_PER_SPEC} more`;
}

/**
 * The blocks as the comment body, under `maxChars`. Blocks are kept whole, in order, while they
 * fit with the truncation note; the first block that does not fit ends the comment. A block that
 * is not `whole` (a table) may keep its leading lines when that makes it fit, so a long table
 * still shows its first rows; a `whole` block (a draft's open <details> and <pre>) is dropped
 * instead of cut, because a cut inside it would leave the tags open.
 */
function cap(blocks: readonly string[][], whole: ReadonlySet<string[]>, maxChars: number): string {
  const text = (list: readonly string[][]): string => list.map((b) => b.join('\n')).join('\n\n');
  const all = `${text(blocks)}\n`;
  if (all.length <= maxChars) return all;
  const room = maxChars - TRUNCATED_NOTE.length;
  const kept: string[][] = [];
  let used = 0; // length of text(kept)
  for (const block of blocks) {
    const gap = kept.length > 0 ? 2 : 0; // the blank line between two blocks
    const size = block.reduce((sum, line) => sum + line.length, 0) + block.length - 1;
    if (used + gap + size <= room) {
      kept.push(block);
      used += gap + size;
      continue;
    }
    if (whole.has(block)) break;
    const lines: string[] = [];
    let linesUsed = used + gap;
    for (const line of block) {
      const next = linesUsed + (lines.length > 0 ? 1 : 0) + line.length;
      if (next > room) break;
      lines.push(line);
      linesUsed = next;
    }
    if (lines.length > 0) kept.push(lines);
    break;
  }
  return `${text(kept)}${TRUNCATED_NOTE}`;
}

/** The blocks of the comment so far, the ones a size cut must drop whole, and the row limit every table holds to. */
interface Sections {
  blocks: string[][];
  /** blocks a size cut must drop whole: a draft's <details> and <pre> stay open if they are cut in the middle */
  whole: Set<string[]>;
  maxRows: number;
}

/** The line that says how many rows a table left out, when it did. */
function addMore(sections: Sections, total: number, noun: string, tail = '', pluralForm?: string): void {
  if (total > sections.maxRows) sections.blocks.push([`…and ${plural(total - sections.maxRows, noun, pluralForm)}${tail}.`]);
}

type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

function verdictOf(s: Report['summary']): Verdict {
  if (s.exitCode === 2) return 'INCOMPLETE'; // the run stopped early: no complete verdict, whatever gated before it
  if (s.gating > 0 || s.exitCode === 1) return 'FAIL';
  return s.exitCode === 3 ? 'INCOMPLETE' : 'PASS';
}

/**
 * What fails the run, in the sentence of the page (`failSentence`), with the findings behind the problems in brackets. A
 * report whose gating findings are in no Must fix card (a hand-edited one) says the findings only.
 */
function failing(report: Report): string {
  const { gating } = report.summary;
  if (cardCounts(report).must === 0) return plural(gating, 'gating finding');
  const shown = shownReport(report);
  const unchecked = shown.findings.filter((f) => f.source === 'page' && f.gating && f.status !== 'suppressed').length;
  const behind = gating > unchecked ? ` (${plural(gating - unchecked, 'finding')})` : '';
  return failSentence(shown, groupFindings(shown.findings), behind);
}

/**
 * The bold sentence that opens the summary, by the verdict and the cause. An incomplete run says after it that journeys of
 * draft specs failed: its sentence is about why it is incomplete.
 */
function leadSentence(report: Report, verdict: Verdict): string {
  const journeys = verdict === 'INCOMPLETE' ? draftJourneys(report) : null;
  return journeys === null ? verdictSentence(report, verdict) : `${verdictSentence(report, verdict)} ${journeys}`;
}

function verdictSentence(report: Report, verdict: Verdict): string {
  const s = report.summary;
  if (s.exitCode === 2) {
    const found = s.gating > 0 ? failing(report) : 'No gating findings';
    // The message goes in the lead: the warnings table is cut at maxRows and the crash warning is last.
    const why = crashMessage(report);
    return `**${found}, but the run stopped early after an error${why === null ? ' (see the warnings)' : `: ${cell(why)}`}.**`;
  }
  if (verdict === 'FAIL') return `**${failing(report)}.**`;
  if (verdict === 'INCOMPLETE') return `**No gating findings, but ${joinCauses(incompleteCauses(report))}.**`;
  const failed = draftJourneys(report);
  return failed === null ? '**No gating findings.**' : `**${failed}**`;
}

/** Every failing problem the data names that is not fixed and does not fail now, with its id and why (D423). */
function addLostBlocks({ blocks }: Sections, coverage: CoverageDiff): void {
  const { rows, total } = coverage.softened;
  if (total === 0) return;
  const note = lostNote(coverage);
  if (note !== null) blocks.push([escapeMarkdown(note)]);
  const listed = rows.map((p) => `- ${[p.level, p.source, p.route, p.message, p.id ?? '-', softenedWords(p.because)].map(cell).join(' · ')}`);
  if (total > rows.length) listed.push(`- …and ${total - rows.length} more.`);
  blocks.push([`Not fixed, and not failing now: ${plural(total, 'finding')} that failed the earlier run.`], listed);
}

/** The headline of the comparison and up to 5 of its changes, then the failing problems that went; no headline when nothing is less, softer or gone. */
function addCoverageBlocks(sections: Sections, comparison: MarkdownOptions['comparison'], verdict: Verdict): void {
  const coverage = comparison?.coverage;
  if (comparison === undefined || coverage === undefined) return;
  const headline = coverageHeadline(coverage, comparison.verdict, verdict);
  if (headline !== null) {
    sections.blocks.push([`**${headline.lead}**${headline.detail === '' ? '' : ` ${escapeMarkdown(headline.detail)}`}`]);
    const warned = changeGroups(coverage).filter((g) => g.effect === 'less' || g.effect === 'softer');
    const rows = warned.flatMap((g) => g.lines.map((line) => `- ${g.title.toLowerCase()}: ${cell(line)}`)).slice(0, COVERAGE_ROWS);
    const more = coverage.totals.less + coverage.totals.softer - rows.length;
    if (more > 0) rows.push(`- …and ${more} more.`);
    if (rows.length > 0) sections.blocks.push(rows);
  }
  const { failedBefore } = comparison;
  if (failedBefore !== undefined) sections.blocks.push([escapeMarkdown(`Run ${failedBefore.ref} ${failedBefore.what}.`)]);
  addLostBlocks(sections, coverage);
}

/** The marker, the headline, the summary sentence, then the review line, what was checked less, the provenance line and the run link. */
function addHeadBlocks(sections: Sections, report: Report, runHref: string | null, { comparison, pullCommit }: MarkdownOptions): void {
  const { blocks, whole } = sections;
  const s = report.summary;
  const verdict = verdictOf(s);
  blocks.push([COMMENT_MARKER, `## smokejumper: ${verdict}`]);
  const mode = report.run.mode === 'crawl' ? 'Crawl of' : 'Run against';
  const gate = gateCounts(report);
  const only = reportOnlyNote(report);
  // in the paragraph of the summary, never one of its own: `spliceReview` puts the review after the first paragraph
  let summary = `${only === null ? '' : `**${only}** `}${leadSentence(report, verdict)} ${mode} ${cell(report.run.baseURL)}: ${pagesPhrase(gate)}; ${countPhrase(countRun(report))}, ${plural(s.findings, 'finding')} (${s.new} new, ${s.baseline} baseline, ${s.suppressed} suppressed).`;
  if (s.modelCalls > 0) summary += ` Model: ${plural(s.modelCalls, 'call')}, ${s.costUsd.toFixed(4)} USD.`;
  blocks.push([summary]);
  const review = renderReviewBlock(report);
  if (review !== null) {
    // one block, dropped whole by a size cut: one marker without the other would break `spliceReview`
    const block = [REVIEW_START, review, REVIEW_END];
    blocks.push(block);
    whole.add(block);
  }
  // after the review block: `spliceReview` puts that block right after the summary sentence, and a render must agree with it
  addCoverageBlocks(sections, comparison, verdict);
  const provenance = provenanceLine(report.run, pullCommit);
  if (provenance !== null) blocks.push([provenance]);
  // how strong the gate was (D563); the pages are in the sentence, ahead of the screen-size visits
  blocks.push([COPY.overview.gate(strengthPhrase(gate))]);
  // the check ids of the note come from the report, a file anybody can edit
  const ci = ciNote(report);
  if (ci !== null) blocks.push([escapeMarkdown(oneLine(ci))]);
  // the Action holds the run of a sign-in back, and this package cannot know whether it did
  if (runHref !== null) blocks.push([`Full report and screenshots, when the run was uploaded: [workflow run](<${runHref}>)`]);
}

/** The routes a line of the Site-wide section names; `report.json` and the page name more. */
const SITE_ROUTES_NAMED = 5;

/** One line for each row of the page's Site-wide group (D562), which holds what the list of fixes leaves out; the table of findings below still lists every one. */
function addSiteBlocks({ blocks, maxRows }: Sections, report: Report): void {
  const shown = shownReport(report);
  const rows = siteRows(firstFixes({ report: shown, groups: groupFindings(shown.findings), extras: {} }).siteRest);
  if (rows.length === 0) return;
  const lines = rows.slice(0, maxRows).map(({ problems, routes }) => {
    const { entry } = problems[0] as SiteProblem;
    const things = problems.map((problem) => thingOf(problem.led.first)?.shown).filter((thing) => thing !== undefined);
    const named = things.length === 0 ? '' : ` (${things.map(cell).join(', ')})`;
    const more = routes.length > SITE_ROUTES_NAMED ? ` ${COPY.site.morePages(routes.length - SITE_ROUTES_NAMED)}` : '';
    const pages = routes.slice(0, SITE_ROUTES_NAMED).map((route) => codeSpan(clip(route))).join(', ');
    return `- **${cell(entry.title)}**${darkWords((problems[0] as SiteProblem).led.first)}: ${COPY.site.reach(problems.length, routes.length)}${named}.${entry.owner === 'unknown' ? '' : ` ${COPY.site.owner(COPY.site.owners[entry.owner])}.`} ${COPY.site.pages}: ${pages}${more}`;
  });
  if (rows.length > maxRows) lines.push(`- …and ${rows.length - maxRows} more in report.json.`);
  blocks.push([`### ${COPY.site.title}`], lines);
}

/** The new findings, one row per defect, then how many baseline and suppressed ones are not listed. */
function addFindingBlocks(sections: Sections, report: Report): void {
  const { blocks, maxRows } = sections;
  const widths = [...new Set(report.pages.filter((p) => p.kind === 'page').map((p) => p.viewport))];
  const sizes = (viewports: readonly number[]): string => COPY.sizes.cell(viewports, widths, report.run.screens);
  const fresh = report.findings.filter((f) => f.status === 'new');
  // one row per defect: the same finding on several routes is one row, in the order gating first
  const listed = groupFindings([...fresh.filter((f) => f.gating), ...fresh.filter((f) => !f.gating)]);
  if (listed.length === 0) {
    blocks.push(['No new findings.']);
  } else {
    blocks.push(
      table(
        ['Level', 'Severity', 'Check', 'Route', 'Screen sizes', 'Finding', 'Element or request'],
        listed.map((g) => [COPY.level[levelOf({ gating: g.gating, severity: g.severity, status: g.status })], g.severity, g.first.source, routeCell(g, maxRows), `${sizes(g.viewports)}${darkWords(g.first)}`, messageCell(g.first.message), rowTarget(g)]),
        maxRows,
      ),
    );
    // rows are capped, findings are what the reader counts: a hidden row may hold the same defect on several routes
    const hidden = listed.slice(maxRows).reduce((sum, g) => sum + g.members.length, 0);
    if (hidden > 0) blocks.push([`…and ${plural(hidden, 'more new finding')} in the full report.`]);
  }
  const baseline = report.findings.filter((f) => f.status === 'baseline').length;
  const suppressed = report.findings.filter((f) => f.status === 'suppressed').length;
  const unlisted = [baseline > 0 ? plural(baseline, 'baseline finding') : null, suppressed > 0 ? plural(suppressed, 'suppressed finding') : null];
  if (baseline + suppressed > 0) blocks.push([`Not listed: ${unlisted.filter((p) => p !== null).join(', ')}.`]);
}

function addIncompleteBlocks(sections: Sections, report: Report): void {
  // a mark of a crawl is no check: the verdict line names it
  const checks = report.pages.map((p) => ({ ...p, incomplete: (p.incomplete ?? []).filter(isCheckId) }));
  const incompletePages = checks.filter((p) => p.incomplete.length > 0);
  if (incompletePages.length === 0) return;
  const { blocks, maxRows } = sections;
  blocks.push(['### Checks that did not complete'], ['A check that threw, or whose page stopped answering, never counts as passed. The warnings below say why.']);
  blocks.push(table(['Route', 'Screen size', 'Checks'], incompletePages.map((p) => [p.route, p.colorScheme === undefined ? p.viewport : `${p.viewport} dark`, p.incomplete.join(', ')]), maxRows));
  addMore(sections, incompletePages.length, 'more page pass', ' in the full report', 'more page passes');
}

/** Every redirect of the run with its destination (D571): none of them passes unsaid. */
function addRedirectBlocks(sections: Sections, report: Report): void {
  const found = redirectsOf(report);
  if (found.length === 0) return;
  const { blocks, maxRows } = sections;
  blocks.push(['### Redirects'], found.slice(0, maxRows).map((r) => `- ${cell(r.route)} ${redirectWords({ to: cell(r.to), expected: r.expected })}`));
  addMore(sections, found.length, 'more redirect');
}

function addFlowBlocks(sections: Sections, report: Report): void {
  if (report.flows.length === 0) return;
  const { blocks, maxRows } = sections;
  const f = report.summary.flows;
  // a healed flow passed, as the lead line says it; how many were healed is added to that word
  const passed = `${f.passed + f.healed} passed${f.healed > 0 ? ` (${f.healed} healed)` : ''}`;
  blocks.push(['### Flows'], [`${passed}, ${f.failed} failed, ${f.skipped} skipped${(f.flaky ?? 0) > 0 ? `, ${f.flaky} flaky (passed only on a retry)` : ''}.`]);
  const notPassed = report.flows.filter((x) => x.status !== 'passed').sort((a, b) => FLOW_RANK[a.status] - FLOW_RANK[b.status]);
  if (notPassed.length > 0) {
    blocks.push(table(['Route', 'Flow', 'Status', 'Detail'], notPassed.map((x) => [x.route, x.flowId, shownStatus(x), flowDetail(x)]), maxRows));
    addMore(sections, notPassed.length, 'more flow');
  }
}

function addJudgmentBlocks(sections: Sections, report: Report): void {
  if (report.judgments.length === 0) return;
  const { blocks, maxRows } = sections;
  const sorted = [...report.judgments].sort((a, b) => VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict]);
  blocks.push(['### Advisory judgments'], ["The model's verdicts on spec invariants are advisory and never gate."]);
  blocks.push(table(['Verdict', 'Route', 'Invariant', 'Reason'], sorted.map((j) => [j.verdict, j.route, j.instruction === undefined ? j.invariant : `Your instruction: ${j.invariant}`, j.reason]), maxRows));
  addMore(sections, sorted.length, 'more judgment');
}

function addImpactBlocks(sections: Sections, report: Report): void {
  const impact = report.impact;
  if (impact === undefined) return;
  const { blocks, maxRows } = sections;
  const counts = `${plural(impact.changedFiles.length, 'changed file')}, ${impact.ignoredFiles.length} ignored.`;
  const base = report.run.changed?.base;
  blocks.push(['### Impact'], [base === undefined ? counts : `Compared with ${cell(base)}: ${counts}`]);
  if (impact.escalated) {
    blocks.push([`Escalated: all ${plural(impact.affected.length, 'spec')} ran.`]);
    blocks.push(table(['Rule', 'File', 'Detail'], impact.escalations.map((e) => [e.rule, e.file === '' ? '(git)' : e.file, e.detail]), maxRows));
    addMore(sections, impact.escalations.length, 'more escalation');
  } else if (impact.affected.length === 0) {
    blocks.push(['No spec is affected.']);
  } else {
    blocks.push([`${plural(impact.affected.length, 'spec')} affected.`]);
    blocks.push(table(['Spec', 'Changed files'], impact.affected.map((id) => [id, changedFiles(impact.reason[id] ?? [])]), maxRows));
    addMore(sections, impact.affected.length, 'more spec');
  }
}

/** The draft of one new route: its text in a <pre> block, or the command that makes it again when the text is not given. */
function addDraftBlocks(sections: Sections, route: string, draft: NonNullable<Report['drafts']>[number], text: string | undefined, specsDir: string | null): void {
  const { blocks, whole } = sections;
  const folder = folderLabel(specsDir);
  // the whole route: a cut command would name a path that does not exist
  const plan = codeSpan(`smokejumper plan ${oneLine(route)}`);
  if (text === undefined) {
    blocks.push([`The draft text is not shown here. Draft it again with ${plan} (the spec goes in ${folder}).`]);
    return;
  }
  const { pre, cut } = draftPre(text);
  const note = cut ? [`The draft is cut here (the first ${MAX_DRAFT_CHARS} characters are shown); the full file is ${codeSpan(oneLine(draft.file))} in the run folder.`, ''] : [];
  const block = ['<details>', `<summary>${cell(route)}: draft spec (${draft.drafted})</summary>`, '', '<pre>', pre, '</pre>', '', ...note, '</details>'];
  blocks.push(block);
  whole.add(block);
  blocks.push([`Adopt it: copy it into ${folder} or run ${plan}.`]);
}

function addNewRouteBlocks(sections: Sections, report: Report, opts: MarkdownOptions): void {
  if (report.newRoutes.length === 0) return;
  const { blocks, maxRows } = sections;
  blocks.push(['### New routes without a spec'], table(['Route'], report.newRoutes.map((r) => [r]), maxRows));
  addMore(sections, report.newRoutes.length, 'more route');
  const drafts = new Map((report.drafts ?? []).map((d) => [d.route, d]));
  const dynamic = report.newRoutes.filter((r) => /\[.+\]/.test(r));
  if (dynamic.length > 0) {
    blocks.push(dynamic.map((r) => `- ${cell(r)}: needs a concrete url (a dynamic route cannot be visited), so it has no draft. Run \`smokejumper plan <url>\` with a real path.`));
  }
  const texts = opts.draftTexts ?? {};
  for (const route of report.newRoutes.slice(0, maxRows)) {
    const draft = drafts.get(route);
    if (!draft) continue;
    addDraftBlocks(sections, route, draft, texts[draft.file], opts.specsDir === undefined ? DEFAULT_SPECS_DIR : opts.specsDir);
  }
  if (drafts.size === 0 && dynamic.length < report.newRoutes.length) {
    blocks.push(['Draft a spec for each with `npx smokejumper plan <route>`.']);
  }
}

function addWarningBlocks(sections: Sections, report: Report): void {
  const warnings = groupedWarnings([...report.warnings, ...(report.impact?.warnings ?? [])]);
  if (warnings.length === 0) return;
  sections.blocks.push(['### Warnings'], table(['Warning'], warnings.map(({ first, others }) => [others.length === 0 ? first : { raw: `${cell(first)} (${COPY.overview.moreAlikeWarnings(others.length)})` }]), sections.maxRows));
  addMore(sections, warnings.length, 'more warning');
}

function addAnalysisBlock(sections: Sections, report: Report): void {
  if (report.analysis === undefined) return;
  // one block, dropped whole by a size cut: one marker without the other would break `spliceAnomalies`
  const block = renderAnomaliesMarkdown(report.analysis, sections.maxRows).split('\n');
  sections.blocks.push(block);
  sections.whole.add(block);
}

/**
 * The pull request comment: the marker `upsertPrComment` finds its comment by, a PASS, FAIL or
 * INCOMPLETE headline, the new findings (gating first; baseline and suppressed ones are only
 * counted), then flows, advisory judgments, impact, new routes and warnings when present.
 * Every table holds at most `maxRows` rows plus an "and N more" line, every dynamic value is
 * escaped and cut at 140 characters, each draft is cut at 8000 characters, and the body is capped
 * at 60,000 characters (whole blocks, so a cut never leaves a <details> or <pre> open).
 */
export function renderMarkdown(report: Report, opts: MarkdownOptions = {}): string {
  const maxRows = opts.maxRows ?? DEFAULT_MAX_ROWS;
  if (!Number.isSafeInteger(maxRows) || maxRows < 1) {
    throw new RangeError(`renderMarkdown: maxRows must be a positive integer, got ${maxRows}`);
  }
  const runHref = opts.runUrl === undefined ? null : httpHref(opts.runUrl);
  const sections: Sections = { blocks: [], whole: new Set<string[]>(), maxRows };

  addHeadBlocks(sections, report, runHref, opts);
  // one block, dropped whole by a size cut: one marker without the other would break `spliceFixes`
  const fixes = renderFixBlock(report).split('\n');
  sections.blocks.push(fixes);
  sections.whole.add(fixes);
  addSiteBlocks(sections, report);
  addFindingBlocks(sections, report);
  addIncompleteBlocks(sections, report);
  addRedirectBlocks(sections, report);
  addFlowBlocks(sections, report);
  addJudgmentBlocks(sections, report);
  addImpactBlocks(sections, report);
  addNewRouteBlocks(sections, report, opts);
  addWarningBlocks(sections, report);
  addAnalysisBlock(sections, report);

  sections.blocks.push([`<sub>smokejumper ${cell(report.tool.version)} · run ${cell(report.run.id)} · [Guide](${GUIDE_URL}) · [GitHub](${SOURCE_URL})</sub>`]);
  return cap(sections.blocks, sections.whole, opts.maxChars ?? MAX_BODY_CHARS);
}

/** The two parts of a job that runs both, in the order of the comment. */
export type JobPart = 'specs' | 'crawl';
export const PART_HEADING: Readonly<Record<JobPart, string>> = { specs: 'Specs', crawl: 'Crawl' };
/** What stands under the heading of a part that ended before it wrote a report: without it, the verdict of the other part would read as that of the job. */
export const NO_RESULT = 'No result: this part of the job ended before it wrote a report. The log of the job says why.';

export const partOfReport = (report: Report): JobPart => (report.run.mode === 'crawl' ? 'crawl' : 'specs');

/** One comment on the two parts of a job: the marker once, then each under its heading, the specs first, with half the room each. `missing` is the part that has no report. */
export function renderTwoRuns(runs: ReadonlyArray<{ report: Report; opts: MarkdownOptions }>, missing?: JobPart): string {
  const parts = runs.map(({ report, opts }) => ({ part: partOfReport(report), text: renderMarkdown(report, { ...opts, maxChars: MAX_BODY_CHARS / 2 }).slice(COMMENT_MARKER.length).trim() }));
  if (missing !== undefined) parts.push({ part: missing, text: NO_RESULT });
  const ordered = parts.sort((a, b) => Number(a.part === 'crawl') - Number(b.part === 'crawl'));
  return `${COMMENT_MARKER}\n${ordered.map(({ part, text }) => `# ${PART_HEADING[part]}\n\n${text}\n`).join('\n')}`;
}
