import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { Command } from 'commander';
import { checkAppVersion, eachReviewFinding, redactDeep, redactText, ReportSchema, type Report, type ReviewAnswer } from '@smokejumper/core';
import { renderFixBlock, renderReviewBlock, spliceFixes, spliceReview } from '@smokejumper/report';
import { loadSpecs, type Spec } from '@smokejumper/spec';
import { renderHtml } from '../report-page';
import { errorText } from '../error-text';
import { givenFlags, type GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { startedAs } from '../next-steps/launcher';
import { setOutcome } from '../outcome';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { withSession } from '../session';
import { firstLine, plainLine } from '../text';
import { siteValue } from './review-paths';
import { parseViewports, SCREEN_PARTS, screensOfParts, type ScreenPart } from '../screen-flag';
import { withoutLinkedFiles } from './review-paths';
import { resolveRunArg } from './run-ref';
import { buildJudgeSection, readPackedJudge, type PackedJudge } from './review-judge';
import { readRoutes, unansweredPages } from './review-read';
import { unchangedNote, unchangedOffer, unchangedRoutes, withoutUnchanged } from './review-unchanged';
import { buildReviewPack, type ReviewPack, pageSpecIds, runRoutes, runSignedIn, runWidths, shellQuote } from './review-pack';
import { configSignsIn, readPackedRefresh, refreshSpecs } from './review-refresh';
import { folderAmong, notJson, readReport, readRunFile, runDirProblem, usageError, writeRunFiles } from './run-files';
import { withShareCopies } from './share-copy';
import { buildReportExtras, loadExtrasSources } from './report-extras';
import { placeOf, type RunPlace } from './report-previous';
import { attachedSummary, checkLines, decisionLines, droppedLines, joinedLines, levelsOf, unseenLines } from './review-check';
import { alreadyKnown, keptSeverity, namedElsewhere, knownFromEarlier, MAX_KNOWN_ENTRIES } from './review-known';
import { isReviewLevel, REVIEW_COST_LEVELS, type ReviewLevel } from './review-cost';
import { MOST_PICTURES_AT_A_WIDTH } from './review-visual';
import { readersSwitch } from './review-readers';
import { endedPages, withKnown } from './review-journeys';
import type { GlobalOptions } from './shared';
import { collectTag, selectByTags } from './spec-tags';
import { PROPOSALS_FILE } from './spec-refresh-write';
import { loadOwnSources, packInstructions } from './review-instructions';
import { mergeAnswers } from './review-merge';
import { writePack, type PackPlan, type PackSpecs } from './review-write';
import { settledOwn } from './review-own-ingest';
import { placer, unplacedLines, withPlaces } from './review-place';
import { countedSummary, storedReview } from './review-stored';
import { keepAnswers, packedJobs, reuseProblems, splitRoutes, withStoredAnswers } from './review-reuse';

export interface ReviewOptions extends GlobalOptions {
  maxPages?: string;
  widths?: string;
  /** the answer files of `--ingest` (repeatable, D443) */
  ingest?: string[];
  /** with `--ingest`: check the files, print their findings and write nothing (D532) */
  check?: boolean;
  /** commander's key for `--no-visual`: `true` unless the flag was given */
  visual?: boolean;
  judgeOnly?: boolean;
  variants?: string;
  notRun?: string;
  /** a pack of the specs that carry one of these tags only (repeatable, D334) */
  tag?: string[];
  /** commander's key for `--no-spec-refresh`: `true` unless the flag was given */
  specRefresh?: boolean;
  /** use no stored answer of a picture job */
  fresh?: boolean;
  /** use only stored answers of this model */
  model?: string;
  /** who reads: `thorough` or `economy` */
  level?: string;
  /** the most pictures a picture job may hold */
  maxPictures?: string;
  /** leave out the pages that an earlier review read just as they are */
  skipUnchanged?: boolean;
}

/** The reasons `--not-run` takes (D315), in the order the error lists them. */
const NOT_RUN_REASONS = ['unattended', 'declined'] as const;
type NotRunReason = (typeof NOT_RUN_REASONS)[number];
const isNotRunReason = (value: string): value is NotRunReason => (NOT_RUN_REASONS as readonly string[]).includes(value);

const DEFAULT_MAX_PAGES = 25;
const MAX_MAX_PAGES = 1000;
const MAX_VARIANTS = 5;
const MAX_MAX_PICTURES = 1000;
const MAX_ERRORS_SHOWN = 50;

/** An answer that names verdicts: a non-empty `judgments` array. Any other value is left to the answer schema, which says what is wrong with it. */
const hasJudgments = (answer: unknown): boolean => {
  const judgments = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? (answer as { judgments?: unknown }).judgments : undefined;
  return Array.isArray(judgments) && judgments.length > 0;
};

/** A step of an ingest or a review that may end the command: its value, or the exit code. */
type Loaded<T> = { value: T } | number;

/** The answer file, read and parsed; an exit code when it cannot be read or is no JSON. */
async function readAnswerFile(answerFile: string, io: Io): Promise<Loaded<unknown>> {
  let text: string;
  try {
    text = await readFile(answerFile, 'utf8');
  } catch (e) {
    return usageError(io, `cannot read ${plainLine(answerFile)}: ${errorText(firstLine((e as Error).message))}`);
  }
  try {
    return { value: JSON.parse(text) };
  } catch (e) {
    return usageError(io, `${plainLine(answerFile)} ${notJson(text, e)}; write one JSON object (a quote inside a text is \\")`);
  }
}

/** The pack the run was reviewed with (`review/pack.json`), or none; an exit code when it exists and cannot be read, or the answer judges and there is none. */
async function readPackFor(dir: string, answer: unknown, io: Io): Promise<Loaded<PackedJudge | undefined>> {
  let packed: PackedJudge | undefined;
  try {
    packed = await readPackedJudge(dir);
  } catch (e) {
    // a pack.json that exists and cannot be read (a permission, a directory): "run review first" would not cure it
    return usageError(io, `cannot read ${plainLine(join(dir, 'review', 'pack.json'))}: ${plainLine(firstLine((e as Error).message))}`);
  }
  if (packed === undefined && hasJudgments(answer)) {
    return usageError(io, `${plainLine(join(dir, 'review'))} has no pack.json with the invariants to judge; write one with: ${await startedAs(io)} review ${shellQuote(dir)}`);
  }
  return { value: packed };
}

/**
 * `review --ingest <file>`: redacts the text of the answer an agent wrote like the findings of the report, then checks
 * it against the answer schema and the run (its routes and widths) and, for the verdicts, against the invariants that
 * `review/pack.json` froze (not the spec files, which may have changed since), so the limits apply to the text as it is
 * stored, and adds it to `report.json` as `review`, in place of any earlier one, with its `kind` and the `coverage` of the
 * pack (D314). A judge-only pack (D236) keeps the findings, the coverage and the kind of an earlier review and replaces only the judgments. `summary.judgments` counts the verdicts (D440); every other key of `report.json` is written back as it
 * was read, `report.html` is rendered again with the advisory section, and `summary.md` gets the AI summary (D541) and the one AI review line between its
 * markers (D317) and nothing else; `junit.xml` and the exit code of the run are not touched: the review never gates (D233).
 * Nothing is written when the answer is not accepted.
 *
 * A full ingest also sets or removes `run.app` from the answer's `appVersion` when the run has no version of the code's own
 * (D348, `storedRun`); a judge-only ingest never touches it and refuses the key.
 *
 * The answer may also carry `specUpdates` (D332): they are checked with the rest (the review's errors first, then theirs) against
 * the specs the pack offered, and applied only after the review is stored and every file of the report can be written: a draft's
 * tool-written fields are rewritten in place, every other change is a proposal in `spec-proposals.json` (`refreshSpecs`). A spec
 * that cannot be refreshed is a line on stderr and never changes the exit code.
 */
async function ingestAnswer(dir: string, place: RunPlace, report: Report, raw: Record<string, unknown>, files: readonly string[], io: Io, options: ReviewOptions): Promise<number> {
  const answerFiles = files.map((file) => resolve(io.cwd, options.cwd ?? '.', file));
  const answers: unknown[] = [];
  for (const file of answerFiles) {
    const read = await readAnswerFile(file, io);
    if (typeof read === 'number') return read;
    answers.push(read.value);
  }
  const loadedPack = await readPackFor(dir, answers.find(hasJudgments), io);
  if (typeof loadedPack === 'number') return loadedPack;
  const packed = loadedPack.value;
  const unseen = packed === undefined || packed.judgeOnly ? [] : unseenLines(report, packed.offered.routes, packed.offered.widths);
  const refresh = await readPackedRefresh(dir);
  // Redact before checking: redaction lengthens text ("?key=1" becomes "?key=REDACTED"), and the limits of the answer
  // apply to the text as it is stored, so an over-long field is a normal answer error and not a failure at the write.
  // `specUpdates` is not part of the review: it is taken out and checked against the specs the pack offered (read back from pack.json)
  const parts = answers.map((answer, i) => ({ file: answerFiles[i] as string, ...splitSpecUpdates(withReadAppVersion(redactDeep(answer), answer)) }));
  const work = await packedJobs(dir);
  const jobs = work.pictures;
  const merged = mergeAnswers(parts, {
    context: {
      routes: runRoutes(report),
      widths: runWidths(report),
      invariants: (packed?.entries ?? []).map((e) => ({ specId: e.specId, count: e.invariants.length })),
      ...(packed === undefined ? {} : { pack: packed.offered }),
      ...((packed?.instructions.length ?? 0) === 0 ? {} : { instructions: packed?.instructions.map((i) => i.id) }),
    },
    refreshable: refresh.refreshable,
    judgeOnly: packed?.judgeOnly === true,
    codeFindings: report.findings,
    known: packed?.known ?? [],
    splitRoutes: splitRoutes(jobs),
  });
  if (!merged.ok) {
    const shown = merged.errors.slice(0, MAX_ERRORS_SHOWN).map((x) => `\n  ${plainLine(x)}`).join('');
    const more = merged.errors.length - MAX_ERRORS_SHOWN;
    const named = answerFiles.map(plainLine).join(' and ');
    return usageError(io, `${named} ${answerFiles.length === 1 ? 'is' : 'are'} not a valid review answer:${shown}${more > 0 ? `\n  and ${more} more` : ''}`);
  }
  // what became of the instructions and the ideas; a judge-only answer keeps what an earlier review stored of them
  const repeatsDropped = [...(merged.dropped ?? []), ...(merged.decided?.leftOut.filter((left) => left.kind === 'repeat') ?? [])].map((d) => d.finding);
  const own = packed?.judgeOnly === true ? undefined : settledOwn(packed?.instructions ?? [], merged.answer, repeatsDropped, report.findings);
  const unread = packed?.judgeOnly === true ? [] : unansweredPages(work, answerFiles).map(({ job, routes }) => `no answer of page job ${/\d+/.exec(job)?.[0]} is attached: nobody read ${routes.join(', ')}`);
  const warnings = [...unread, ...(merged.warnings ?? []), ...(own?.warnings ?? [])];
  const ideaLines = (own?.lines ?? []).map(plainLine);
  if (options.check === true) {
    for (const line of [...warnings.map((w) => `warning: ${plainLine(w)}`), ...decisionLines(merged), ...droppedLines(merged), ...joinedLines(merged), ...ideaLines]) io.err(`${line}\n`);
    const files = parts.map(({ file, rest }) => ({ file: basename(file), findings: (rest as ReviewAnswer).findings }));
    for (const line of await unplacedLines(files, placer(dir, report), [...(merged.decided?.leftOut ?? []), ...(merged.dropped ?? [])], options.verbose === true)) io.err(`${line}\n`);
    for (const line of unseen) io.err(`${line}\n`);
    for (const line of checkLines(files, merged, packed?.judgeOnly === true ? undefined : report.findings)) io.out(`${line}\n`);
    return 0;
  }
  const judgeOnly = packed?.judgeOnly === true;
  // a finding that an earlier review rated higher keeps that rating: its known entry leaves the list
  const { findings, raised } = keptSeverity(merged.answer.findings, judgeOnly ? [] : (packed?.known ?? []));
  const located = judgeOnly ? findings : await withPlaces(findings, placer(dir, report));
  const review = withStoredAnswers(storedReview(raw, packed, { ...merged.answer, findings: located }, merged.summary, own, packed === undefined ? [] : readRoutes(packed, work, parts.map(({ file, rest }) => ({ file, answer: rest as ReviewAnswer })), merged.answer)), jobs, answerFiles, judgeOnly ? raw.review : undefined);
  const next: Record<string, unknown> = { ...raw, ...(judgeOnly ? {} : storedRun(raw, report, merged.answer.appVersion, io)), ...countedSummary(raw, report, review), review };
  // a review of the pages answers "why is there none" (D315); a judge-only one looked at no page, so a recorded status still holds
  if (!judgeOnly) delete next.reviewStatus;
  // the review above is built from the pack's own invariant texts, so a spec this ingest rewrites cannot change a stored judgment
  let proposed = 0;
  const refreshing = {
    names: refresh.refreshable.length > 0 ? [PROPOSALS_FILE] : [],
    run: async (): Promise<SpecRefreshRun> => {
      const access = runSignedIn(report);
      const readSpecIds = [...pageSpecIds(report), ...refresh.refreshable.map((o) => o.specId)];
      const { proposals, changed, proposed: count = 0 } = await refreshSpecs({ dir, evidenceAt: report.run.startedAt, source: 'review', packed: refresh, updates: merged.updates, reviewer: merged.answer.reviewer, io, options, access, readSpecIds });
      proposed = count;
      return { files: proposals === null ? [] : [[PROPOSALS_FILE, proposals]], changed };
    },
  };
  const code = await writeReport(dir, place, next, io, options, refreshing);
  if (code !== 0) return code;
  await keepAnswers({ dir, place, report, jobs, parts, instructions: packed?.instructions ?? [], widths: runWidths(report) }, { io, quiet: options.quiet === true });
  // the hint about proposals is given only when there are some: an update of a draft is written at once
  setOutcome(io, 'review', { specUpdates: proposed });
  // never silent: what was dropped is said also with --quiet, and counts with what was attached
  for (const warning of warnings) io.err(`warning: ${plainLine(warning)}\n`);
  const tooLong = judgeOnly ? 0 : (packed?.knownTooLong ?? 0);
  if (tooLong > 0) {
    io.err(`warning: ${counted(tooLong, 'known finding')} of the pack ${tooLong === 1 ? 'is' : 'are'} too long to keep and ${tooLong === 1 ? 'is' : 'are'} not in this report (a title over 120 characters, a run over 200, a route over 500 or an address over 2000)\n`);
  }
  for (const { finding, run } of raised) {
    io.err(`${plainLine(`raised ${JSON.stringify(finding.title)} (${finding.route}) to severity ${finding.severity}: the review of ${siteValue(run)} reported it so`)}\n`);
  }
  for (const line of [...decisionLines(merged), ...droppedLines(merged), ...ideaLines]) io.err(`${line}\n`);
  for (const { finding, entry } of options.quiet === true || judgeOnly ? [] : namedElsewhere(eachReviewFinding(findings), packed?.known ?? [])) {
    io.err(`${plainLine(`${JSON.stringify(finding.title)} (${finding.route}): the review of ${siteValue(entry.run)} reported this title on ${entry.route}`)}\n`);
  }
  for (const line of joinedLines(merged)) io.err(`${line}\n`);
  if (options.quiet !== true) {
    for (const line of unseen) io.err(`${line}\n`);
    const counts = {
      leftOut: merged.decided?.leftOut.length ?? 0,
      dropped: merged.dropped?.length ?? 0,
      joinedAway: (merged.joins ?? []).reduce((sum, j) => sum + j.joined - 1, 0) + (merged.decided?.joins ?? []).reduce((sum, j) => sum + j.members.length - 1, 0) + eachReviewFinding(findings).length - findings.length,
      again: judgeOnly ? 0 : alreadyKnown(eachReviewFinding(findings), packed?.known ?? []) };
    io.err(`${attachedLine(judgeOnly, findings, packed, review, counts)}\n`);
    for (const line of attachedSummary(merged.summary === undefined ? undefined : (ReportSchema.parse(next) as Report))) io.err(`${line}\n`);
  }
  return 0;
}

const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** What became of the findings of the answer files before they were attached, and how many an earlier review had too. */
interface AttachedCounts {
  leftOut: number;
  dropped: number;
  joinedAway: number;
  again: number;
}

/**
 * What an ingest attached: `attached 21 findings (2 high, 19 low), 14 verdicts`. A judge-only answer attached verdicts
 * alone.
 */
function attachedLine(judgeOnly: boolean, findings: ReadonlyArray<{ severity: string }>, packed: PackedJudge | undefined, review: Record<string, unknown>, { leftOut, dropped, joinedAway, again }: AttachedCounts): string {
  const gathered = [
    ...(leftOut === 0 ? [] : [`${leftOut} left out by the reviewer`]),
    ...(dropped === 0 ? [] : [`${dropped} dropped as ${dropped === 1 ? 'a repeat' : 'repeats'}`]),
    ...(joinedAway === 0 ? [] : [`${joinedAway} joined into ${joinedAway === 1 ? 'another' : 'others'}`]),
  ];
  const of = [...(gathered.length === 0 ? [] : [`${findings.length + leftOut + dropped + joinedAway} in the files`]), ...gathered].join(', ');
  const counts = [levelsOf(findings), of].filter((part) => part !== '').join('; ');
  const parts = judgeOnly ? [] : [`${counted(findings.length, 'finding')}${counts === '' ? '' : ` (${counts})`}`];
  if (packed !== undefined && packed.entries.length > 0) parts.push(counted((review.judgments as unknown[]).length, 'verdict'));
  const ideas = judgeOnly ? 0 : ((review.ideas as unknown[] | undefined)?.length ?? 0);
  if (ideas > 0) parts.push(counted(ideas, 'usability idea'));
  // one line with what was attached: what an earlier review reported is in the report too, apart from the findings
  const carried = judgeOnly ? [] : ((review.known ?? []) as ReadonlyArray<{ gone?: boolean }>);
  const gone = carried.filter((k) => k.gone === true).length;
  const unchecked = carried.length > gone ? `; ${carried.length - gone} reported by an earlier review, not checked again` : '';
  const said = gone > 0 ? `; ${gone} no longer there, says the reviewer` : '';
  const reported = again === 0 ? '' : `; ${again} already reported by an earlier review`;
  return `attached ${parts.join(', ')}${reported}${unchecked}${said}`;
}

/** What the spec refresh of an ingest leaves for the write: the files of the run it adds, and the spec files it rewrote. */
interface SpecRefreshRun {
  files: Array<readonly [string, string]>;
  changed: string[];
}

/**
 * The redacted answer with its `appVersion` as the answer wrote it (D348). The allowlist of a version and `checkAppVersion` are
 * the check of this one value: a secret-shaped version redacted first would read as plain bad text and the ingest could not
 * say why it was not kept. The unredacted value is only tested, never stored, printed or echoed in an error.
 */
function withReadAppVersion(redacted: unknown, original: unknown): unknown {
  const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isRecord(redacted) || !isRecord(original) || !('appVersion' in original)) return redacted;
  return { ...redacted, appVersion: original.appVersion };
}

