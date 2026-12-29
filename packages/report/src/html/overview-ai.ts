/**
 * An AI finding as an item of the one list of fixes (`first-fixes.ts`). A model wrote every word of it, so it is marked AI, says
 * that it is a suggestion, and has no level chip (Fable F27).
 */
import type { Report, ReviewFinding, StoredReviewFinding } from '@smokejumper/core';
import { cutText, cutWords, escapeHtml as e } from '../escape';
import { COPY } from './copy';
import { instructionLine } from './review-own';
import { leadReviewPicture, pagePicturesByName } from './review-picture';

/** The most characters of the route of a suggestion, and of its title, which an answer keeps to 120. */
const LINE_MAX = 80;
const TITLE_MAX = 120;
/** The most characters of what the visitor loses. */
const LOSS_MAX = 200;
/** The most characters of what to do. */
const TODO_MAX = 240;

/**
 * What the visitor loses, one line, when the finding says it. The field is newer than the report's type, so it is read from
 * the object as whatever it holds; anything but text with a word in it says nothing.
 */
export function lossLine(f: ReviewFinding): string {
  const { loss } = f as { loss?: unknown };
  const text = typeof loss === 'string' ? loss.replace(/\s+/g, ' ').trim() : '';
  return text === '' ? '' : `<p data-field="loss"><b>${e(COPY.review.loss)}</b> ${e(cutWords(text, LOSS_MAX))}</p>`;
}

/** What to do: the finding's suggestion, or what it says when it gives none. */
export const todoOf = (f: ReviewFinding): string => cutWords(f.suggestion ?? f.detail, TODO_MAX);

function whereOf(f: StoredReviewFinding): string {
  const more = f.alsoOn?.length ?? 0;
  return `<p class="where"><code>${e(cutText(f.route, LINE_MAX))}</code>${more === 0 ? '' : ` <span class="muted">${e(COPY.overview.andMorePages(more))}</span>`}</p>`;
}

/** What draws the AI findings of this report as items of the list. */
export function aiItems(report: Report): (f: StoredReviewFinding) => string {
  const { review } = report;
  const byName = pagePicturesByName(report);
  return (f) => {
    const picture = leadReviewPicture(f, byName);
    const instruction = review === undefined ? '' : instructionLine(review, f);
    const said = `<div class="chips muted"><span><b>${e(COPY.ai.badge)}</b> · ${e(COPY.overview.aiSuggestMark(f.severity, f.confidence))}</span></div><h3><a href="#review">${e(cutWords(f.title, TITLE_MAX))}</a></h3>${whereOf(f)}${lossLine(f)}${instruction}<p class="todo">${e(todoOf(f))}</p>`;
    return `<li data-ai-item="finding"${picture === '' ? '' : ' class="pictured"'}><div>${said}</div>${picture}</li>`;
  };
}
