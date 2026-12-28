/**
 * The two parts of an AI review that are not findings: the user's own instructions and what came of each (D595), and the
 * usability ideas (D596). The words of an instruction are the user's, shown as written; what came of it, and every word of an
 * idea, is a model's, and is marked AI. None of it is counted anywhere.
 */
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { COPY } from './copy';
import { panel } from './parts';

type Review = NonNullable<Report['review']>;

const badge = `<b>${e(COPY.ai.badge)}</b>`;

/** The instruction a finding rests on, in the user's words; empty for a finding that names none the review holds. */
export function instructionLine(review: Review, finding: { instruction?: string | undefined }): string {
  const own = review.instructions?.find((i) => i.id === finding.instruction);
  return own === undefined ? '' : `<p data-field="instruction"><b>${e(COPY.own.beside)}</b> “${e(own.text)}”</p>`;
}

/** The text of a verdict: a verdict on an instruction of the user says whose words it judged. */
export const judgedText = (judgment: { invariant: string; instruction?: string | undefined }): string =>
  judgment.instruction === undefined ? judgment.invariant : `${COPY.own.beside} “${judgment.invariant}”`;

/** Every instruction with what became of it, so that one nobody looked at is never read as passed. */
export function instructionsPanel(review: Review): string {
  const list = review.instructions ?? [];
  if (list.length === 0) return '';
  const items = list.map((i) => {
    const where = i.route === undefined ? '' : `<p class="muted">${e(COPY.own.only)} <code>${e(i.route)}</code></p>`;
    const note = i.note === undefined ? '' : `<p class="muted review-text">${e(i.note)}</p>`;
    return `<li data-ai-item="instruction" data-result="${i.result}"><p>${badge} <strong>${e(COPY.own.result[i.result])}</strong></p><p class="review-text">“${e(i.text)}”</p>${where}${note}</li>`;
  });
  const body = `<p class="muted">${e(COPY.own.intro)}</p><ul class="own">${items.join('')}</ul>`;
  return `<div data-part="instructions">${panel(COPY.own.title, body, { hint: COPY.hint.reviewInstructions })}</div>`;
}

/** The usability ideas in a section of their own; a review whose answer had an empty list says that there is none. */
export function ideasPanel(review: Review): string {
  if (review.ideas === undefined) return '';
  const items = review.ideas.map(
    (idea) =>
      `<li data-ai-item="idea"><p>${badge} <strong class="review-text">${e(idea.title)}</strong></p><p class="muted"><code>${e(idea.page)}</code></p>` +
      `<p class="review-text"><b>${e(COPY.own.onPage)}</b> ${e(idea.evidence)}</p><p class="review-text"><b>${e(COPY.own.change)}</b> ${e(idea.suggestion)}</p></li>`,
  );
  const body = items.length === 0 ? `<p>${e(COPY.own.noIdeas)}</p>` : `<p class="muted">${e(COPY.own.ideasIntro)}</p><ul class="own">${items.join('')}</ul>`;
  return `<div data-part="ideas">${panel(COPY.own.ideasTitle, body, { hint: COPY.hint.reviewIdeas })}</div>`;
}

/** The one quiet line of the Overview; empty when there is no idea. */
export function ideasLine(report: Report): string {
  const count = report.review?.ideas?.length ?? 0;
  return count === 0 ? '' : `<p class="muted" data-part="ideas-line"><a href="#review">${e(COPY.own.ideasCount(count))}</a>${e(COPY.own.notProblems)}</p>`;
}