/**
 * The key `run` of a full ingest (D348): `run.app` is set to `{ version, source: 'ai' }` from the answer's `appVersion` when the
 * run has no version or one the AI review stored earlier, and removed when this answer has none (or a secret-shaped one, which
 * is not kept and is said on stderr). A version the code read (any other source) is never changed, and no other key of `run`
 * is. Returns nothing to change as `{}`, so a report that needs no change is written back as it was read.
 */
function storedRun(raw: Record<string, unknown>, report: Report, appVersion: string | undefined, io: Io): { run?: Record<string, unknown> } {
  const current = report.run.app;
  if (current !== undefined && current.source !== 'ai') return {};
  const checked = appVersion === undefined ? undefined : checkAppVersion(appVersion);
  if (checked !== undefined && 'problem' in checked && checked.problem === 'secret-shape') io.err('warning: appVersion was not kept: it has the shape of a secret\n');
  const version = checked !== undefined && 'version' in checked ? checked.version : undefined;
  const rawRun = raw.run as Record<string, unknown>;
  if (version !== undefined) return { run: { ...rawRun, app: { version, source: 'ai' } } };
  if (current === undefined) return {};
  const { app: _earlier, ...withoutApp } = rawRun;
  return { run: withoutApp };
}

/** An answer with `specUpdates` taken out, and the list; any other value is left as it is for the answer schema to judge. */
function splitSpecUpdates(answer: unknown): { rest: unknown; specUpdates: unknown } {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer) || !('specUpdates' in answer)) return { rest: answer, specUpdates: undefined };
  const { specUpdates, ...rest } = answer as Record<string, unknown>;
  return { rest, specUpdates };
}

