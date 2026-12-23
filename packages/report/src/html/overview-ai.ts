/**
 * The strongest suggestions of the AI review, under the fix list (D448): at most three, `high` before `medium`, a sure one
 * before an unsure one, else in the review's order. A model wrote every word of them, so each is marked AI, the heading says
 * advisory, and none has a level chip (Fable F27). `low` suggestions stay on the Review tab.
 */
import type { ReviewFinding } from '@smokejumper/core';
import { cutText, escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { panel } from './parts';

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

const itemOf = (f: ReviewFinding): string =>
  `<li data-ai-item="finding"><p class="muted"><b>${e(COPY.ai.badge)}</b> · ${e(COPY.overview.aiSuggestMark(f.severity, f.confidence))}</p><h3><a href="#review">${e(cutText(f.title, LINE_MAX))}</a></h3>${lossLine(f)}<p class="where"><code>${e(cutText(f.route, LINE_MAX))}</code></p></li>`;

export function aiSuggestions(ctx: PageCtx): string {
  const strong = (ctx.report.review?.findings ?? []).filter((f) => f.severity !== 'low');
  if (strong.length === 0) return '';
  // a stable sort: two suggestions of equal strength keep the order of the review
  const shown = strong.sort((a, b) => RANK[a.severity] - RANK[b.severity] || RANK[a.confidence] - RANK[b.confidence]).slice(0, SHOWN);
  const list = `<ol class="fixes">${shown.map(itemOf).join('')}</ol>`;
  return `<div data-part="ai-findings">${panel(COPY.overview.aiSuggestTitle, list, { hint: COPY.hint.aiSuggest })}</div>`;
}
