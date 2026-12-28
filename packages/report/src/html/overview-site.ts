/**
 * The "Site-wide and platform" group of the Overview (D562): the causes of many pages, ahead of the fix list. A row that fails the
 * run stands open, as a fix; when none does, the group is one closed line, so that the first fix keeps its place.
 */
import { darkWords } from '@smokejumper/core';
import { levelOf } from '../classify';
import { escapeHtml as e } from '../escape';
import { SITE_ROUTES, siteRows, type SiteProblem, type SiteRow } from '../site-wide';
import { COPY, whatToDo } from './copy';
import { cardDetails } from './copy-a11y';
import { ruleOf } from './overview-fix';
import { levelChip, panel } from './parts';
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
  const said = `${COPY.site.reach(problems.length, routes.length)} · ${COPY.site.owner(COPY.site.owners[entry.owner])}`;
  const named = routes.slice(0, SITE_ROUTES).map((route) => `<code>${e(route)}</code>`).join(', ');
  const more = routes.length > SITE_ROUTES ? ` ${e(COPY.site.morePages(routes.length - SITE_ROUTES))}` : '';
  const what = thing === null ? '' : `<span data-field="thing">${e(thing.shown)}</span> · `;
  return `<details class="also reach"><summary>${what}${e(said)}</summary><p>${named}${more}</p></details>`;
}

function item(row: SiteRow): string {
  const { led, entry } = row.problems[0] as SiteProblem;
  const f = led.first;
  const fix = entry.gating ? ` data-fix="${e(f.id)}"` : '';
  const todo = `<p class="todo">${e(whatToDo(f.source, ruleOf(led), cardDetails(led.members, f)))}</p>`;
  return `<li data-site="${entry.kind}"${fix}><div class="chips">${levelChip(levelOf(led))}</div><h3><a href="#finding-${e(f.id)}">${e(entry.title)}</a>${darkWords(f)}</h3>${reachOf(row)}${problemLinks(row)}${todo}</li>`;
}

const listOf = (rows: readonly SiteRow[]): string => `<ol class="fixes">${rows.map(item).join('')}</ol>`;
const problemsIn = (rows: readonly SiteRow[]): number => rows.reduce((sum, row) => sum + row.problems.length, 0);

/** Empty when no problem is site-wide. */
export function siteBlock(problems: readonly SiteProblem[]): string {
  if (problems.length === 0) return '';
  const rows = siteRows(problems);
  const failing = rows.filter((row) => row.problems[0]?.entry.gating === true);
  const rest = rows.filter((row) => row.problems[0]?.entry.gating !== true);
  if (failing.length === 0) {
    const summary = `<summary><b>${e(COPY.site.title)}</b> <span class="muted">${e(COPY.site.count(problems.length))}</span></summary>`;
    return `<div data-part="site-wide"><details>${summary}<p data-part="hint">${e(COPY.hint.site)}</p>${listOf(rest)}</details></div>`;
  }
  const fold = rest.length === 0 ? '' : `<details class="also"><summary>${e(COPY.site.fold(problemsIn(rest)))}</summary>${listOf(rest)}</details>`;
  return `<div data-part="site-wide">${panel(COPY.site.title, `${listOf(failing)}${fold}`, { hint: COPY.hint.site, note: COPY.site.count(problems.length) })}</div>`;
}