/**
 * Writes `next` as `report.json` and renders `report.html` again from it: the page keeps its Network tab and its reference
 * bands, because the extras are read again from the run folder and the project as they are now. When the run has a `summary.md`
 * the AI review line is spliced into it (D317). `report.json` goes last: it is the report, and the file that is replaced only
 * after the others were. Prints the path of `report.html`.
 *
 * `refreshing` (the spec refresh of an ingest, D332) runs once every check of the write has passed and before the page is
 * rendered, so the page shows what it changed: it may rewrite spec files, and returns the files of the run it adds (`names`
 * are those it may add, checked first). A spec file is never written before the report can be.
 */
async function writeReport(
  dir: string,
  place: RunPlace,
  next: Record<string, unknown>,
  io: Io,
  options: ReviewOptions,
  refreshing?: { names: string[]; run: () => Promise<SpecRefreshRun> },
): Promise<number> {
  const parsed = ReportSchema.parse(next) as Report;
  // summary.md is read before anything is written, so a summary that cannot be read stops the command with nothing changed
  let summary: string | null = null;
  try {
    summary = await readRunFile(dir, 'summary.md');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return usageError(io, `cannot read ${plainLine(join(dir, 'summary.md'))}: ${plainLine(firstLine((e as Error).message))}`);
  }
  // a name that is a folder would make the write fail half way, after the spec files were rewritten: refuse it first
  const folder = await folderAmong(dir, ['report.html', 'report.json', ...(summary === null ? [] : ['summary.md']), ...(refreshing?.names ?? [])]);
  if (folder !== null) return usageError(io, `${plainLine(join(dir, folder))} is a folder; smokejumper cannot replace it with a file`);
  const { files: added, changed } = (await refreshing?.run()) ?? { files: [], changed: [] };
  // From here the spec files may be rewritten and the review is not stored yet: a failure of the render or of the write must say so.
  // The lines of the refresh, with the list of the files that changed, were printed before this point.
  try {
    // the folder is input (D270): the page, and the shareable copies made from it, are drawn from the redacted report (S1)
    const shown = redactDeep(parsed);
    const html = renderHtml(shown, await buildReportExtras(dir, shown, { ...(await loadExtrasSources(io, options)), place, onWarning: (text) => io.err(text) }));
    const files: Array<readonly [string, string]> = [];
    // the AI summary and the one AI review line (D317, D541); a run with no summary.md gets none, and no summary.md is created
    if (summary !== null) files.push(['summary.md', spliceFixes(spliceReview(summary, renderReviewBlock(shown)), renderFixBlock(shown))]);
    files.push(['report.html', html], ...added, ['report.json', `${JSON.stringify(next, null, 2)}\n`]);
    // every shareable copy the folder already holds gets the new page; none is made here, and the user's name is not read (D339)
    const written = await writeRunFiles(dir, '', await withShareCopies(dir, parsed.run.id, files, (text) => io.err(`warning: ${text}\n`)));
    if (!written.ok) {
      reportUnstored(io, changed);
      return usageError(io, written.message);
    }
  } catch (e) {
    reportUnstored(io, changed);
    throw e;
  }
  io.out(`${join(dir, 'report.html')}\n`);
  return 0;
}

