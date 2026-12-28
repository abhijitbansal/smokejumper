/**
 * The user's instructions (D595) and the usability ideas (D596) in `summary.md`: two closed blocks under the AI review line,
 * so that they take no room until asked for. Every word of them is escaped, the user's and the model's alike.
 */
import type { Report, StoredReviewInstruction } from '@smokejumper/core';
import { visible } from './html/shown';
import { escapeMarkdown, oneLine } from './markdown-text';

const RESULT: Record<StoredReviewInstruction['result'], { label: string; counted: string }> = {
  broken: { label: 'Broken', counted: 'broken' },
  unsure: { label: 'Could not be judged', counted: 'could not be judged' },
  holds: { label: 'Holds', counted: 'holds' },
  unanswered: { label: 'Not checked', counted: 'not checked' },
};
const ORDER = ['broken', 'holds', 'unsure', 'unanswered'] as const;
/** The listed ones: what asks for a look comes first, since a long list is cut. */
const URGENCY: Record<StoredReviewInstruction['result'], number> = { broken: 0, unanswered: 1, unsure: 2, holds: 3 };
/** The block is kept whole with the review line, so it stays small enough for a pull request comment. */
const LISTED = 20;
const NAMED = 3;

const text = (value: string): string => escapeMarkdown(visible(oneLine(value)));
/** The empty lines let the list inside be read as Markdown. */
const closed = (summary: string, items: readonly string[]): string[] => ['', `<details><summary>${summary}</summary>`, '', ...items, '', '</details>'];

function instructionBlock(review: NonNullable<Report['review']>): string[] {
  const list = review.instructions ?? [];
  if (list.length === 0) return [];
  const counts = ORDER.flatMap((result) => {
    const n = list.filter((i) => i.result === result).length;
    return n === 0 ? [] : [`${n} ${RESULT[result].counted}`];
  });
  const items = [...list].sort((a, b) => URGENCY[a.result] - URGENCY[b.result]).slice(0, LISTED).map((i) => {
    const where = i.route === undefined ? '' : ` (only ${text(i.route)})`;
    const by = review.findings.filter((f) => f.instruction === i.id).map((f) => `${text(f.title)} (${text(f.route)})`);
    const more = by.length > NAMED ? ` and ${by.length - NAMED} more` : '';
    return `- **${RESULT[i.result].label}**: “${text(i.text)}”${where}${by.length === 0 ? '' : `: ${by.slice(0, NAMED).join(', ')}${more}`}`;
  });
  if (list.length > LISTED) items.push(`- and ${list.length - LISTED} more in report.json`);
  return closed(`Your instructions: ${counts.join(', ')}`, items);
}

export function ownMarkdown(report: Report): string[] {
  const { review } = report;
  if (review === undefined) return [];
  const ideas = (review.ideas ?? []).map((idea) => `- ${text(idea.title)} (${text(idea.page)}): ${text(idea.suggestion)}`);
  return [...instructionBlock(review), ...(ideas.length === 0 ? [] : closed(`Usability ideas (${ideas.length}), not problems`, ideas))];
}
