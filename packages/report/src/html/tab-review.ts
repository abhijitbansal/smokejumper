import type { Report } from '@smokejumper/core';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import { evidenceLinks, isRunPath, panel, scrollTable } from './parts';

type Review = NonNullable<Report['review']>;

/**
 * The agent's verdicts on invariants no model judged (D236): one row per verdict, in the same cell classes as the findings
 * table (route and verdict never wrap, the texts break only at spaces). Apart from the CLI judge's own Judgments section.
 */
function reviewJudgmentsTable(judgments: readonly NonNullable<Review['judgments']>[number][]): string {
  if (judgments.length === 0) return '';
  const rows = judgments
    .map((j) => `<tr><td class="nowrap"><code>${e(j.route)}</code></td><td class="review-text">${e(j.invariant)}</td><td class="nowrap">${e(j.verdict)}</td><td class="review-text">${e(j.reason)}</td><td class="review-text">${j.evidence === undefined ? '' : e(j.evidence)}</td></tr>`)
    .join('');
  const table = `<table><caption>${e(judgments.length)} ${judgments.length === 1 ? 'verdict' : 'verdicts'} on invariants, judged by the reviewer</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col">Invariant</th><th scope="col" class="nowrap">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`;
  return scrollTable('AI review judgments table', table);
}

/** The advisory review an agent attached with `review --ingest` (D233): one row per finding, then one per judgment, never counted in the verdict. */
function reviewSection(review: Review): string {
  const by = [review.reviewer.model, review.reviewer.harness].filter((x): x is string => x !== undefined);
  const who = by.length === 0 ? 'Reviewer not named' : `Reviewed by ${by.map(e).join(' in ')}`;
  const intro = `<p class="muted">Advisory only; never gating.</p><p class="muted">${who}, attached ${e(review.ingestedAt)}.</p>`;
  const judgments = reviewJudgmentsTable(review.judgments ?? []);
  if (review.findings.length === 0) {
    // a judge-only attach (D236) holds no findings because the routes were not reviewed, not because the reviewer found nothing
    const none = (review.judgments ?? []).length > 0 ? 'No page findings are attached; the verdicts on the invariants follow.' : 'The reviewer found nothing to report.';
    return panel('AI review (advisory)', `${intro}<p>${none}</p>${judgments}`);
  }
  // The page lets any word break anywhere (`overflow-wrap:anywhere`), which also shrinks a column's minimum width to one
  // letter, so a table that must fit 1100 px broke words one or two letters per line (field test at 1280 px). Route and
  // kind are short and never wrap (`.nowrap`, header cells too); title, detail and evidence get a minimum width and break
  // only at a space (`.review-text`), or inside a word only when one word is longer than the cell (a long URL).
  const rows = review.findings
    .map((f) => {
      const kind = `${e(f.category)} · ${e(f.severity)} · ${e(f.confidence)} conf · ${f.viewport === undefined ? 'all widths' : `${e(f.viewport)} px`}`;
      return `<tr><td class="nowrap"><code>${e(f.route)}</code></td><td class="nowrap">${kind}</td><td class="review-text">${e(f.title)}</td><td class="review-text">${e(f.detail)}${f.suggestion === undefined ? '' : `<p>Suggestion: ${e(f.suggestion)}</p>`}</td><td class="review-text">${e(f.evidence)}</td></tr>`;
    })
    .join('');
  const table = `<table><caption>${e(review.findings.length)} ${review.findings.length === 1 ? 'finding' : 'findings'} from a review of the pages (the code checks' findings are above)</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Detail</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('AI review (advisory)', `${intro}${scrollTable('AI review table', table)}${judgments}`);
}

/** The CLI judge's verdicts, one row each. */
function judgmentsSection(judgments: Report['judgments']): string {
  const rows = judgments
    .map((j) => `<tr><td><code>${e(j.route)}</code></td><td>${e(j.invariant)}</td><td>${e(j.verdict)}</td><td>${e(j.reason)}</td><td>${evidenceLinks(j.evidence)}</td></tr>`)
    .join('');
  return panel(
    'Judgments',
    `<p class="muted">Advisory only; never gating.</p>${scrollTable('Judgments table', `<table><caption>Invariant judgments</caption><thead><tr><th scope="col">Route</th><th scope="col">Invariant</th><th scope="col">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`)}`,
  );
}

/** A drafted spec is linked only when its file is a plain path inside the run folder; any other path is named as text. */
function draftsSection(drafts: NonNullable<Report['drafts']>): string {
  const items = drafts
    .map((d) => `<li><code>${e(d.route)}</code>: ${isRunPath(d.file) ? `<a href="${relativeHref(d.file)}">${e(d.file)}</a>` : e(d.file)} <span class="muted">(${e(d.drafted)})</span></li>`)
    .join('');
  return panel('Drafts', `<ul>${items}</ul>`);
}

/** The empty state names the command that makes a review, so the tab is never a dead end. */
const NO_REVIEW = panel(
  'Review',
  '<p>No review is attached to this run.</p><p class="muted">Run <code>smokejumper review</code> to write a pack your coding agent reviews the pages with; <code>smokejumper review --ingest &lt;file&gt;</code> attaches its answer here. Advisory only; never gating.</p>',
);

/** Review: the CLI judge's Judgments, the agent's AI review, then the drafts written for new routes; without a review, the hint last. */
export function renderReview(ctx: PageCtx): string {
  const { report } = ctx;
  const parts: string[] = [];
  if (report.judgments.length > 0) parts.push(judgmentsSection(report.judgments));
  if (report.review) parts.push(reviewSection(report.review));
  if (report.drafts && report.drafts.length > 0) parts.push(draftsSection(report.drafts));
  if (!report.review) parts.push(NO_REVIEW);
  return parts.join('\n');
}