/** The line for a failed write after spec files were rewritten: the review is not stored, and the same ingest run again stores it. */
function reportUnstored(io: Io, changed: readonly string[]): void {
  if (changed.length === 0) return;
  const count = `${changed.length} spec ${changed.length === 1 ? 'file' : 'files'}`;
  io.err(`error: the review was not stored, but ${count} already changed in your repository: ${changed.map(plainLine).join(', ')}; run the same command again to store it (its specs then say "already up to date")\n`);
}

/**
 * `review --not-run <reason>` (D315): records in `report.json` as `reviewStatus` why this run has no AI page review, and renders
 * `report.html` again. It reads no pack and writes none. The skill writes it; the CLI never detects CI. A run that already has a
 * page review (`kind: pages`, or a review stored before 0.3.0 with no kind) refuses: the status would contradict it.
 */
async function recordNotRun(dir: string, place: RunPlace, report: Report, raw: Record<string, unknown>, reason: NotRunReason, io: Io, options: ReviewOptions): Promise<number> {
  if (report.review !== undefined && report.review.kind !== 'judge-only') {
    return usageError(io, 'this run already has an AI page review; --not-run records nothing');
  }
  return writeReport(dir, place, { ...raw, reviewStatus: { state: 'not-run', reason, recordedAt: new Date().toISOString() } }, io, options);
}

