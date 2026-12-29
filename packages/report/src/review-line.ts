import type { Report } from '@smokejumper/core';
import { summaryMarkdown } from './ai-summary';
import { failedRules, namedRules } from './failed-rules';
import { escapeMarkdown } from './markdown-text';
import { coverageFacts } from './review-coverage';
import { ownMarkdown } from './review-own-markdown';

/** The two lines that delimit the AI review of a Markdown summary (D317). `markdown.ts` takes them from here, so nothing here imports it. */
export const REVIEW_START = '<!-- smokejumper:review:start -->';
export const REVIEW_END = '<!-- smokejumper:review:end -->';

const PREFIX = 'AI review (advisory): ';
/** The heading `renderMarkdown` writes first; the summary sentence is the paragraph after it. */
const HEADING = /^## smokejumper: .*$/m;

function count(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

/** The failed statements the line names; the rest are counted. */
const NAMED_RULES = { most: 5, chars: 120 };

/**
 * The one line the summary and the PR comment say about the AI review (D317), or null when nobody recorded a review or a
 * reason for none. A count of reviewed routes appears only when the reviewer wrote a list of them, and is labelled as its own
 * statement; without a list the line says what the pack held and claims nothing about what was looked at. A review with
 * statements judged as failed names them at the end of the line (D473).
 */
export function renderReviewLine(report: Report): string | null {
  const state = reviewStateLine(report);
  // the summary holds one line about the review, so what an earlier one reported is counted on it, apart from the suggestions
  const known = report.review?.known ?? [];
  const gone = known.filter((k) => k.gone === true).length;
  const apart = [
    ...(known.length > gone ? [`${known.length - gone} reported by an earlier review, not checked again`] : []),
    ...(gone > 0 ? [`${gone} no longer there, says the reviewer`] : []),
    ...(report.review?.level === 'economy' ? ['economy level, which finds fewer faults'] : []),
  ];
  const line = state === null ? state : [state, ...apart].join('; ');
  // the review's own verdicts: those of the run's judge have their table in the summary
  const failed = failedRules(report.review?.judgments ?? []);
  return line === null || failed.length === 0 ? line : `${line}; judged as failed: ${namedRules(failed, NAMED_RULES, escapeMarkdown)}`;
}

/** What stands between the review markers: the AI summary when there is one (D541), then the review line. Null without a line. */
export function renderReviewBlock(report: Report): string | null {
  const line = renderReviewLine(report);
  return line === null ? null : [...summaryMarkdown(report), line, ...ownMarkdown(report)].join('\n');
}

function reviewStateLine(report: Report): string | null {
  const review = report.review;
  if (review !== undefined) {
    // the same words as the Review tab: only a person's refusal is named
    if (review.kind === 'judge-only') return `${PREFIX}spec rules judged, pages not reviewed${report.reviewStatus?.reason === 'declined' ? ' (declined)' : ''}`;
    const suggestions = count(review.findings.length, 'suggestion');
    const coverage = review.coverage;
    if (coverage === undefined) return `${PREFIX}${suggestions}`;
    const { offeredRoutes: offered, offeredUrls: urls, reviewedRoutes: reviewed } = coverageFacts(coverage);
    const urlNote = urls > offered ? ` (${count(urls, 'URL')})` : '';
    const left = coverage.leftOut.length + coverage.leftOutMore;
    const head =
      reviewed === null
        ? `${count(offered, 'route')} in the pack${urlNote}, ${suggestions}`
        : `${reviewed} of ${count(offered, 'route')} in the pack${urlNote} reviewed (as reported by the reviewer), ${suggestions}`;
    return `${PREFIX}${head}${left > 0 ? `; ${count(left, 'more route')} ${left === 1 ? 'was' : 'were'} not in the pack` : ''}`;
  }
  if (report.reviewStatus === undefined) return null;
  return `${PREFIX}not run (${report.reviewStatus.reason === 'unattended' ? 'no one to approve sending pages' : 'declined'})`;
}

/**
 * `summary` with `line` (`renderReviewBlock`) between the review markers: in place of an earlier block, else after the summary sentence, else at the
 * end. It does not cut: near the size limit of a comment the file may be longer than a render, by the summary at most. Both markers and the line are removed when `line` is null. Pure text: every other byte of `summary` comes back as it was.
 */
export function spliceReview(summary: string, line: string | null): string {
  const block = `${REVIEW_START}\n${line}\n${REVIEW_END}`;
  const start = summary.indexOf(REVIEW_START);
  const end = start === -1 ? -1 : summary.indexOf(REVIEW_END, start + REVIEW_START.length);
  if (start !== -1 && end !== -1) {
    const after = summary.slice(end + REVIEW_END.length);
    if (line !== null) return summary.slice(0, start) + block + after;
    return summary.slice(0, start).replace(/\n\n$/, '') + after;
  }
  if (line === null) return summary;
  const heading = HEADING.exec(summary);
  if (heading !== null) {
    const paragraph = heading.index + heading[0].length + 2;
    const sentenceEnd = summary.indexOf('\n\n', paragraph);
    if (sentenceEnd !== -1) return `${summary.slice(0, sentenceEnd)}\n\n${block}${summary.slice(sentenceEnd)}`;
  }
  return `${summary.trimEnd()}\n\n${block}\n`;
}
