import { basename } from 'node:path';
import { validateReviewAnswer, type Report, type ReviewAnswer, type ReviewAnswerContext, type StoredReviewKnown } from '@smokejumper/core';
import { unknownGone } from './review-known';
import { dropRepeats, type Dropped } from './review-repeats';
import { isVisualAnswerName } from './review-visual';
import { validateSpecUpdates, type OfferedSpec } from './spec-refresh-answer';

/** One answer file, redacted, with its `specUpdates` taken out. */
export interface AnswerPart {
  file: string;
  rest: unknown;
  specUpdates: unknown;
}

type SpecUpdates = Extract<ReturnType<typeof validateSpecUpdates>, { ok: true }>['updates'];

export type MergedAnswer = { ok: true; answer: ReviewAnswer; updates: SpecUpdates } | { ok: false; errors: string[] };

export interface MergeContext {
  context: ReviewAnswerContext;
  refreshable: readonly OfferedSpec[];
  /** what a judge-only pack refuses, whatever file says it */
  judgeOnly: boolean;
  /** what the code checks of the run reported: a finding that says it again is dropped */
  codeFindings: Report['findings'];
  /** what the pack listed as known: the only findings an answer may call gone */
  known: readonly StoredReviewKnown[];
}

/** What a judge-only pack adds to the errors of an answer: it has no page to review. */
function judgeOnlyProblems(answer: ReviewAnswer): string[] {
  const problems: string[] = [];
  if (answer.findings.length > 0) problems.push('findings: a judge-only pack has no routes to review; write "findings": []');
  if (answer.appVersion !== undefined) problems.push('appVersion: not accepted with a judge-only pack');
  if ((answer.answers?.length ?? 0) > 0) problems.push('answers: a judge-only pack has no page for a visual pass');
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
      const title = `${f.title.slice(0, MAX_TITLE - suffix.length)}${suffix}`;
      if (taken.has(alike(f, title))) continue;
      taken.add(alike(f, title));
      return { ...f, title };
    }
  });
}

/**
 * A file that says a question found something on a page, with no finding that names the page: the reader saw it and did
 * not write it down. A finding names a page by its route, or in its detail when it is one fault on two pages.
 */
function unwritten(file: string, answer: ReviewAnswer): string[] {
  const named = (route: string): boolean => answer.findings.some((f) => f.route === route || (route.length > 1 && f.detail.includes(route)));
  const questions = new Map<string, number[]>();
  for (const a of answer.answers ?? []) {
    if (a.found && !named(a.route)) questions.set(a.route, [...(questions.get(a.route) ?? []), a.question]);
  }
  return [...questions].map(([route, asked]) => {
    const said = [...new Set(asked)];
    return `${file}: ${said.length === 1 ? `question ${said[0]} of ${route} says` : `questions ${said.join(', ')} of ${route} say`} something was found, and no finding names that page`;
  });
}

/** The lists of all files under one answer: the reviewer of the first file, and the first version any of them read. */
function joined(answers: readonly ReviewAnswer[], findings: readonly Finding[]): Record<string, unknown> {
  const list = <T>(pick: (a: ReviewAnswer) => T[] | undefined): T[] | undefined => (answers.some((a) => pick(a) !== undefined) ? answers.flatMap((a) => pick(a) ?? []) : undefined);
  const reviewed = list((a) => a.reviewed);
  const appVersion = answers.find((a) => a.appVersion !== undefined)?.appVersion;
  const optional = {
    judgments: list((a) => a.judgments),
    reviewed: reviewed === undefined ? undefined : [...new Map(reviewed.map((r) => [JSON.stringify(r), r])).values()],
    answers: list((a) => a.answers),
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
 * there are several. Then what repeats a code check or an earlier file is dropped (`dropRepeats`), and the whole is checked
 * once: a verdict for every invariant, the limits over all. Two findings that stay alike are told apart by a number.
 */
export function mergeAnswers(parts: readonly AnswerPart[], ctx: MergeContext): MergedAnswer & { dropped?: Dropped[]; warnings?: string[] } {
  const several = parts.length > 1;
  const checked = parts.map((part) => ({ name: several ? `${basename(part.file)} ` : '', result: checkPart(part, ctx, several) }));
  const errors = checked.flatMap(({ name, result }) => (result.ok ? [] : result.errors.map((e) => (name === '' ? e : `${name.trim()}: ${e}`))));
  if (errors.length > 0) return { ok: false, errors };

  const good = checked.map(({ result }, i) => ({ file: basename(parts[i]?.file ?? ''), ...(result as Extract<MergedAnswer, { ok: true }>) }));
  const warnings = good.flatMap(({ file, answer }) => unwritten(file, answer));
  const { kept, dropped } = dropRepeats(good.map(({ file, answer }) => ({ name: file, findings: answer.findings })), ctx.codeFindings, ctx.context.widths);
  const findings = numbered(kept.flat());
  if (!several) {
    const { answer, updates } = good[0] as (typeof good)[number];
    return { ok: true, answer: { ...answer, findings }, updates, dropped, warnings };
  }

  const lists = parts.flatMap((part) => (Array.isArray(part.specUpdates) ? part.specUpdates : []));
  // the joined answer holds the answered questions of one file and the findings of all: what only a visual answer must have
  // was asked of each file above
  const whole = checkPart({ file: '', rest: joined(good.map((g) => g.answer), findings), specUpdates: lists.length > 0 ? lists : undefined }, ctx, false, false);
  return whole.ok ? { ...whole, dropped, warnings } : whole;
}