/**
 * The specs the pack reads the invariant texts and the specs on offer from, through the config found from `--cwd` and `--config`.
 * A config or a spec folder that cannot be read is a warning and `specs: null`: the pack is still built, without the invariants
 * section and with no spec on offer. `judging`: the run has `judgeInputs`, so the invariants are what the specs are read for;
 * without it a folder with no config is not a problem and says nothing (the pack then offers no spec), and the warnings name the refresh.
 */
async function loadPackSpecs(io: Io, options: ReviewOptions, judging: boolean): Promise<PackSpecs> {
  try {
    const { cwd, config, search } = await loadProjectConfig(io, options);
    if (config === null) {
      if (!judging) return { specs: null, configPath: null };
      throw new Error(noConfigMessage(cwd, 'none', search));
    }
    const specsDir = resolve(config.root, config.specsDir);
    const loaded = await loadSpecs(specsDir, config.root);
    const effect = judging ? 'their invariants are not judgeable' : 'they are not offered for refresh';
    if (loaded.errors.length > 0) io.err(`warning: ${loaded.errors.length} spec file(s) in ${plainLine(config.specsDir)} are invalid and were not read: ${effect}\n`);
    return { specs: loaded.specs, configPath: config.file, specsDir, access: configSignsIn(config, io.env), instructions: config.review.instructions };
  } catch (e) {
    // redacted: a config error can name a URL with user info or a token (the same text of report.json goes through redactText)
    io.err(`warning: ${judging ? 'invariants not judged' : 'no spec offered for refresh'}: ${plainLine(redactText(firstLine((e as Error).message)))}\n`);
    return { specs: null, configPath: null };
  }
}

/** What the flags of a pack say: how many routes, which widths and how many URLs of a route. */
interface PackFlags {
  maxPages: number;
  /** the parts of `--widths`: widths and screen names; a name is looked up once the report is read */
  widthParts: ScreenPart[] | undefined;
  variants: number;
  level: ReviewLevel;
  maxPictures?: number;
}

/** `--not-run` takes a reason and shapes no pack: each flag that does is named. */
function notRunProblems(options: ReviewOptions): string[] {
  const problems: string[] = [];
  if (!isNotRunReason(options.notRun as string)) problems.push(`--not-run "${plainLine(options.notRun as string)}": accepted reasons: ${NOT_RUN_REASONS.join(', ')}`);
  const shaping = [['--ingest', options.ingest], ['--judge-only', options.judgeOnly === true ? 'set' : undefined], ['--variants', options.variants], ['--max-pages', options.maxPages], ['--widths', options.widths], ['--no-spec-refresh', options.specRefresh === false ? 'set' : undefined], ['--tag', options.tag === undefined ? undefined : 'set']] as const;
  for (const [flag, value] of shaping) {
    if (value !== undefined) problems.push(`--not-run cannot be used with ${flag}`);
  }
  return problems;
}

/** `--level`, `--max-pictures` and `--skip-unchanged` say who reads the pages of a pack, how many pictures at a time, and which pages not. */
const sizeProblems = ({ level, maxPictures, skipUnchanged }: ReviewOptions, beside: string): string[] =>
  [...(level === undefined ? [] : ['--level']), ...(maxPictures === undefined ? [] : ['--max-pictures']), ...(skipUnchanged === true ? ['--skip-unchanged'] : [])].map((flag) => `${flag} cannot be used with ${beside}`);

/** A judge-only pack has no routes to review and is not an ingest. */
function judgeOnlyProblems(options: ReviewOptions): string[] {
  const problems: string[] = [];
  for (const [flag, value] of [['--max-pages', options.maxPages], ['--widths', options.widths], ['--ingest', options.ingest]] as const) {
    if (value !== undefined) problems.push(`--judge-only cannot be combined with ${flag}: ${flag === '--ingest' ? 'it builds a pack, the ingest reads the kind of pack from pack.json' : 'it builds a pack with no routes to review'}`);
  }
  if (options.variants !== undefined) problems.push('--variants cannot be used with --judge-only');
  return problems;
}

/** An ingest attaches an answer: it builds no pack, so no flag of a pack goes with it. */
function ingestProblems(options: ReviewOptions): string[] {
  const problems: string[] = [];
  for (const [flag, value] of [['--max-pages', options.maxPages], ['--widths', options.widths]] as const) {
    if (value !== undefined) problems.push(`--ingest cannot be combined with ${flag}: it attaches an answer, it does not build a pack`);
  }
  if (options.variants !== undefined) problems.push('--variants cannot be used with --ingest');
  if (options.specRefresh === false) problems.push('--no-spec-refresh cannot be used with --ingest');
  if (options.tag !== undefined) problems.push('--tag cannot be used with --ingest');
  return problems;
}

/**
 * The flags of the command read in one go, so an agent that passed two wrong values fixes both at once: what is wrong with them, and the
 * values of the flags of a pack (the defaults for any other kind of run).
 */
