import { basename } from 'node:path';
import { MAX_REVIEW_FINDINGS, validateReviewAnswer, type MergedReviewFinding, type Report, type ReviewAnswer, type ReviewAnswerContext, type StoredReviewKnown, type StoredReviewSummary } from '@smokejumper/core';
import { applyDecisions, type Decided } from './review-decide';
import { joinAcrossPages, type Join } from './review-join';
import { unknownGone } from './review-known';
import { combinedResults } from './review-own-ingest';
import { settleSummary } from './review-summary';
import { lacksFix, settleFixes, type Fixed } from './review-fixes';
import { keptSeverity } from './review-known';
import { joinSmall } from './review-small';
import { dropRepeats, type Dropped, type Placed } from './review-repeats';
import { namesRoute } from './review-paths';
import { isVisualAnswerName } from './review-job-files';
import { validateSpecUpdates, type OfferedSpec } from './spec-refresh-answer';

/** One answer file, redacted, with its `specUpdates` taken out. */
export interface AnswerPart {
  file: string;
  rest: unknown;
  specUpdates: unknown;
}

type SpecUpdates = Extract<ReturnType<typeof validateSpecUpdates>, { ok: true }>['updates'];

export type MergedAnswer = { ok: true; answer: Omit<ReviewAnswer, 'findings'> & { findings: MergedReviewFinding[] }; updates: SpecUpdates } | { ok: false; errors: string[] };

export interface MergeContext {
  context: ReviewAnswerContext;
  refreshable: readonly OfferedSpec[];
  /** what a judge-only pack refuses, whatever file says it */
  judgeOnly: boolean;
  /** what the code checks of the run reported: a finding that says it again is dropped */
  codeFindings: Report['findings'];
  /** what the pack listed as known: the only findings an answer may call gone */
  known: readonly StoredReviewKnown[];
  /** the routes whose pictures were given to several jobs (`--max-pictures`): each of them answers the questions */
  splitRoutes?: ReadonlySet<string>;
}

/** What a judge-only pack adds to the errors of an answer: it has no page to review. */
function judgeOnlyProblems(answer: ReviewAnswer): string[] {
  const problems: string[] = [];
  if (answer.findings.length > 0) problems.push('findings: a judge-only pack has no routes to review; write "findings": []');
  if (answer.appVersion !== undefined) problems.push('appVersion: not accepted with a judge-only pack; leave the key out');
  if ((answer.summary?.length ?? 0) > 0) problems.push('summary: a judge-only pack holds no findings to sum up; leave the key out');
  if ((answer.answers?.length ?? 0) > 0) problems.push('answers: a judge-only pack has no page for a visual pass; leave the key out');
  if ((answer.instructions?.length ?? 0) > 0) problems.push('instructions: a judge-only pack asks for a verdict on each instruction, under "judgments"; leave the key out');
  if ((answer.ideas?.length ?? 0) > 0) problems.push('ideas: a judge-only pack has no routes to review; leave the key out');
  return problems;
}

/**
 * The answer of the visual pass: a file a job asks for (`visual.md` of 0.5.0 asked for `visual-answer.json`), or one that
 * answers its questions. No answer of 0.4.0 is either, so one with a `visual` finding and no `loss` is still taken.
 */
const isVisualAnswer = (part: AnswerPart): boolean =>
  isVisualAnswerName(basename(part.file)) || (typeof part.rest === 'object' && part.rest !== null && 'answers' in part.rest);

/** One file checked: the errors of the schema, those a judge-only pack adds, and those of `specUpdates`, in that order. */
function checkPart(part: AnswerPart, ctx: MergeContext, partial: boolean, visual = isVisualAnswer(part)): MergedAnswer {
  const checked = validateReviewAnswer(part.rest, { ...ctx.context, ...(partial ? { partial: true } : {}), ...(visual ? { visual: true } : {}) });
  const updates = validateSpecUpdates(part.specUpdates, ctx.refreshable);
  const problems = [
    ...(checked.ok ? [...(ctx.judgeOnly ? judgeOnlyProblems(checked.answer) : []), ...unknownGone(checked.answer.gone, ctx.known)] : checked.errors),
    ...(updates.ok ? [] : updates.errors),
  ];
  return checked.ok && updates.ok && problems.length === 0 ? { ok: true, answer: checked.answer, updates: updates.updates } : { ok: false, errors: problems };
}

type Finding = ReviewAnswer['findings'][number];

/** What two findings share when they are one problem reported twice. */
const alike = (f: Finding, title = f.title): string => JSON.stringify([f.route, title.trim(), f.category]);

/** The longest title an answer may hold (`reviewAnswerSchema`). */
const MAX_TITLE = 120;

/** `text` cut to `max` UTF-16 units, which the schema counts, with no character cut in two. */
function cutTo(text: string, max: number): string {
  let out = '';
  for (const character of text) {
    if (out.length + character.length > max) break;
    out += character;
  }
  return out;
}

