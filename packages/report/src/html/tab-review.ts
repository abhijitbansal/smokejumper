/**
 * The Review tab: first what happened (one sentence per state of `reviewState`, with who runs it and what it looks at), then what
 * the AI was offered and what it says it reviewed, the CLI judge's Judgments, the review's own items, and the drafts written for new
 * routes. Every item the AI wrote has `data-ai-item` and its own words for importance and confidence, never a level chip (Fable F27).
 */
import type { Report } from '@smokejumper/core';
import { reviewState, type ReviewState } from '../classify';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { evidenceLinks, isRunPath, panel, scrollTable } from './parts';

type Review = NonNullable<Report['review']>;
type Coverage = NonNullable<Review['coverage']>;

/** The sentence of each state; `reason` is what `review --not-run` stored, when it stored one. */
function sentenceOf(state: ReviewState, report: Report): string {
  const reason = report.reviewStatus?.reason;
  switch (state) {
    case 'ran':
      return COPY.review.ran(report.review?.findings.length ?? 0);
    case 'ran-empty':
      return COPY.review.ranEmpty;
    case 'judge-only':
      return COPY.review.judgeOnly(reason);
    case 'not-run':
      return reason === 'unattended' ? COPY.review.notRunUnattended : COPY.review.notRunDeclined;
    case 'not-recorded':
      return COPY.ai.notRecorded;
  }
}

/** The state of the review, its reason when one was recorded, who runs it, what it looks at and how it differs from the anomalies. */
function statePanel(report: Report): string {
  const state = reviewState(report);
  const reason = state === 'judge-only' || state === 'not-run' ? report.reviewStatus?.reason : undefined;
  const model = report.review?.reviewer.model;
  const recorded = state === 'not-recorded' ? `<p class="muted">${e(COPY.review.notRecorded)}</p>` : '';
  const reviewer = model === undefined ? '' : `<p class="muted">${e(COPY.review.model(model))}</p>`;
  const how = [COPY.review.who, COPY.review.looks, COPY.review.difference].map((line) => `<li>${e(line)}</li>`).join('');
  const body = `<div data-part="review" data-state="${state}"${reason === undefined ? '' : ` data-reason="${reason}"`}><p><strong>${e(sentenceOf(state, report))}</strong></p>${recorded}${reviewer}<ul class="how">${how}</ul></div>`;
  return panel(COPY.review.title, body, { hint: COPY.hint.reviewStatus });
}

/** One line of the coverage: the label says whose word it is, then what it counts. */
const coverageItem = (kind: string, label: string | null, text: string): string => `<li data-coverage="${kind}">${label === null ? '' : `<b>${e(label)}</b> `}${text}</li>`;

/** What the pack offered and what the reviewer says it reviewed are two facts, each on its own line; the reviewer's is its own word. */
function coverageLines(c: Coverage): string[] {
  const offeredUrls = c.offered.reduce((n, o) => n + o.urls.length, 0);
  const widths = c.widths.length > 0 ? ` ${e(COPY.review.atWidths(c.widths))}` : '';
  const lines = [coverageItem('offered', COPY.ai.inPack, `${e(COPY.review.routes(c.offered.length, offeredUrls))}${widths}`)];
  if (c.reviewed !== undefined) {
    const routes = new Set(c.reviewed.map((r) => r.route));
    const urls = new Set(c.reviewed.map((r) => r.url ?? r.route));
    const unreported = c.offered.map((o) => o.route).filter((route) => !routes.has(route));
    const note = unreported.length === 0 ? '' : ` <span class="muted">${e(COPY.review.notReported(unreported))}</span>`;
    lines.push(coverageItem('reviewed', COPY.ai.reviewed, `${e(COPY.review.routes(routes.size, urls.size))}${note}`));
  }
  if (c.leftOut.length + c.leftOutMore > 0) lines.push(coverageItem('left-out', null, e(COPY.review.leftOut(c.leftOut, c.leftOutMore))));
  if (c.notReviewable.length > 0) lines.push(coverageItem('not-reviewable', null, e(COPY.review.notReviewable(c.notReviewable))));
  return lines;
}

/** The coverage of a review of pages; a review with none stored says so (Fable F51), and a judge-only review has none to say. */
function coveragePanel(review: Review): string {
  const body = review.coverage === undefined ? `<p>${e(COPY.ai.noCoverage)}</p>` : `<p class="muted">${e(COPY.review.coverageHint)}</p><ul class="cov">${coverageLines(review.coverage).join('')}</ul>`;
  return panel(COPY.review.coverageTitle, `<div data-part="coverage">${body}</div>`, { hint: COPY.hint.reviewCoverage });
}

/**
 * The agent's verdicts on invariants no model judged (D236): one row per verdict, in the same cell classes as the findings
 * table (route and verdict never wrap, the texts break only at spaces). Apart from the CLI judge's own Judgments section.
 */