function readFlags(options: ReviewOptions): { problems: string[]; flags: PackFlags } {
  const flags: PackFlags = { maxPages: DEFAULT_MAX_PAGES, widthParts: undefined, variants: 1, level: 'thorough' };
  // --no-visual, --fresh, --model, --level, --max-pictures and --skip-unchanged shape a pack of routes: with a command that writes none each is named with that command's flag
  const noVisual = (flag: string): string[] => [...(options.visual === false ? [`--no-visual cannot be used with ${flag}`] : []), ...reuseProblems(options, flag), ...sizeProblems(options, flag)];
  if (options.check === true && options.ingest === undefined) return { problems: ['--check needs --ingest <file>: it checks answer files'], flags };
  if (options.notRun !== undefined) return { problems: [...notRunProblems(options), ...noVisual('--not-run')], flags };
  if (options.judgeOnly === true) return { problems: [...judgeOnlyProblems(options), ...noVisual('--judge-only')], flags };
  if (options.ingest !== undefined) return { problems: [...ingestProblems(options), ...noVisual('--ingest')], flags };
  const problems = reuseProblems(options, options.visual === false ? '--no-visual' : undefined);
  if (options.skipUnchanged === true && options.fresh === true) problems.push('--skip-unchanged cannot be used with --fresh: it leaves out pages that --fresh has read again');
  if (options.level !== undefined) {
    if (isReviewLevel(options.level)) flags.level = options.level;
    else problems.push(`--level must be ${REVIEW_COST_LEVELS.join(' or ')} (got "${plainLine(options.level)}")`);
  }
  if (options.maxPictures !== undefined) {
    const most = Number(options.maxPictures);
    if (options.visual === false) problems.push('--max-pictures cannot be used with --no-visual');
    else if (/^\d+$/.test(options.maxPictures) && most >= MOST_PICTURES_AT_A_WIDTH && most <= MAX_MAX_PICTURES) flags.maxPictures = most;
    else problems.push(`--max-pictures must be a whole number from ${MOST_PICTURES_AT_A_WIDTH} to ${MAX_MAX_PICTURES} (got "${plainLine(options.maxPictures)}"): one page at one width can have ${MOST_PICTURES_AT_A_WIDTH}`);
  }
  if (options.variants !== undefined) {
    if (!/^\d+$/.test(options.variants) || Number(options.variants) < 1 || Number(options.variants) > MAX_VARIANTS) {
      problems.push(`--variants must be a whole number from 1 to ${MAX_VARIANTS} (got "${plainLine(options.variants)}")`);
    } else {
      flags.variants = Number(options.variants);
    }
  }
  if (options.maxPages !== undefined) {
    if (!/^\d+$/.test(options.maxPages) || Number(options.maxPages) < 1 || Number(options.maxPages) > MAX_MAX_PAGES) {
      problems.push(`--max-pages must be a whole number from 1 to ${MAX_MAX_PAGES} (got "${plainLine(options.maxPages)}")`);
    } else {
      flags.maxPages = Number(options.maxPages);
    }
  }
  if (options.widths !== undefined) {
    flags.widthParts = parseViewports(options.widths) ?? undefined;
    if (flags.widthParts === undefined) problems.push(`--widths must be ${SCREEN_PARTS} (got "${plainLine(options.widths)}")`);
  }
  return { problems, flags };
}

/** The plan of a pack for a run, or an exit code. */
async function planPack(io: Io, options: ReviewOptions, report: Report, dir: string, { level, maxPictures }: PackFlags): Promise<Loaded<PackPlan>> {
  const readers = options.judgeOnly === true ? false : readersSwitch(io.env, level);
  if (typeof readers !== 'boolean') return usageError(io, readers.problem);
  // a file that is a link out of the run is never named in the pack: the agent is told to open every file it names (D270)
  const linked = await withoutLinkedFiles(report, dir);
  for (const text of linked.warnings) io.err(`warning: ${plainLine(text)}\n`);
  const judgeOnly = options.judgeOnly === true;
  // the specs are read for the invariants to judge, and (D332) to offer the specs of the pack's routes for refresh: a judge-only
  // pack and a crawl offer none, and with --no-spec-refresh a run with no judgeInputs reads no config at all
  const judging = (report.judgeInputs ?? []).length > 0;
  // the helpers of the economy level run on a small model, which rewrites no spec
  const refreshing = options.specRefresh !== false && !judgeOnly && level !== 'economy' && report.run.mode !== 'crawl';
  const tags = options.tag ?? [];
  const loads = judging || refreshing || tags.length > 0;
  const judge: PackSpecs = loads ? await loadPackSpecs(io, options, judging) : { specs: null, configPath: null };
  const read = judge.specs === null ? undefined : { instructions: judge.instructions ?? [], specs: judge.specs };
  // a crawl and --no-spec-refresh read the project for nothing else, and the user's instructions hold for them too
  const own = loads ? read : await loadOwnSources(io, options);
  // --tag (D334): the pack holds only the specs that carry a tag, so it needs the project's specs
  let tagged: Spec[] | undefined;
  if (tags.length > 0) {
    if (judge.specs === null) return usageError(io, '--tag needs the specs of the project, and none could be loaded');
    const selected = selectByTags(judge.specs, tags);
    if ('error' in selected) return usageError(io, selected.error);
    tagged = selected.specs;
  }
  const taggedIds = new Set((tagged ?? []).map((s) => s.id));
  // the invariants to judge are those of the tagged specs; the cap of 200 then counts only them
  const scoped: Report = tagged === undefined || linked.report.judgeInputs === undefined ? linked.report : { ...linked.report, judgeInputs: linked.report.judgeInputs.filter((i) => taggedIds.has(i.specId)) };
  return { value: { linked, judgeOnly, refreshing, tags, visual: !judgeOnly && options.visual !== false, judge, tagged, own, scoped, level, readers, ...(maxPictures === undefined ? {} : { maxPictures }) } };
}