/**
 * The findings of one answer file with no two alike: each later one gets a number behind its title. One file alone is read as
 * before there was a merge (0.4.0): nothing in it is refused, and the reader can still tell the two apart.
 */
function numbered(findings: Finding[]): Finding[] {
  // every title as written is taken, so a number never makes a title another finding already has
  const taken = new Set(findings.map((f) => alike(f)));
  const seen = new Set<string>();
  return findings.map((f) => {
    if (!seen.has(alike(f))) {
      seen.add(alike(f));
      return f;
    }
    for (let n = 2; ; n += 1) {
      const suffix = ` (${n})`;
      const title = `${cutTo(f.title, MAX_TITLE - suffix.length)}${suffix}`;
      if (taken.has(alike(f, title))) continue;
      taken.add(alike(f, title));
      return { ...f, title };
    }
  });
}

/**
 * A file that says a question found something on a page, with no finding that names the page: the reader saw it and did
 * not write it down. A finding names a page by its route or `alsoOn`, or in its detail when it is one fault on two pages.
 */
function unwritten(file: string, answer: ReviewAnswer): string[] {
  const named = (route: string): boolean => answer.findings.some((f) => f.route === route || f.alsoOn?.includes(route) === true || (route.length > 1 && namesRoute(f.detail, route)));
  const questions = new Map<string, number[]>();
  for (const a of answer.answers ?? []) {
    if (a.found && !named(a.route)) questions.set(a.route, [...(questions.get(a.route) ?? []), a.question]);
  }
  return [...questions].map(([route, asked]) => {
    const said = [...new Set(asked)];
    return `${file}: ${said.length === 1 ? `question ${said[0]} of ${route} says` : `questions ${said.join(', ')} of ${route} say`} something was found, and no finding names that page`;
  });
}

const counts = (files: readonly string[]): string => [...new Set(files)].map((file) => `${file} ${files.filter((f) => f === file).length}`).join(', ');

/**
 * What holds for the files together and for none of them alone: no more findings than a review holds, and each question of
 * the visual pass answered once. `found` is each file with its findings left after the drop. The error names the files.
 */
function togetherProblems(found: ReadonlyArray<{ file: string; findings: number; answers: ReviewAnswer['answers'] }>, total: number, split: ReadonlySet<string> = new Set()): string[] {
  const problems: string[] = [];
  if (total > MAX_REVIEW_FINDINGS) {
    const each = found.map((f) => `${f.file} ${f.findings}`).join(', ');
    problems.push(`findings: ${total} in the files together, and at most ${MAX_REVIEW_FINDINGS} can be attached (${each}); join those that are one problem with "same" in answer.json`);
  }
  const answered = new Map<string, string[]>();
  for (const { file, answers } of found) {
    for (const a of (answers ?? []).filter(({ route }) => !split.has(route))) {
      const slot = `question ${a.question} of ${a.route}${a.viewport === undefined ? '' : ` at ${a.viewport} px`}`;
      answered.set(slot, [...(answered.get(slot) ?? []), file]);
    }
  }
  for (const [slot, files] of answered) {
    if (files.length > 1) problems.push(`answers: ${slot} is answered ${files.length} times (${counts(files)}); leave it in one file`);
  }
  return problems;
}

/** A line of the report for several small findings, with the places of all that went into it, repeats on other pages too. */
export interface SmallLine {
  title: string;
  count: number;
  places: Placed[];
}

/** One answer to each question: a page that was split over two jobs (`--max-pictures`) has it where one of them found something. */
function answeredOnce(answers: ReviewAnswer['answers']): ReviewAnswer['answers'] {
  if (answers === undefined) return undefined;
  const slots = new Map<string, NonNullable<ReviewAnswer['answers']>[number]>();
  for (const a of answers) {
    const slot = JSON.stringify([a.route, a.question, a.viewport]);
    if (!slots.get(slot)?.found) slots.set(slot, a);
  }
  return [...slots.values()];
}

/** The lists of all files under one answer: the reviewer of the first file, and the first version any of them read. */
function joined(answers: readonly ReviewAnswer[], findings: readonly Finding[]): Record<string, unknown> {
  const list = <T>(pick: (a: ReviewAnswer) => T[] | undefined): T[] | undefined => (answers.some((a) => pick(a) !== undefined) ? answers.flatMap((a) => pick(a) ?? []) : undefined);
  const reviewed = list((a) => a.reviewed);
  const appVersion = answers.find((a) => a.appVersion !== undefined)?.appVersion;
  const instructions = list((a) => a.instructions);
  const optional = {
    instructions: instructions === undefined ? undefined : combinedResults(instructions),
    ideas: list((a) => a.ideas),
    judgments: list((a) => a.judgments),
    reviewed: reviewed === undefined ? undefined : [...new Map(reviewed.map((r) => [JSON.stringify(r), r])).values()],
    answers: answeredOnce(list((a) => a.answers)),
    gone: list((a) => a.gone),
    appVersion,
  };
  return {
    reviewer: answers[0]?.reviewer,
    findings,
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  };
}