function reviewJudgmentsTable(judgments: readonly NonNullable<Review['judgments']>[number][]): string {
  if (judgments.length === 0) return '';
  const rows = judgments
    .map((j) => `<tr data-ai-item="verdict"><td class="nowrap"><code>${e(j.route)}</code></td><td class="review-text">${e(j.invariant)}</td><td class="nowrap">${e(j.verdict)}</td><td class="review-text">${e(j.reason)}</td><td class="review-text">${j.evidence === undefined ? '' : e(j.evidence)}</td></tr>`)
    .join('');
  const table = `<table><caption>${e(judgments.length)} ${judgments.length === 1 ? 'verdict' : 'verdicts'} on invariants, judged by the reviewer</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col">Invariant</th><th scope="col" class="nowrap">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`;
  return scrollTable('AI review judgments table', table);
}

/** The advisory review an agent attached with `review --ingest` (D233): one row per finding, then one per judgment, never counted in the verdict. */
function itemsPanel(review: Review): string {
  const judgments = reviewJudgmentsTable(review.judgments ?? []);
  const by = [review.reviewer.model, review.reviewer.harness].filter((x): x is string => x !== undefined);
  const who = by.length === 0 ? 'Reviewer not named' : `Reviewed by ${by.map(e).join(' in ')}`;
  const intro = `<p class="muted">Advisory only; never gating.</p><p class="muted">${who}, attached ${e(review.ingestedAt)}.</p>`;
  if (review.findings.length === 0) {
    // a judge-only attach (D236) holds no findings because the routes were not reviewed, not because the reviewer found nothing
    const none = (review.judgments ?? []).length > 0 ? 'No page findings are attached; the verdicts on the invariants follow.' : 'The reviewer found nothing to report.';
    return panel('AI review (advisory)', `${intro}<p>${none}</p>${judgments}`, { hint: COPY.hint.reviewItems });
  }
  // The page lets any word break anywhere (`overflow-wrap:anywhere`), which also shrinks a column's minimum width to one
  // letter, so a table that must fit 1100 px broke words one or two letters per line (field test at 1280 px). Route and
  // kind are short and never wrap (`.nowrap`, header cells too); title, detail and evidence get a minimum width and break
  // only at a space (`.review-text`), or inside a word only when one word is longer than the cell (a long URL). The kind cell
  // says the importance and the confidence in words, on the review's own scale: a level chip is for the code checks.
  const rows = review.findings
    .map((f) => {
      const kind = `${e(f.category)} · ${e(f.severity)} · ${e(f.confidence)} conf · ${f.viewport === undefined ? 'all widths' : `${e(f.viewport)} px`}`;
      return `<tr data-ai-item="finding"><td class="nowrap"><code>${e(f.route)}</code></td><td class="nowrap">${kind}</td><td class="review-text">${e(f.title)}</td><td class="review-text">${e(f.detail)}${f.suggestion === undefined ? '' : `<p>Suggestion: ${e(f.suggestion)}</p>`}</td><td class="review-text">${e(f.evidence)}</td></tr>`;
    })
    .join('');
  const table = `<table><caption>${e(review.findings.length)} ${review.findings.length === 1 ? 'finding' : 'findings'} from a review of the pages (the code checks' findings are above)</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Detail</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('AI review (advisory)', `${intro}${scrollTable('AI review table', table)}${judgments}`, { hint: COPY.hint.reviewItems });
}

/** The CLI judge's verdicts, one row each. */
function judgmentsSection(judgments: Report['judgments']): string {
  const rows = judgments
    .map((j) => `<tr><td><code>${e(j.route)}</code></td><td>${e(j.invariant)}</td><td>${e(j.verdict)}</td><td>${e(j.reason)}</td><td>${evidenceLinks(j.evidence)}</td></tr>`)
    .join('');
  return panel(
    'Judgments',
    `<p class="muted">Advisory only; never gating.</p>${scrollTable('Judgments table', `<table><caption>Invariant judgments</caption><thead><tr><th scope="col">Route</th><th scope="col">Invariant</th><th scope="col">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`)}`,
    { hint: COPY.hint.judgments },
  );
}

/** A drafted spec is linked only when its file is a plain path inside the run folder; any other path is named as text. A draft is a skeleton or the work of a model, and says which. */
function draftsSection(drafts: NonNullable<Report['drafts']>): string {
  const items = drafts
    .map((d) => `<li><code>${e(d.route)}</code>: ${isRunPath(d.file) ? `<a href="${relativeHref(d.file)}">${e(d.file)}</a>` : e(d.file)} <span class="muted">(${e(d.drafted)})</span></li>`)
    .join('');
  return `<div data-part="drafts">${panel('Drafts', `<ul>${items}</ul>`, { hint: COPY.hint.drafts })}</div>`;
}

/** Review: what happened, what it covered, the CLI judge's Judgments, the AI review's items, then the drafts written for new routes. */
export function renderReview(ctx: PageCtx): string {
  const { report } = ctx;
  const state = reviewState(report);
  const parts: string[] = [statePanel(report)];
  if (report.review && (state === 'ran' || state === 'ran-empty')) parts.push(coveragePanel(report.review));
  if (report.judgments.length > 0) parts.push(judgmentsSection(report.judgments));
  if (report.review) parts.push(itemsPanel(report.review));
  if (report.drafts && report.drafts.length > 0) parts.push(draftsSection(report.drafts));
  return parts.filter((part) => part !== '').join('\n');
}