/** The pack of the plan, for the run in `dir`, at the widths of `--widths` when it was given. */
function packOf(plan: PackPlan, dir: string, flags: PackFlags, widths: number[] | undefined, started: string, unchanged?: ReadonlySet<string>): ReturnType<typeof buildReviewPack> {
  const { judge, tagged } = plan;
  return buildReviewPack(plan.scoped, dir, {
    startedAs: started,
    maxPages: flags.maxPages,
    ...(unchanged === undefined ? {} : { unchanged }),
    variants: flags.variants,
    ...(widths ? { widths } : {}),
    specs: judge.specs,
    configPath: judge.configPath,
    ...(judge.specsDir === undefined ? {} : { specsDir: judge.specsDir }),
    ...(judge.access === true ? { access: true } : {}),
    refresh: plan.refreshing,
    judgeOnly: plan.judgeOnly,
    ...(tagged === undefined ? {} : { taggedSpecs: tagged, tags: plan.tags }),
    ...(plan.own === undefined ? {} : { instructions: plan.own.instructions }),
  });
}

/** Why there is no invariants section, when that is not a spec's reason: it goes to pack.md and the error, not to pack.json. */
function invariantsNote(plan: PackPlan, dir: string): string | undefined {
  const { tagged, tags, scoped, linked } = plan;
  // with --tag, the run's judgeInputs may all belong to other specs: the section's own note would say the run has none
  const tagsLeftNone = tagged !== undefined && (linked.report.judgeInputs ?? []).length > 0 && (scoped.judgeInputs ?? []).length === 0;
  return tagsLeftNone
    ? `no invariants to judge: none of the specs with ${tags.map((t) => `--tag "${t}"`).join(' or ')} is among the invariants this run could not judge`
    : buildJudgeSection(scoped, dir, plan.judge.specs).note;
}

/** The exit code of a pack that has nothing in it to give an agent, or null for a pack with something to do. */
function exitForEmptyPack(pack: ReturnType<typeof buildReviewPack>, note: string | undefined, plan: PackPlan, dir: string, io: Io): number | null {
  if (plan.judgeOnly && pack.invariants.length === 0) {
    const why = note !== undefined ? ` ${note}` : pack.notJudgeable.map((n) => `\n  ${plainLine(n.specId)} (${plainLine(n.route)}): ${plainLine(n.reason)}`).join('');
    return usageError(io, `nothing to judge:${why}`);
  }
  if (!plan.judgeOnly && pack.routes.length === 0) {
    const why = pack.notReviewable.map((n) => `\n  ${plainLine(n.route)}: ${plainLine(n.reason)}`).join('');
    const none = plan.tags.length > 0 && why === '' ? `: no route of a spec with ${plan.tags.map((t) => `--tag "${t}"`).join(' or ')} is among the pages of the run` : '';
    return usageError(io, `no page with a screenshot to review in ${dir}${none}${why}`);
  }
  return null;
}

/** The widths `--widths` asks for, a name being one of the run's screens or a preset; undefined without the flag. */
function askedWidths(flags: PackFlags, report: Report): number[] | undefined | { problem: string } {
  if (flags.widthParts === undefined) return undefined;
  const screens = screensOfParts(flags.widthParts, report.run.screens ?? []);
  return 'problem' in screens ? screens : screens.map((s) => s.width);
}

/** The pack that `packed` makes (without the cut of `--max-pages` when `isWhole`) with `--skip-unchanged` carried out, or as it is with the offer printed; undefined when no page would be left. */
async function withoutSame(packed: (unchanged?: ReadonlySet<string>, isWhole?: boolean) => ReviewPack, report: Report, place: RunPlace, level: ReviewLevel, options: ReviewOptions, io: Io): Promise<ReviewPack | undefined> {
  const isLeftOut = options.skipUnchanged === true;
  // the cut of `--max-pages` comes after: a page behind it takes the place of one that is left out
  const all = isLeftOut ? packed(new Set(), true) : packed();
  const unchanged = all.judgeOnly ? new Map<string, string>() : await unchangedRoutes(report, all, place, level);
  if (unchanged.size === 0) return packed();
  if (isLeftOut && unchanged.size === all.routes.length) return undefined;
  const routes = [...unchanged.keys()];
  // whether something is left to read behind the cut is asked only when nothing is left in front of it
  const whole = !isLeftOut && routes.length === all.routes.length ? packed(new Set(), true) : undefined;
  const unread = whole === undefined ? 0 : whole.routes.length - (await unchangedRoutes(report, whole, place, level)).size;
  if (options.quiet !== true) io.err(`${plainLine(isLeftOut ? unchangedNote(routes) : unchangedOffer(routes, all.routes.length, unread))}\n`);
  return isLeftOut ? withoutUnchanged(packed(new Set(routes)), unchanged) : all;
}

/** `review` without `--ingest` and `--not-run`: the pack of a read report. */
async function reviewPack(io: Io, options: ReviewOptions, report: Report, dir: string, place: RunPlace, flags: PackFlags): Promise<number> {
  const widths = askedWidths(flags, report);
  if (widths !== undefined && 'problem' in widths) return usageError(io, `--widths: ${plainLine(widths.problem)}`);
  const inRun = runWidths(report);
  const missing = (widths ?? []).filter((w) => !inRun.includes(w));
  if (missing.length > 0) {
    return usageError(io, `--widths: the run has no page at ${missing.join(', ')} (widths in this run: ${inRun.join(', ') || 'none'})`);
  }
  const planned = await planPack(io, options, report, dir, flags);
  if (typeof planned === 'number') return planned;
  const plan = planned.value;
  const started = await startedAs(io);
  const pack = packOf(plan, dir, flags, widths, started);
  const note = invariantsNote(plan, dir);
  const empty = exitForEmptyPack(pack, note, plan, dir, io);
  if (empty !== null) return empty;
  const packed = (unchanged?: ReadonlySet<string>, isWhole = false): ReviewPack => {
    const own = unchanged === undefined ? pack : packOf(plan, dir, isWhole ? { ...flags, maxPages: Number.POSITIVE_INFINITY } : flags, widths, started, unchanged);
    const asked = plan.judgeOnly ? [] : packInstructions(plan.own?.instructions ?? [], plan.tagged ?? plan.own?.specs ?? [], own.routes.map((r) => r.route));
    return { ...own, ...(asked.length === 0 ? {} : { instructions: asked }) };
  };
  const kept = await withoutSame(packed, report, place, flags.level, options, io);
  if (kept === undefined) {
    const judge = pack.invariants.length > 0 ? '; --judge-only packs the invariants alone' : '';
    return usageError(io, `nothing to review: all ${packed(new Set(), true).routes.length} pages are as an earlier review read them; leave --skip-unchanged out to have them read again${judge}`);
  }
  // the routes first: when the pack is full, it is what is known of a page shown only by a journey that is left out
  const skipped = kept.unchangedRoutes ?? [];
  const { byRoute, leftOut } = await knownFromEarlier(report, [...kept.routes, ...skipped, ...endedPages(kept.routes), ...endedPages(skipped, kept.routes)], place, flags.level);
  if (leftOut > 0) {
    io.err(`warning: earlier reviews reported more than the ${MAX_KNOWN_ENTRIES} findings a pack holds: ${leftOut} ${leftOut === 1 ? 'is' : 'are'} left out of this pack and of the report it leads to\n`);
  }
  const known: ReviewPack = { ...kept, routes: withKnown(kept.routes, byRoute, report), ...(skipped.length === 0 ? {} : { unchangedRoutes: withKnown(skipped, byRoute, report, kept.routes) }) };
  return writePack(known, note, plan, { report, place, level: flags.level, fresh: options.fresh, model: options.model }, io, options.quiet === true);
}

