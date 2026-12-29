/**
 * The AI summary, right under the verdict (D541): the bullets the reviewing agent wrote, each with what it rests on and links
 * to it. A model wrote the words, so the heading and each bullet say AI, and the verdict stays over it.
 */
import { EARLIER, earlierNames, restsOn, summaryBullets, SUMMARY_END, SUMMARY_START, SUMMARY_TITLE, UNSAID, UNSAID_NAMED, unsaidFailures, type SummaryBullet } from '../ai-summary';
import type { FindingGroup } from '../groups';
import { cutText, escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { titleFor } from './fix-cards';
import { panel } from './parts';

/** The findings a bullet links to, and the most characters of the name of one. */
const LINKS = 3;
const NAME_MAX = 60;

function linksOf({ cards, reviewed }: SummaryBullet): string {
  const links = [
    ...cards.map((card) => ({ href: `#finding-${card.first.id}`, name: titleFor(card) })),
    ...reviewed.map((f) => ({ href: '#review', name: f.title })),
  ];
  const rest = links.length - LINKS;
  const shown = links.slice(0, LINKS).map(({ href, name }) => `<a href="${e(href)}">${e(cutText(name, NAME_MAX))}</a>`).join(', ');
  return rest > 0 ? `${shown} ${e(COPY.overview.andMore(rest))}` : shown;
}

/** What stands behind a bullet: the levels with their links, then what an earlier review reported, apart from them. */
function behindOf(bullet: SummaryBullet): string {
  const counts = restsOn(bullet);
  const own = counts === '' ? '' : `${e(counts)}: ${linksOf(bullet)}`;
  const earlier = bullet.earlier.length === 0 ? '' : `${e(EARLIER)} ${earlierNames(bullet, (title) => `<a href="#review">${e(title)}</a>`)}`;
  return [own, earlier].filter((part) => part !== '').join('; ');
}

const itemOf = (bullet: SummaryBullet): string =>
  `<li data-summary="bullet"><p>${e(bullet.text)}</p><p class="muted"><b>${e(COPY.ai.badge)}</b> · ${behindOf(bullet)}</p></li>`;

/** The failing problems no bullet names, under the bullets, each with its link. */
function unsaidNote(cards: readonly FindingGroup[]): string {
  if (cards.length === 0) return '';
  const links = cards.slice(0, UNSAID_NAMED).map((card) => `<a href="#finding-${e(card.first.id)}">${e(cutText(titleFor(card), NAME_MAX))}</a>`).join(', ');
  const rest = cards.length - UNSAID_NAMED;
  return `<p class="muted" data-summary="unsaid">${e(UNSAID)} ${links}${rest > 0 ? ` ${e(COPY.overview.andMore(rest))}` : ''}</p>`;
}

export function aiSummary(ctx: PageCtx): string {
  const bullets = summaryBullets(ctx.report, ctx.groups);
  if (bullets.length === 0) return '';
  const list = `<ul class="summary">${bullets.map(itemOf).join('')}</ul>${unsaidNote(unsaidFailures(bullets, ctx.groups))}`;
  return `${SUMMARY_START}<div data-part="ai-summary">${panel(SUMMARY_TITLE, list, { hint: COPY.hint.aiSummary })}</div>${SUMMARY_END}`;
}
