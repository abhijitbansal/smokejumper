/**
 * The Review tab: first what happened (one sentence per state of `reviewState`, with who runs it and what it looks at), then what
 * the AI was offered and what it says it reviewed, the CLI judge's Judgments, the review's own items, and the drafts written for new
 * routes. Every item the AI wrote has `data-ai-item` and its own words for importance and confidence, never a level chip (Fable F27).
 */
import type { Report, StoredReviewFinding } from '@smokejumper/core';
import { reviewState, type ReviewState } from '../classify';
import { escapeHtml as e, relativeHref } from '../escape';
import { coverageFacts } from '../review-coverage';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { lossLine } from './overview-ai';
import { evidenceLinks, isRunPath, panel, scrollTable } from './parts';
import { ideasPanel, instructionLine, instructionsPanel, judgedText } from './review-own';
import { pagePicturesByName, reviewPictures } from './review-picture';

type Review = NonNullable<Report['review']>;
type Coverage = NonNullable<Review['coverage']>;

/** The sentence of each state; `reason` is what `review --not-run` stored, when it stored one. */
function sentenceOf(state: ReviewState, report: Report): string {
  const reason = report.reviewStatus?.reason;
  switch (state) {
    case 'ran':
      return COPY.review.ran(report.review?.findings.length ?? 0);
    case 'ran-empty':
      return (report.review?.known?.length ?? 0) > 0 ? COPY.review.ranNothingNew : COPY.review.ranEmpty;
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
  const economy = report.review?.level === 'economy' ? `<p class="muted">${e(COPY.review.economy)}</p>` : '';
  const how = [COPY.review.who, COPY.review.looks, COPY.review.difference].map((line) => `<li>${e(line)}</li>`).join('');
  const body = `<div data-part="review" data-state="${state}"${reason === undefined ? '' : ` data-reason="${reason}"`}><p><strong>${e(sentenceOf(state, report))}</strong></p>${recorded}${reviewer}${economy}<ul class="how">${how}</ul></div>`;
  return panel(COPY.review.title, body, { hint: COPY.hint.reviewStatus });
}

/** One line of the coverage: the label says whose word it is, then what it counts. */
const coverageItem = (kind: string, label: string | null, text: string): string => `<li data-coverage="${kind}">${label === null ? '' : `<b>${e(label)}</b> `}${text}</li>`;

/** What the pack offered and what the reviewer says it reviewed are two facts, each on its own line; the reviewer's is its own word. */
function coverageLines(c: Coverage, stored: NonNullable<Review['storedAnswers']>): string[] {
  const facts = coverageFacts(c);
  const widths = c.widths.length > 0 ? ` ${e(COPY.review.atWidths(c.widths))}` : '';
  const lines = [coverageItem('offered', COPY.ai.inPack, `${e(COPY.review.routes(facts.offeredRoutes, facts.offeredUrls))}${widths}`)];
  if (facts.reviewedRoutes !== null && facts.reviewedUrls !== null) {
    const note = facts.unreported.length === 0 ? '' : ` <span class="muted">${e(COPY.review.notReported(facts.unreported))}</span>`;
    lines.push(coverageItem('reviewed', COPY.ai.reviewed, `${e(COPY.review.routes(facts.reviewedRoutes, facts.reviewedUrls))}${note}`));
  }
  if (c.leftOut.length + c.leftOutMore > 0) lines.push(coverageItem('left-out', null, e(COPY.review.leftOut(c.leftOut, c.leftOutMore))));
  if (c.unchanged !== undefined && c.unchanged.length > 0) lines.push(coverageItem('unchanged', null, e(COPY.review.unchanged(c.unchanged))));
  if (c.notReviewable.length > 0) lines.push(coverageItem('not-reviewable', null, e(COPY.review.notReviewable(c.notReviewable))));
  if (stored.length > 0) lines.push(coverageItem('stored-answers', null, e(COPY.review.storedAnswers(stored.length, [...new Set(stored.map(({ run }) => run))]))));
  return lines;
}

/** The coverage of a review of pages; a review with none stored says so (Fable F51), and a judge-only review has none to say. */
function coveragePanel(review: Review): string {
  const body = review.coverage === undefined ? `<p>${e(COPY.ai.noCoverage)}</p>` : `<p class="muted">${e(COPY.review.coverageHint)}</p><ul class="cov">${coverageLines(review.coverage, review.storedAnswers ?? []).join('')}</ul>`;
  return panel(COPY.review.coverageTitle, `<div data-part="coverage">${body}</div>`, { hint: COPY.hint.reviewCoverage });
}

const ROLES: Record<string, string> = { table: 'table', thead: 'rowgroup', tbody: 'rowgroup', tr: 'row', th: 'columnheader', td: 'cell' };

/**
 * A table of this tab, which a phone shows as one block per row (`.stack` in css.ts). That style changes how rows and cells
 * are laid out, which can take their meaning from a screen reader, so every part also says its role. Its text is escaped, so
 * each `<` here starts one of the page's own tags.
 */
function stackTable(kind: 'stack-findings' | 'stack-verdicts', label: string, inner: string): string {
  const table = `<table class="stack ${kind}">${inner}</table>`;
  return scrollTable(label, table.replace(/<(table|thead|tbody|tr|th|td)\b([^>]*)>/g, (_, tag: string, rest: string) => `<${tag}${rest} role="${ROLES[tag]}">`));
}

/**
 * The agent's verdicts on invariants no model judged (D236): one row per verdict, in the same cell classes as the findings
 * table (route and verdict never wrap, the texts break only at spaces). Apart from the CLI judge's own Judgments section.
 */
function reviewJudgmentsTable(judgments: readonly NonNullable<Review['judgments']>[number][]): string {
  if (judgments.length === 0) return '';
  const rows = judgments
    .map((j) => `<tr data-ai-item="verdict"><td class="nowrap"><code>${e(j.route)}</code></td><td class="review-text">${e(judgedText(j))}</td><td class="nowrap">${e(j.verdict)}</td><td class="review-text">${e(j.reason)}</td><td class="review-text">${j.evidence === undefined ? '' : e(j.evidence)}</td></tr>`)
    .join('');
  const inner = `<caption>${e(judgments.length)} ${judgments.length === 1 ? 'verdict' : 'verdicts'} on invariants, judged by the reviewer</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col">Invariant</th><th scope="col" class="nowrap">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody>`;
  return stackTable('stack-verdicts', 'AI review judgments table', inner);
}

const widthOf = ({ viewport }: StoredReviewFinding): string => (viewport === undefined ? 'all widths' : `${e(viewport)} px`);

/**
 * One row per finding, with a caption that counts the rows; `item` marks each row as something the AI wrote.
 *
 * The page lets any word break anywhere (`overflow-wrap:anywhere`), which also shrinks a column's minimum width to one
 * letter, so a table that must fit 1100 px broke words one or two letters per line (field test at 1280 px). Route and
 * kind are short and never wrap (`.nowrap`, header cells too); title, detail and evidence get a minimum width and break
 * only at a space (`.review-text`), or inside a word only when one word is longer than the cell (a long URL). The kind cell
 * says the importance and the confidence in words, on the review's own scale: a level chip is for the code checks.
 */
function findingsTable(review: Review, findings: Review['findings'], caption: string, label: string, item: string, pictures: (f: StoredReviewFinding) => string): string {
  const rows = findings
    .map((f) => {
      if (f.small !== undefined) return smallRow(f, f.small, item, pictures);
      const kind = `${e(f.category)} · ${e(f.severity)} · ${e(f.confidence)} conf · ${widthOf(f)}`;
      // a phone's block reads the suggestion after the evidence, so it stands in that cell too: one of the two shows at a time
      const suggestion = (at: 'wide' | 'narrow'): string => (f.suggestion === undefined ? '' : `<p class="stack-${at}">Suggestion: ${e(f.suggestion)}</p>`);
      return `<tr${item}><td class="nowrap"><code>${e(f.route)}</code></td><td class="nowrap">${kind}</td><td class="review-text">${e(f.title)}</td><td class="review-text">${e(f.detail)}${lossLine(f)}${instructionLine(review, f)}${suggestion('wide')}</td><td class="review-text">${e(f.evidence)}${suggestion('narrow')}</td></tr>${pictureRow(pictures(f))}`;
    })
    .join('');
  const inner = `<caption>${e(caption)}</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Detail</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody>`;
  return stackTable('stack-findings', label, inner);
}

/** What a line of several small findings holds: each with its page and width, in the words it was found with (D650), and its pictures. */
const smallList = (small: readonly StoredReviewFinding[], pictures: (f: StoredReviewFinding) => string): string =>
  `<ul class="points">${small.map((f) => `<li><code>${e(f.route)}</code> <b>${e(f.title)}</b> ${e(f.detail)}${lossLine(f)}${f.suggestion === undefined ? '' : `<p>Suggestion: ${e(f.suggestion)}</p>`}<p class="muted">${widthOf(f)}: ${e(f.evidence)}</p>${pictures(f)}</li>`).join('')}</ul>`;

/** The pictures of a finding, in a row of their own under its row: a cell of the table is too narrow to see one. */
const pictureRow = (pictures: string): string => (pictures === '' ? '' : `<tr class="pics"><td colspan="5">${pictures}</td></tr>`);

/** Such a line: what it holds stands under it over the whole width, so that each point has its pictures beside its words. */
const smallRow = (f: StoredReviewFinding, small: readonly StoredReviewFinding[], item: string, pictures: (f: StoredReviewFinding) => string): string =>
  `<tr${item}><td class="nowrap"><code>${e(f.route)}</code></td><td class="nowrap">${e(f.category)} · ${e(f.severity)} · ${e(f.confidence)} conf</td><td class="review-text" colspan="3">${e(f.title)}</td></tr>${pictureRow(smallList(small, pictures))}`;

/** What draws the pictures of each finding of this report. */
function picturesFrom(report: Report): (f: StoredReviewFinding) => string {
  const byName = pagePicturesByName(report);
  return (f) => reviewPictures(f, report, byName);
}

const AI_ROW = ' data-ai-item="finding"';
const isSmall = (f: Review['findings'][number]): boolean => f.severity === 'low';
const countWords = (n: number): string => `${n} ${n === 1 ? 'finding' : 'findings'}`;

/**
 * The `low` findings under one closed line, so the stronger ones lead. A closed fold does not print, so a second, open copy
 * is for print (as the run setup has); it marks no row, so nothing counts a finding twice, and it has no pictures.
 */
function smallThings(review: Review, pictures: (f: StoredReviewFinding) => string): string {
  const small = review.findings.filter(isSmall);
  if (small.length === 0) return '';
  const heading = e(COPY.review.smallThings(small.length));
  const table = (item: string): string => findingsTable(review, small, `${countWords(small.length)} of low importance`, 'AI review small things table', item, item === '' ? () => '' : pictures);
  return `<details class="small-things" data-part="small-things"><summary>${heading}</summary>${table(AI_ROW)}</details>
<div class="small-print" data-part="small-things-print"><h3>${heading}</h3>${table('')}</div>`;
}

/** The advisory review an agent attached with `review --ingest` (D233): one row per finding, then one per judgment, never counted in the verdict. */
function itemsPanel(review: Review, pictures: (f: StoredReviewFinding) => string): string {
  const judgments = reviewJudgmentsTable(review.judgments ?? []);
  const by = [review.reviewer.model, review.reviewer.harness].filter((x): x is string => x !== undefined);
  const who = by.length === 0 ? 'Reviewer not named' : `Reviewed by ${by.map(e).join(' in ')}`;
  const intro = `<p class="muted">Advisory only; never gating.</p><p class="muted">${who}, attached ${e(review.ingestedAt)}.</p>`;
  if (review.findings.length === 0) {
    // a judge-only attach (D236) holds no findings because the routes were not reviewed, not because the reviewer found nothing
    const nothing = (review.known ?? []).length > 0 ? 'The reviewer found nothing new to report.' : 'The reviewer found nothing to report.';
    const none = (review.judgments ?? []).length > 0 ? 'No page findings are attached; the verdicts on the invariants follow.' : nothing;
    return panel('AI review (advisory)', `${intro}<p>${none}</p>${judgments}`, { hint: COPY.hint.reviewItems });
  }
  const strong = review.findings.filter((f) => !isSmall(f));
  const table = strong.length === 0
    ? `<p>${e(COPY.review.onlySmall)}</p>`
    : findingsTable(review, strong, `${countWords(strong.length)} from a review of the pages (the code checks' findings are above)`, 'AI review table', AI_ROW, pictures);
  return panel('AI review (advisory)', `${intro}${table}${judgments}`, { hint: COPY.hint.reviewItems });
}

/**
 * Items under one closed line, with a second, open copy for print as `smallThings` has. No row is marked as an item of the
 * AI: what an earlier review reported counts in nothing of this run.
 */
function foldedList(part: string, heading: string, items: readonly string[]): string {
  if (items.length === 0) return '';
  const list = `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
  return `<details class="small-things" data-part="${part}"><summary>${e(heading)}</summary>${list}</details>
<div class="small-print" data-part="${part}-print"><h3>${e(heading)}</h3>${list}</div>`;
}

/** What an earlier run's review reported on these pages: what this review did not check again, and what it says is gone. */
function knownSection(review: Review): string {
  const items = (gone: boolean): string[] =>
    (review.known ?? [])
      .filter((k) => (k.gone ?? false) === gone)
      .map((k) => `<b class="review-text">${e(k.title)}</b><br><span class="muted"><code>${e(k.route)}</code> · ${e(k.category)} · ${e(k.severity)} · ${e(COPY.review.knownRun(k.run))}</span>`);
  const unchecked = items(false);
  const gone = items(true);
  return foldedList('known', COPY.review.known(unchecked.length), unchecked) + foldedList('known-gone', COPY.review.gone(gone.length), gone);
}

/** The CLI judge's verdicts, one row each. */
function judgmentsSection(judgments: Report['judgments']): string {
  const rows = judgments
    .map((j) => `<tr><td><code>${e(j.route)}</code></td><td>${e(judgedText(j))}</td><td>${e(j.verdict)}</td><td>${e(j.reason)}</td><td>${evidenceLinks(j.evidence)}</td></tr>`)
    .join('');
  return panel(
    'Judgments',
    `<p class="muted">Advisory only; never gating.</p>${stackTable('stack-verdicts', 'Judgments table', `<caption>Invariant judgments</caption><thead><tr><th scope="col">Route</th><th scope="col">Invariant</th><th scope="col">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody>`)}`,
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

/** Review: what happened, what it covered, the CLI judge's Judgments, the AI review's items, the drafts written for new routes, then the small things. */
export function renderReview(ctx: PageCtx): string {
  const { report } = ctx;
  const state = reviewState(report);
  const pictures = picturesFrom(report);
  const parts: string[] = [statePanel(report)];
  if (report.review && (state === 'ran' || state === 'ran-empty')) parts.push(coveragePanel(report.review));
  if (report.judgments.length > 0) parts.push(judgmentsSection(report.judgments));
  if (report.review) parts.push(instructionsPanel(report.review), itemsPanel(report.review, pictures), knownSection(report.review), ideasPanel(report.review));
  if (report.drafts && report.drafts.length > 0) parts.push(draftsSection(report.drafts));
  if (report.review) parts.push(smallThings(report.review, pictures));
  return parts.filter((part) => part !== '').join('\n');
}
