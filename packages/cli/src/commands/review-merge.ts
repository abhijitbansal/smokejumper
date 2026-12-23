import { basename } from 'node:path';
import { validateReviewAnswer, type ReviewAnswer, type ReviewAnswerContext } from '@smokejumper/core';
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
    ...(checked.ok ? (ctx.judgeOnly ? judgeOnlyProblems(checked.answer) : []) : checked.errors),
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

/** Two findings with the same route, title and category are one problem reported twice: each pair is one line. */
function repeatedFindings(parts: ReadonlyArray<{ name: string; answer: ReviewAnswer }>): string[] {
  const first = new Map<string, string>();
  const problems: string[] = [];
  for (const { name, answer } of parts) {
    answer.findings.forEach((f, i) => {
      const at = `${name}findings[${i}]`;
      const key = alike(f);
      const earlier = first.get(key);
      if (earlier === undefined) first.set(key, at);
      else problems.push(`${earlier} and ${at} have the same route, title and category; keep one`);
    });
  }
  return problems;
}

/** The lists of all files under one answer: the reviewer of the first file, and the first version any of them read. */
function joined(answers: readonly ReviewAnswer[]): Record<string, unknown> {
  const list = <T>(pick: (a: ReviewAnswer) => T[] | undefined): T[] | undefined => (answers.some((a) => pick(a) !== undefined) ? answers.flatMap((a) => pick(a) ?? []) : undefined);
  const reviewed = list((a) => a.reviewed);
  const appVersion = answers.find((a) => a.appVersion !== undefined)?.appVersion;
  const optional = {
    judgments: list((a) => a.judgments),
    reviewed: reviewed === undefined ? undefined : [...new Map(reviewed.map((r) => [JSON.stringify(r), r])).values()],
    answers: list((a) => a.answers),
    appVersion,
  };
  return {
    reviewer: answers[0]?.reviewer,
    findings: answers.flatMap((a) => a.findings),
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  };
}

/**
 * The answer of `--ingest`, from one file or several (D443). Each file is checked on its own, and its errors name it when
 * there are several; then the whole is checked once: a verdict for every invariant, no finding twice, the limits over all.
 * A single file keeps two alike findings and numbers the later title.
 */
export function mergeAnswers(parts: readonly AnswerPart[], ctx: MergeContext): MergedAnswer {
  const several = parts.length > 1;
  const checked = parts.map((part) => ({ name: several ? `${basename(part.file)} ` : '', result: checkPart(part, ctx, several) }));
  const errors = checked.flatMap(({ name, result }) => (result.ok ? [] : result.errors.map((e) => (name === '' ? e : `${name.trim()}: ${e}`))));
  if (errors.length > 0) return { ok: false, errors };

  const good = checked.map(({ name, result }) => ({ name, ...(result as Extract<MergedAnswer, { ok: true }>) }));
  if (!several) {
    const { answer, updates } = good[0] as (typeof good)[number];
    return { ok: true, answer: { ...answer, findings: numbered(answer.findings) }, updates };
  }

  const repeated = repeatedFindings(good);
  const lists = parts.flatMap((part) => (Array.isArray(part.specUpdates) ? part.specUpdates : []));
  // the joined answer holds the answered questions of one file and the findings of all: what only a visual answer must have
  // was asked of each file above
  const whole = checkPart({ file: '', rest: joined(good.map((g) => g.answer)), specUpdates: lists.length > 0 ? lists : undefined }, ctx, false, false);
  const problems = [...repeated, ...(whole.ok ? [] : whole.errors)];
  return problems.length === 0 ? whole : { ok: false, errors: problems };
}
