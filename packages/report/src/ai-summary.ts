/**
 * The summary the reviewing agent wrote (D541): what each bullet rests on, and its lines for Markdown and the terminal. A
 * model wrote the words, so each bullet carries the levels and the number of its findings, counted here from the report.
 */
import { MAX_SUMMARY_BULLETS, MAX_SUMMARY_TEXT, type Report, type ReviewFinding, type StoredReviewKnown, type StoredReviewSummary } from '@smokejumper/core';
import { levelOf } from './classify';
import { cutText } from './escape';
import { COPY } from './html/copy';
import { titleFor } from './html/fix-cards';
import { groupFindings, type FindingGroup } from './groups';
import { visible } from './html/shown';
import { escapeMarkdown, oneLine } from './markdown-text';

/** They enclose the summary in the page and in Markdown, so that a reader of the files can take it out (`bench`). */
export const SUMMARY_START = '<!-- smokejumper:summary:start -->';
export const SUMMARY_END = '<!-- smokejumper:summary:end -->';

export const SUMMARY_TITLE = 'AI summary (advisory)';
/** Begins what stands beside the bullets for the failing problems that none of them names (D591). */
export const UNSAID = 'Also fails the run, not in this summary:';
/** The most of them that are named; the rest are counted. */
export const UNSAID_NAMED = 3;

/** Begins the titles of the faults of an earlier review that a bullet names. */
export const EARLIER = 'reported by an earlier review:';
/** The most of them that are named, and the most characters of one. */
const EARLIER_NAMED = 3;
const EARLIER_NAME_MAX = 60;

/** What the bullets are read from: a report, or what an ingest is about to store in one. */
export interface Summed {
  findings: Report['findings'];
  review?: { summary?: StoredReviewSummary[] | undefined; findings?: readonly ReviewFinding[] | undefined; known?: readonly StoredReviewKnown[] | undefined } | undefined;
}

export interface SummaryBullet {
  text: string;
  /** the cards of the report it names, without the ignored ones */
  cards: FindingGroup[];
  /** the findings of the AI review it names */
  reviewed: ReviewFinding[];
  /** the faults an earlier review reported that it names: listed in this report, and not gone */
  earlier: StoredReviewKnown[];
}

/**
 * The bullets with the findings each names. `report.json` is input: a name that leads nowhere is left out, and so is a bullet
 * that has none left, since nothing in the report would bear it out. More than an answer may hold is cut.
 */
export function summaryBullets(report: Summed, groups?: readonly FindingGroup[]): SummaryBullet[] {
  const { summary = [], findings = [], known = [] } = report.review ?? {};
  if (summary.length === 0) return [];
  const cards = (groups ?? groupFindings(report.findings)).filter((group) => levelOf(group) !== 'ignored');
  return summary
    .slice(0, MAX_SUMMARY_BULLETS)
    .map(({ text, findings: ids, review, known: places }) => ({
      text: cutText(visible(text), MAX_SUMMARY_TEXT),
      cards: cards.filter((card) => card.members.some((m) => ids.includes(m.id))),
      reviewed: [...new Set(review)].flatMap((at) => findings[at] ?? []),
      earlier: [...new Set(places)].flatMap((at) => known[at] ?? []).filter((k) => k.gone !== true),
    }))
    .filter((bullet) => bullet.cards.length + bullet.reviewed.length + bullet.earlier.length > 0);
}

/** The titles of the faults of an earlier review that are named, each cut and written by `name`, then how many more. */
export function earlierNames({ earlier }: SummaryBullet, name: (title: string) => string): string {
  const rest = earlier.length - EARLIER_NAMED;
  const titles = earlier.slice(0, EARLIER_NAMED).map((k) => name(cutText(visible(k.title), EARLIER_NAME_MAX))).join(', ');
  return `${titles}${rest > 0 ? ` ${COPY.overview.andMore(rest)}` : ''}`;
}

/** All that stands behind a bullet in a line of text: the levels, and the titles of an earlier review through `title`. */
function behind(bullet: SummaryBullet, title: (title: string) => string): string {
  const earlier = bullet.earlier.length === 0 ? '' : `${EARLIER} ${earlierNames(bullet, (text) => `“${title(oneLine(text))}”`)}`;
  return [restsOn(bullet), earlier].filter((part) => part !== '').join('; ');
}

/** `2 must fix, 1 AI suggestion`: what a bullet rests on, in the words of the levels. */
export function restsOn({ cards, reviewed }: SummaryBullet): string {
  // the verdict over the summary counts a page that did not load apart from the problems
  const unchecked = cards.filter((card) => card.gating && card.first.source === 'page');
  const of = (level: string): number => cards.filter((card) => !unchecked.includes(card) && levelOf(card) === level).length;
  const counts: Array<[number, string]> = [
    [of('must'), 'must fix'],
    [of('should'), 'should fix'],
    [of('look'), 'worth a look'],
    [unchecked.length, unchecked.length === 1 ? 'page not checked' : 'pages not checked'],
    [reviewed.length, reviewed.length === 1 ? 'AI suggestion' : 'AI suggestions'],
  ];
  return counts.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`).join(', ');
}

/** The cards that fail the run and that no bullet names: a summary is read as what matters. None without a summary. */
export function unsaidFailures(bullets: readonly SummaryBullet[], groups: readonly FindingGroup[]): FindingGroup[] {
  if (bullets.length === 0) return [];
  const named = new Set(bullets.flatMap((bullet) => bullet.cards));
  return groups.filter((card) => card.gating && levelOf(card) !== 'ignored' && !named.has(card));
}

function unsaidText(cards: readonly FindingGroup[], name: (card: FindingGroup) => string): string {
  const rest = cards.length - UNSAID_NAMED;
  return `${UNSAID} ${cards.slice(0, UNSAID_NAMED).map(name).join('; ')}${rest > 0 ? ` ${COPY.overview.andMore(rest)}` : ''}`;
}

/** The line for the terminal, with the id of each, so that a reviewer can name it; undefined when every failing problem is named. */
export function unsaidLine(report: Summed): string | undefined {
  const groups = groupFindings(report.findings);
  const cards = unsaidFailures(summaryBullets(report, groups), groups);
  return cards.length === 0 ? undefined : unsaidText(cards, (card) => `${oneLine(titleFor(card))} (${card.first.id})`);
}

/** The bullets as plain lines, each with what it rests on. The caller cleans them for the place it writes to. */
export const summaryLines = (report: Report): string[] => summaryBullets(report).map((b) => `${oneLine(b.text)} (${behind(b, (title) => title)})`);

/** A sign that starts a heading or a list where a bullet begins is shown as typed. */
const asText = (line: string): string => line.trim().replace(/^([#+=-])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2');

/** The summary as Markdown lines between its markers; none when there is nothing to show. */
export function summaryMarkdown(report: Report): string[] {
  const groups = groupFindings(report.findings);
  const bullets = summaryBullets(report, groups);
  if (bullets.length === 0) return [];
  const cards = unsaidFailures(bullets, groups);
  const unsaid = cards.length === 0 ? [] : [`${unsaidText(cards, (card) => escapeMarkdown(oneLine(titleFor(card))))}.`, ''];
  // the empty line before the end marker ends the list: without it the marker would be part of the last bullet
  return [SUMMARY_START, `**${SUMMARY_TITLE}**`, '', ...bullets.map((b) => `- ${asText(escapeMarkdown(oneLine(b.text)))} (${behind(b, escapeMarkdown)})`), '', ...unsaid, SUMMARY_END];
}
