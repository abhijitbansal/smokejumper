/**
 * The AI findings of low importance (`severity: low`), under one closed line by page: they are true and worth doing one day, and
 * beside what costs a visitor something they are in the way. The Review tab says each in full.
 */
import type { StoredReviewFinding } from '@smokejumper/core';
import { cutText, cutWords, escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';

/** The most characters of the title, and of what to do. */
const TITLE_MAX = 80;
const TODO_MAX = 160;

const isEverywhere = (f: StoredReviewFinding): boolean => (f.alsoOn?.length ?? 0) > 0;

function itemOf(f: StoredReviewFinding): string {
  const todo = f.suggestion === undefined ? '' : `: ${e(cutWords(f.suggestion, TODO_MAX))}`;
  return `<li>${e(cutWords(f.title, TITLE_MAX))}${todo}</li>`;
}

const section = (heading: string, found: readonly StoredReviewFinding[]): string => (found.length === 0 ? '' : `<h3>${heading}</h3><ul>${found.map(itemOf).join('')}</ul>`);

/** Empty when the review has none. What stands on several pages comes first: one change mends them all. */
export function polishBlock(ctx: PageCtx): string {
  const small = (ctx.report.review?.findings ?? []).filter((f) => f.severity === 'low');
  if (small.length === 0) return '';
  const single = small.filter((f) => !isEverywhere(f));
  const routes = [...new Set(single.map((f) => f.route))];
  const pages = routes.map((route) => section(`<code>${e(cutText(route, TITLE_MAX))}</code>`, single.filter((f) => f.route === route)));
  const summary = `<summary><b>${e(COPY.overview.polishTitle)}</b> <span class="muted">${e(COPY.overview.polishCount(small.length))}</span></summary>`;
  const all = `<p class="more"><a href="#review">${e(COPY.overview.polishLink)}</a></p>`;
  return `<details data-part="polish">${summary}${section(e(COPY.overview.polishEverywhere), small.filter(isEverywhere))}${pages.join('')}${all}</details>`;
}