/**
 * The answer of `--ingest`, from one file or several (D443). Each file is checked on its own, and its errors name it when
 * there are several. Then the decisions of the answers are carried out (`applyDecisions`), what repeats a code check or an earlier file is dropped (`dropRepeats`), what names one fault on
 * several pages is joined (`joinAcrossPages`), and the whole is checked once: a verdict for every invariant, the limits
 * over all. Two findings that stay alike are told apart by a number. What to do (`settleFixes`) is
 * given to what is left. The summary is checked last, against what is left (`settleSummary`).
 */
export function mergeAnswers(parts: readonly AnswerPart[], ctx: MergeContext): MergedAnswer & { decided?: Decided; dropped?: Dropped[]; joins?: Join[]; smallLines?: SmallLine[]; fixed?: Fixed; unfixed?: Placed[]; warnings?: string[]; summary?: StoredReviewSummary[] } {
  const several = parts.length > 1;
  const checked = parts.map((part) => ({ name: several ? `${basename(part.file)} ` : '', result: checkPart(part, ctx, several) }));
  const errors = checked.flatMap(({ name, result }) => (result.ok ? [] : result.errors.map((e) => (name === '' ? e : `${name.trim()}: ${e}`))));
  if (errors.length > 0) return { ok: false, errors };

  const good = checked.map(({ result }, i) => ({ file: basename(parts[i]?.file ?? ''), ...(result as Extract<MergedAnswer, { ok: true }>) }));
  const warnings = good.flatMap(({ file, answer }) => unwritten(file, answer));
  const settled = applyDecisions(good, ctx.context.widths, ctx.codeFindings, ctx.known);
  if (!settled.ok) return settled;
  const { decided, files } = settled;
  const { kept, keptAt, dropped } = dropRepeats(files, ctx.codeFindings, ctx.context.widths);
  const leads = new Set(kept.flatMap((own, i) => own.filter((_, j) => files[i]?.leads.has(keptAt[i]?.[j] ?? -1) === true)));
  const isSmall = new Set(kept.flatMap((own, i) => own.filter((_, j) => files[i]?.small.has(keptAt[i]?.[j] ?? -1) === true)));
  const across = joinAcrossPages(kept.flat(), leads);
  const { joins } = across;
  const merging = { settled, dropped, kept, keptAt, codeFindings: ctx.codeFindings, routes: ctx.context.routes, known: ctx.known };
  const mended = settleFixes(good, { ...merging, members: across.members, findings: numbered(across.findings) });
  if (!mended.ok) return mended;
  const { findings: each, fixed } = mended;
  const { findings, members } = joinSmall({ findings: each, members: across.members }, (at) => across.members[at]?.every((f) => isSmall.has(f)) === true, ctx.known);
  const placeOf = new Map(kept.flatMap((own, i) => own.map((f, j) => [f, { file: files[i]?.name ?? '', index: keptAt[i]?.[j] ?? -1, finding: f }] as const)));
  const smallLines = findings.flatMap((f, i) => (f.small === undefined ? [] : [{ title: f.title, count: f.small.length, places: (members[i] ?? []).flatMap((m) => placeOf.get(m) ?? []) }]));
  const unfixed = keptSeverity(findings, ctx.known).findings.flatMap((f, i) => (lacksFix(f) ? (members[i] ?? []).slice(0, 1).flatMap((m) => placeOf.get(m) ?? []) : []));
  const summed = settleSummary(good, { ...merging, members, findings });
  if (!summed.ok) return summed;
  const summary = summed.summary === undefined ? {} : { summary: summed.summary };
  if (!several) {
    const { answer: { same: _same, leaveOut: _leaveOut, small: _small, fixes: _fixes, summary: _summary, ...answer }, updates } = good[0] as (typeof good)[number];
    return { ok: true, answer: { ...answer, findings }, updates, decided, dropped, joins, smallLines, fixed, unfixed, warnings, ...summary };
  }

  const over = togetherProblems(good.map(({ file, answer }, i) => ({ file, findings: kept[i]?.length ?? 0, answers: answer.answers })), findings.length, ctx.splitRoutes);
  if (over.length > 0) return { ok: false, errors: over };

  const lists = parts.flatMap((part) => (Array.isArray(part.specUpdates) ? part.specUpdates : []));
  // the joined answer holds the answered questions of one file and the findings of all: what only a visual answer must have
  // was asked of each file above. So was `alsoOn`: the join adds the routes of its members, which need not be of the pack
  const unpaged = each.map(({ alsoOn: _checked, ...finding }) => finding);
  const whole = checkPart({ file: '', rest: joined(good.map((g) => g.answer), unpaged), specUpdates: lists.length > 0 ? lists : undefined }, ctx, false, false);
  return whole.ok ? { ...whole, answer: { ...whole.answer, findings }, decided, dropped, joins, smallLines, fixed, unfixed, warnings, ...summary } : whole;
}
