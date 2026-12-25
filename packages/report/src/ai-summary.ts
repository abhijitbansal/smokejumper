/**
 * The summary the reviewing agent wrote (D541): what each bullet rests on, and its lines for Markdown and the terminal. A
 * model wrote the words, so each bullet carries the levels and the number of its findings, counted here from the report.
 */
import type { Report, ReviewFinding } from '@smokejumper/core';
import { levelOf } from './classify';
import { groupFindings, type FindingGroup } from './groups';
import { visible } from './html/shown';
import { escapeMarkdown, oneLine } from './markdown-text';

/** They enclose the summary in the page and in Markdown, so that a reader of the files can take it out (`bench`). */
export const SUMMARY_START = '<!-- smokejumper:summary:start -->';
export const SUMMARY_END = '<!-- smokejumper:summary:end -->';

export const SUMMARY_TITLE = 'AI summary (advisory)';

export interface SummaryBullet {
  text: string;
  /** the cards of the report it names, without the ignored ones */
  cards: FindingGroup[];
  /** the findings of the AI review it names */
  reviewed: ReviewFinding[];
}

/**
 * The bullets with the findings each names. `report.json` is input: a name that leads nowhere is left out, and so is a bullet
 * that has none left, since nothing in the report would bear it out.
 */
export function summaryBullets(report: Report, groups?: readonly FindingGroup[]): SummaryBullet[] {
  const { summary = [], findings = [] } = report.review ?? {};
  if (summary.length === 0) return [];
  const cards = (groups ?? groupFindings(report.findings)).filter((group) => levelOf(group) !== 'ignored');
  return summary
    .map(({ text, findings: ids, review }) => ({
      text,
      cards: cards.filter((card) => card.members.some((m) => ids.includes(m.id))),
      reviewed: [...new Set(review)].flatMap((at) => findings[at] ?? []),
    }))
    .filter((bullet) => bullet.cards.length + bullet.reviewed.length > 0);
}

/** `2 must fix, 1 AI suggestion`: what a bullet rests on, in the words of the levels. */
export function restsOn({ cards, reviewed }: SummaryBullet): string {
  const of = (level: string): number => cards.filter((card) => levelOf(card) === level).length;
  const counts: Array<[number, string]> = [
    [of('must'), 'must fix'],
    [of('should'), 'should fix'],
    [of('look'), 'worth a look'],
    [reviewed.length, reviewed.length === 1 ? 'AI suggestion' : 'AI suggestions'],
  ];
  return counts.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`).join(', ');
}

/** The bullets as plain lines, each with what it rests on. The caller cleans them for the place it writes to. */
export const summaryLines = (report: Report): string[] => summaryBullets(report).map((b) => `${oneLine(b.text)} (${restsOn(b)})`);

/** The summary as Markdown lines between its markers; none when there is nothing to show. */
export function summaryMarkdown(report: Report): string[] {
  const bullets = summaryBullets(report);
  if (bullets.length === 0) return [];
  // the empty line before the end marker ends the list: without it the marker would be part of the last bullet
  return [SUMMARY_START, `**${SUMMARY_TITLE}**`, '', ...bullets.map((b) => `- ${escapeMarkdown(visible(oneLine(b.text)))} (${restsOn(b)})`), '', SUMMARY_END];
}