/**
 * `smokejumper review [run]`: writes `<run>/review/pack.md`, `pack.json` and `findings.schema.json` from the run's
 * `report.json` and prints the path of `pack.md`. It reads files only (the run's, for a run of specs the reports of earlier runs, and the project's config and spec files, which it
 * reads whenever it finds a config, for the invariants to judge and the specs of its routes to offer for refresh;
 * with `--no-spec-refresh` and no `judgeInputs` it reads no spec): no browser, no network, no model (D233, D236, D332).
 * Exit 0, or 2 for a bad flag, a missing or invalid report, or a run with no page that has a screenshot.
 * With `--ingest <file>` it attaches an answer to the report instead (`ingestAnswer`); exit 0, or 2 for an answer that is not accepted.
 */
export async function runReview(runArg: string | undefined, options: ReviewOptions, callerIo: Io, flags?: readonly GivenFlag[]): Promise<number> {
  return withSession(callerIo, options, 'review', async (session) => {
    // the session's io: what the body prints is also logged (a `warning: ` or `error: ` line)
    const { io } = session;
    setOutcome(io, 'review', { mode: options.notRun !== undefined ? 'not-run' : options.check === true ? 'check' : options.ingest !== undefined ? 'ingest' : 'pack' });
    const read = readFlags(options);
    if (read.problems.length > 0) {
      for (const problem of read.problems) io.err(`error: ${problem}\n`);
      return 2;
    }

    const run = await resolveRunArg(io, options, runArg, 'report.json', session);
    if (!run.ok) return usageError(io, run.message);
    const dir = run.dir;
    setOutcome(io, 'review', { runRef: run.ref });

    // the pack and the ingest command name this path in a shell block and in lines of pack.md: a newline would break them
    const dirProblem = runDirProblem(dir);
    if (dirProblem !== null) return usageError(io, dirProblem);

    const stored = await readReport(dir);
    if ('error' in stored) return usageError(io, stored.error);
    const { report } = stored;
    const place = placeOf(run);
    if (options.notRun !== undefined) return recordNotRun(dir, place, report, stored.raw, options.notRun as NotRunReason, io, options);
    if (options.ingest !== undefined) return ingestAnswer(dir, place, report, stored.raw, options.ingest, io, options);
    return reviewPack(io, options, report, dir, place, read.flags);
  }, flags === undefined ? {} : { given: flags });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('review')
    .description('write a review pack for a run: screenshots, page text and what the code checks found, for an agent to review like a manual tester')
    .argument('[run]', 'a run directory, a run id, <name>, <name>/<id>, or "latest" (default)')
    .option('--max-pages <n>', `review at most this many routes, the start page among them (default ${DEFAULT_MAX_PAGES})`)
    .option('--widths <w,w>', 'screen sizes to review, comma-separated: widths or names of the run\'s screens (default: the smallest and the largest of the run)')
    .option('--variants <n>', `offer up to this many URLs of a route that has several, 1 to ${MAX_VARIANTS} (default 1)`)
    .option('--judge-only', 'write a pack of the invariants the run could not judge with a model, with no routes to review')
    .option('--ingest <file>', "attach an agent's answer file to the run's report as an advisory review (replaces an earlier one), instead of writing a pack; repeat it to merge several files", collectTag)
    .option('--check', 'with --ingest: check the answer files, name each finding and the likely repeats, and write nothing')
    .option('--no-visual', 'write no picture jobs (review/visual-<n>.md), which judge the pictures of the pages')
    .option('--fresh', 'use no stored answer: write every picture job to be read, also one that shows what an earlier run showed')
    .option('--model <name>', 'use a stored answer only when this model gave it, as reviewer.model of the answer says (default: the newest)')
    .option('--level <name>', 'who reads: thorough (your strongest model the pictures, you the pages) or economy (helpers on a small model read, you join their answers; default: thorough)')
    .option('--max-pictures <n>', `the most pictures one picture job holds, ${MOST_PICTURES_AT_A_WIDTH} or more, for a host that takes only so many (default: no limit)`)
    .option('--skip-unchanged', 'leave out the pages whose pictures and text are exactly those an earlier review read; what it reported on them stays in the report')
    .option('--not-run <reason>', `record why no AI review ran (${NOT_RUN_REASONS.join(' or ')}) in the run's report, instead of writing a pack`)
    .option('--no-spec-refresh', 'offer no spec to refresh in the pack, so an answer that updates a spec is refused')
    .option('--tag <tag>', 'pack only the routes and invariants of the specs that carry this tag, and offer only those specs to refresh (repeat it for more: any of them)', collectTag)
    .action(async (run: string | undefined, _opts: ReviewOptions, cmd: Command) => {
      setCode(await runReview(run, cmd.optsWithGlobals<ReviewOptions>(), io, givenFlags(cmd)));
    });
}
