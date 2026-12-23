import { basename } from 'node:path';
import { validateReviewAnswer, type ReviewAnswer, type ReviewAnswerContext } from '@smokejumper/core';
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

/** One file checked: the errors of the schema, those a judge-only pack adds, and those of `specUpdates`, in that order. */
function checkPart(part: AnswerPart, ctx: MergeContext, partial: boolean): MergedAnswer {
  const checked = validateReviewAnswer(part.rest, { ...ctx.context, ...(partial ? { partial: true } : {}) });
  const updates = validateSpecUpdates(part.specUpdates, ctx.refreshable);
  const problems = [
    ...(checked.ok ? (ctx.judgeOnly ? judgeOnlyProblems(checked.answer) : []) : checked.errors),
    ...(updates.ok ? [] : updates.errors),
  ];
  return checked.ok && updates.ok && problems.length === 0 ? { ok: true, answer: checked.answer, updates: updates.updates } : { ok: false, errors: problems };
}

/** Two findings with the same route, title and category are one problem reported twice: each pair is one line. */
function repeatedFindings(parts: ReadonlyArray<{ name: string; answer: ReviewAnswer }>): string[] {
  const first = new Map<string, string>();
  const problems: string[] = [];
  for (const { name, answer } of parts) {
    answer.findings.forEach((f, i) => {
      const at = `${name}findings[${i}]`;
      const key = JSON.stringify([f.route, f.title.trim(), f.category]);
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
 */
export function mergeAnswers(parts: readonly AnswerPart[], ctx: MergeContext): MergedAnswer {
  const several = parts.length > 1;
  const checked = parts.map((part) => ({ name: several ? `${basename(part.file)} ` : '', result: checkPart(part, ctx, several) }));
  const errors = checked.flatMap(({ name, result }) => (result.ok ? [] : result.errors.map((e) => (name === '' ? e : `${name.trim()}: ${e}`))));
  if (errors.length > 0) return { ok: false, errors };

  const good = checked.map(({ name, result }) => ({ name, ...(result as Extract<MergedAnswer, { ok: true }>) }));
  const repeated = repeatedFindings(good);
  if (!several) return repeated.length > 0 ? { ok: false, errors: repeated } : (good[0] as Extract<MergedAnswer, { ok: true }>);

  const lists = parts.flatMap((part) => (Array.isArray(part.specUpdates) ? part.specUpdates : []));
  const whole = checkPart({ file: '', rest: joined(good.map((g) => g.answer)), specUpdates: lists.length > 0 ? lists : undefined }, ctx, false);
  const problems = [...repeated, ...(whole.ok ? [] : whole.errors)];
  return problems.length === 0 ? whole : { ok: false, errors: problems };
}
