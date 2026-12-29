/** What `report.json` holds of an accepted answer: its `review` key, and the counts of `summary` that a review changes. Pure but for the clock. */
import { eachReviewFinding, judgmentSummary, MAX_COVERAGE_LEFT_OUT, redactDeep, type Report, type ReviewAnswer, type ReviewedEntry, type ReviewJudgment, type StoredReviewCoverage, type StoredReviewJudgment, type StoredReviewSummary } from '@smokejumper/core';
import type { PackedJudge } from './review-judge';
import { markGone, notReportedAgain } from './review-known';
import type { Own } from './review-own-ingest';

/** The verdicts of an accepted answer as `report.json` stores them, in (spec, index) order, with the route and the text of each invariant from the pack. */
function storedJudgments(judgments: ReviewJudgment[], packed: PackedJudge): StoredReviewJudgment[] {
  const entries = new Map(packed.entries.map((e) => [e.specId, e]));
  return [...judgments]
    .sort((a, b) => (a.specId < b.specId ? -1 : a.specId > b.specId ? 1 : a.index - b.index))
    .map((j) => {
      const entry = entries.get(j.specId) as PackedJudge['entries'][number];
      const own = entry.instructions?.[j.index - (entry.invariants.length - entry.instructions.length)];
      return redactDeep({
        specId: j.specId,
        route: entry.route,
        invariant: entry.invariants[j.index] as string,
        verdict: j.verdict,
        reason: j.reason,
        ...(j.evidence === undefined ? {} : { evidence: j.evidence }),
        ...(own === undefined ? {} : { instruction: own }),
      });
    });
}

/**
 * What the review covered, as `report.json` stores it (D314): the routes and URLs the pack offered, its widths and the widths
 * of the run, the routes it could not review, the routes it left out (the first 200 names, `leftOutMore` counts the rest) and,
 * when the answer has one, `reviewed` as the reviewer wrote it. The reviewer's list is its own statement and is not verified.
 */
function storedCoverage(packed: PackedJudge, reviewed: ReviewedEntry[] | undefined, read: readonly string[]): StoredReviewCoverage | undefined {
  // a pack that says nothing of the routes it left out has no coverage to store: "nothing left out" would be a claim it never made
  if (packed.unreviewed === undefined) return undefined;
  const { leftOut, leftOutTotal, notReviewable, unchanged, runWidths } = packed.unreviewed;
  const kept = leftOut.slice(0, MAX_COVERAGE_LEFT_OUT);
  return redactDeep({
    offered: packed.offered.routes,
    widths: packed.offered.widths,
    runWidths,
    notReviewable,
    leftOut: kept,
    leftOutMore: Math.max(0, leftOutTotal - kept.length),
    ...(read.length === 0 ? {} : { read: [...read] }),
    ...(unchanged.length === 0 ? {} : { unchanged }),
    ...(reviewed === undefined ? {} : { reviewed }),
  });
}

/** The `review` key of `report.json` for an accepted answer, with the summary as `mergeAnswers` settled it and what `settledOwn` kept (none for a judge-only answer); `read` names the routes that were read (`readRoutes`). */
export function storedReview(raw: Record<string, unknown>, packed: PackedJudge | undefined, answer: ReviewAnswer, settled?: readonly StoredReviewSummary[], own?: Own, read: readonly string[] = []): Record<string, unknown> {
  // a judge-only answer holds no findings and looked at no page: it keeps the findings, the coverage and the kind that an
  // earlier review stored, as they were read, and with none it is a judge-only review with no coverage (D314)
  const earlier = raw.review as { kind?: unknown; level?: unknown; findings?: unknown; coverage?: unknown; answers?: unknown; pageAnswers?: unknown; known?: unknown; summary?: unknown; instructions?: unknown; ideas?: unknown } | undefined;
  const judgeOnly = packed?.judgeOnly === true;
  const findings = judgeOnly ? (Array.isArray(earlier?.findings) ? earlier.findings : []) : answer.findings;
  // an answer of a width and one of a page are stored apart: a reader of `answers` needs a `viewport` in every entry
  const { answers, pageAnswers } = judgeOnly ? { answers: earlier?.answers, pageAnswers: earlier?.pageAnswers } : splitAnswers(answer.answers);
  const kind = judgeOnly ? (earlier === undefined ? 'judge-only' : earlier.kind) : 'pages';
  const level = judgeOnly ? earlier?.level : packed?.level;
  const coverage = judgeOnly ? earlier?.coverage : packed === undefined ? undefined : storedCoverage(packed, answer.reviewed, read);
  // what an earlier run's review reported comes from the pack, never from the answer
  const known = judgeOnly ? earlier?.known : packed === undefined || packed.known.length === 0 ? undefined : redactDeep(markGone(notReportedAgain(packed.known, eachReviewFinding(answer.findings)), answer.gone));
  // it names findings by their place, so it stays only with the findings it was written for
  const summary = judgeOnly ? earlier?.summary : settled;
  const instructions = judgeOnly ? earlier?.instructions : own?.instructions;
  const ideas = judgeOnly ? earlier?.ideas : own?.ideas;
  return {
    reviewer: answer.reviewer,
    ingestedAt: new Date().toISOString(),
    ...(kind === undefined ? {} : { kind }),
    ...(level === undefined ? {} : { level }),
    findings,
    ...(coverage === undefined ? {} : { coverage }),
    ...(packed !== undefined && packed.entries.length > 0 ? { judgments: storedJudgments(answer.judgments ?? [], packed) } : {}),
    ...(answers === undefined ? {} : { answers }),
    ...(pageAnswers === undefined ? {} : { pageAnswers }),
    ...(Array.isArray(known) && known.length > 0 ? { known } : {}),
    ...(summary === undefined ? {} : { summary }),
    ...(instructions === undefined ? {} : { instructions }),
    ...(ideas === undefined ? {} : { ideas: redactDeep(ideas) }),
  };
}

/** The answered questions of the answer by kind; a kind the answer has none of is left out, an empty list is kept as `answers`. */
function splitAnswers(all: ReviewAnswer['answers']): { answers?: unknown; pageAnswers?: unknown } {
  if (all === undefined) return {};
  const ofWidth = all.filter((a) => a.viewport !== undefined);
  const ofPage = all.filter((a) => a.viewport === undefined);
  return {
    ...(ofWidth.length > 0 || ofPage.length === 0 ? { answers: ofWidth } : {}),
    ...(ofPage.length > 0 ? { pageAnswers: ofPage } : {}),
  };
}

/**
 * The `summary` key with `judgments` counted again (D440), when this review or the one it replaces holds verdicts; else
 * nothing, so the summary stays as it was read. The exit code is the run's: a verdict of an agent never gates.
 */
export function countedSummary(raw: Record<string, unknown>, report: Report, review: Record<string, unknown>): { summary?: unknown } {
  const earlier = (raw.review as { judgments?: unknown } | undefined)?.judgments;
  if (review.judgments === undefined && earlier === undefined) return {};
  const verdicts = (review.judgments ?? []) as ReadonlyArray<Report['judgments'][number]>;
  return { summary: { ...(raw.summary as object), judgments: judgmentSummary(report.judgments, verdicts) } };
}
