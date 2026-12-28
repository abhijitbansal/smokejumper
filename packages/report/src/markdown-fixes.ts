/**
 * "Fix these first" of `summary.md` and of the pull request comment, in the order of the page (`first-fixes.ts`). It stands between
 * markers of its own, outside the AI summary, because a review that is stored later adds what it found to the list.
 */
import { darkWords, type Report, type StoredReviewFinding } from '@smokejumper/core';
import { firstFixes, type FirstFix } from './first-fixes';
import { groupFindings, type FindingGroup } from './groups';
import { COPY, whatToDo } from './html/copy';
import { cardDetails } from './html/copy-a11y';
import { groupLevel, ruleOf, titleFor } from './html/fix-cards';
import { todoOf } from './html/overview-ai';
import { shownReport } from './html/shown';
import { thingOf } from './html/thing';
import { cutText } from './escape';
import { codeSpan, escapeMarkdown, oneLine } from './markdown-text';

export const FIXES_START = '<!-- smokejumper:fixes:start -->';
export const FIXES_END = '<!-- smokejumper:fixes:end -->';

/** The most characters of a title, a thing or a route, and of what to do. */
const NAME_MAX = 80;
const TODO_MAX = 240;

const said = (text: string, max: number): string => escapeMarkdown(cutText(oneLine(text), max));
const pageOf = (route: string): string => codeSpan(cutText(oneLine(route), NAME_MAX));

function codeLine(group: FindingGroup): string {
  const f = group.first;
  const thing = thingOf(f);
  const more = group.routes.length > 1 ? ` ${COPY.overview.andMorePages(group.routes.length - 1)}` : '';
  const where = `${pageOf(f.route)}${more}${thing === null ? '' : `, ${said(thing.shown, NAME_MAX)}`}`;
  return `**${said(titleFor(group), NAME_MAX)}**${darkWords(f)} (${COPY.level[groupLevel(group)]}) on ${where}. ${said(whatToDo(f.source, ruleOf(group), cardDetails(group.members, f)), TODO_MAX)}`;
}

function aiLine(f: StoredReviewFinding): string {
  const more = f.alsoOn?.length ?? 0;
  return `**${said(f.title, NAME_MAX)}** (${COPY.ai.badge} suggestion, ${f.severity} importance) on ${pageOf(f.route)}${more === 0 ? '' : ` ${COPY.overview.andMorePages(more)}`}. ${said(todoOf(f), TODO_MAX)}`;
}

const lineOf = (fix: FirstFix): string => (fix.kind === 'ai' ? aiLine(fix.finding) : codeLine(fix.group));

/** The list between its markers; the markers alone when there is nothing to fix, so that a review may still add to it. */
export function renderFixBlock(report: Report): string {
  const read = shownReport(report);
  const { shown, suggestions, more, moreAi } = firstFixes({ report: read, groups: groupFindings(read.findings), extras: {} });
  if (shown.length === 0) return `${FIXES_START}\n${FIXES_END}`;
  const title = suggestions ? COPY.overview.fixTitleSuggestions : COPY.overview.fixTitle;
  const rest = more + moreAi > 0 ? ['', `…and ${more + moreAi} more in the full report.`] : [];
  return [FIXES_START, `### ${title}`, '', ...shown.map((fix, i) => `${i + 1}. ${lineOf(fix)}`), ...rest, FIXES_END].join('\n');
}

/** `summary` with `block` in place of the list it holds; as it was when it holds none, as one of an earlier version does. */
export function spliceFixes(summary: string, block: string): string {
  const start = summary.indexOf(FIXES_START);
  const end = start === -1 ? -1 : summary.indexOf(FIXES_END, start);
  return end === -1 ? summary : `${summary.slice(0, start)}${block}${summary.slice(end + FIXES_END.length)}`;
}
