/**
 * The problems of many pages (D562). A row that fails the run or costs a visitor something is an item of the one list of fixes; the
 * rest of them are one closed line under it.
 */
import { darkWords } from '@smokejumper/core';
import { levelOf } from '../classify';
import { escapeHtml as e } from '../escape';
import { SITE_ROUTES, siteRows, type SiteProblem, type SiteRow } from '../site-wide';
import { COPY } from './copy';
import { todoFor } from './todo';
import { ruleOf } from './fix-cards';
import { leadPicture } from './finding-picture';
import { levelChip } from './parts';
import { thingOf } from './thing';

/** The problems of a row of several, each a link to its card on Findings; the title of a row of one links there by itself. */
function problemLinks({ problems }: SiteRow): string {
  if (problems.length < 2) return '';
  const links = problems.map(({ led }, i) => {
    const said = thingOf(led.first)?.shown ?? `${COPY.overview.problemOn(i + 1)} ${led.first.route}`;
    return `<a href="#finding-${e(led.first.id)}">${e(said)}</a>`;
  });
  return `<p class="things">${links.join(', ')}</p>`;
}

/** How far the row reaches and who can mend it; opened, the pages under it. */
function reachOf({ problems, routes }: SiteRow): string {
  const { led, entry } = problems[0] as SiteProblem;
  const thing = problems.length === 1 ? thingOf(led.first) : null;
  // an owner the findings do not show is nothing to tell
  const owner = entry.owner === 'unknown' ? '' : ` · ${COPY.site.owner(COPY.site.owners[entry.owner])}`;
  const said = `${COPY.site.reach(problems.length, routes.length)}${owner}`;
  const named = routes.slice(0, SITE_ROUTES).map((route) => `<code>${e(route)}</code>`).join(', ');
  const more = routes.length > SITE_ROUTES ? ` ${e(COPY.site.morePages(routes.length - SITE_ROUTES))}` : '';
  const what = thing === null ? '' : `<span data-field="thing">${e(thing.shown)}</span> · `;
  return `<details class="also reach"><summary>${what}${e(said)}</summary><p>${named}${more}</p></details>`;
}

/** `asFix` marks it as a fix of the list, which a row of the closed group is not. */
export function siteItem(row: SiteRow, asFix: boolean, which?: string): string {
  const { led, entry } = row.problems[0] as SiteProblem;
  const f = led.first;
  const todo = `<p class="todo">${e(todoFor(f, ruleOf(led), led.members))}</p>`;
  const picture = leadPicture(f);
  const said = `<div class="chips">${levelChip(levelOf(led))}</div><h3><a href="#finding-${e(f.id)}">${e(which === undefined ? entry.title : `${entry.title} (${which})`)}</a>${darkWords(f)}</h3>${reachOf(row)}${problemLinks(row)}${todo}`;
  return `<li data-site="${entry.kind}"${asFix ? ` data-fix="${e(f.id)}"` : ''}${picture === '' ? '' : ' class="pictured"'}><div>${said}</div>${picture}</li>`;
}

/** What the list of fixes left out; empty when nothing is. Its rows are no fixes, so none is marked as one. */
export function siteBlock(problems: readonly SiteProblem[]): string {
  if (problems.length === 0) return '';
  const summary = `<summary><b>${e(COPY.site.title)}</b> <span class="muted">${e(COPY.site.count(problems.length))}</span></summary>`;
  const rows = siteRows(problems).map((row) => siteItem(row, false));
  return `<div data-part="site-wide"><details>${summary}<p data-part="hint">${e(COPY.hint.site)}</p><ol class="fixes">${rows.join('')}</ol></details></div>`;
}
