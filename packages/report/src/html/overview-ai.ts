/**
 * The strongest suggestions of the AI review, at the fix list (D448): under it, or before it when nothing must be fixed
 * (`aiLeads`). At most three, `high` before `medium`, a sure one before an unsure one, else in the review's order. A model wrote every word of them, so each is marked AI, the heading says
 * advisory, and none has a level chip (Fable F27). `low` suggestions stay on the Review tab.
 */
import type { ReviewFinding } from '@smokejumper/core';
import { levelOf } from '../classify';
import { cutText, escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { panel } from './parts';
import { instructionLine } from './review-own';

const SHOWN = 3;
/** The most characters of the title and of the route of a suggestion. */
const LINE_MAX = 80;
/** The most characters of what the visitor loses. */
const LOSS_MAX = 200;
const RANK: Record<ReviewFinding['severity'], number> = { high: 0, medium: 1, low: 2 };

/**
 * What the visitor loses, one line, when the finding says it. The field is newer than the report's type, so it is read from
 * the object as whatever it holds; anything but text with a word in it says nothing.
 */
export function lossLine(f: ReviewFinding): string {
  const { loss } = f as { loss?: unknown };
  const text = typeof loss === 'string' ? loss.replace(/\s+/g, ' ').trim() : '';
  return text === '' ? '' : `<p data-field="loss"><b>${e(COPY.review.loss)}</b> ${e(cutText(text, LOSS_MAX))}</p>`;
}

const itemOf = (review: NonNullable<PageCtx['report']['review']>) => (f: ReviewFinding): string =>
  `<li data-ai-item="finding"><p class="muted"><b>${e(COPY.ai.badge)}</b> · ${e(COPY.overview.aiSuggestMark(f.severity, f.confidence))}</p><h3><a href="#review">${e(cutText(f.title, LINE_MAX))}</a></h3>${lossLine(f)}${instructionLine(review, f)}<p class="where"><code>${e(cutText(f.route, LINE_MAX))}</code></p></li>`;

const reviewOf = (ctx: PageCtx): ReviewFinding[] => ctx.report.review?.findings ?? [];

/** What may stand before the Should fix suggestions: a high one, or a medium one that the model is sure of. */
const isStrongest = (f: ReviewFinding): boolean => f.severity === 'high' || (f.severity === 'medium' && f.confidence === 'high');

/**
 * Whether the block stands before the fix list: nothing must be fixed, so that list holds Should fix suggestions, and the
 * review has a suggestion stronger than those. With something to fix, or nothing suggested by the run, it stands under it.
 */
export function aiLeads(ctx: PageCtx): boolean {
  const levels = ctx.groups.map(levelOf);
  return !levels.includes('must') && levels.includes('should') && reviewOf(ctx).some(isStrongest);
}

export function aiSuggestions(ctx: PageCtx): string {
  const said = reviewOf(ctx).filter(aiLeads(ctx) ? isStrongest : (f) => f.severity !== 'low');
  const { review } = ctx.report;
  if (review === undefined || said.length === 0) return '';
  // a stable sort: two suggestions of equal strength keep the order of the review
  const shown = said.sort((a, b) => RANK[a.severity] - RANK[b.severity] || RANK[a.confidence] - RANK[b.confidence]).slice(0, SHOWN);
  const list = `<ol class="fixes">${shown.map(itemOf(review)).join('')}</ol>`;
  return `<div data-part="ai-findings">${panel(COPY.overview.aiSuggestTitle, list, { hint: COPY.hint.aiSuggest })}</div>`;
}
