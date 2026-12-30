/**
 * The Overview's answer to "what do I fix first": one list of what the checks and the AI review found (`first-fixes.ts`). It names no
 * more than the page has room for and says how much more there is.
 */
import { countOf, firstFixes, type FirstFix, type FirstFixes } from '../first-fixes';
import type { Level } from '../classify';
import { escapeHtml as e } from '../escape';
import { elementsOn, moreAlike, moreElementsOn, seenOn, type FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { todoFor } from './todo';
import { leadPicture } from './finding-picture';
import { groupCriticality, groupLevel, ruleOf, titleFor, type Card } from './fix-cards';
import { aiItems } from './overview-ai';
import { siteItem } from './overview-site';
import { criticalityChip, levelChip, panel } from './parts';
import { moreLikeIt, thingOf } from './thing';

/** The URLs of the group's first route only: another route of the group is said by `seenOn`, never as a URL of this one. */
const urlCount = (g: FindingGroup): number =>
  new Set(g.members.filter((m) => m.route === g.first.route).flatMap((m) => (m.urls !== undefined && m.urls.length > 0 ? m.urls : [m.url]))).size;

/** The routes a merged card names before it counts the rest. */
const CARD_ROUTES = 3;

/** Where a card is: the route and how many URLs or routes it stands for; a merged card names its routes. */
function whereOf({ group, groups }: Card): string {
  if (groups.length > 1 && group.routes.length > 1) {
    const named = group.routes.slice(0, CARD_ROUTES).map((route) => `<code>${e(route)}</code>`).join(', ');
    const rest = group.routes.length - CARD_ROUTES;
    return rest > 0 ? `${named} ${e(COPY.overview.andMore(rest))}` : named;
  }
  const extent = seenOn(group);
  return `<code>${e(COPY.overview.whereUrls(group.first.route, urlCount(group)))}</code>${extent === null ? '' : ` <span class="muted">${e(extent)}</span>`}`;
}

/** For each fix whose title another one in the list has too: its page, or its element where the page is the same. */
function tellingApart(shown: readonly FirstFix[]): ReadonlyMap<FirstFix, string> {
  const titled = shown.flatMap((fix) => (fix.kind === 'ai' ? [] : [{ fix, f: fix.group.first, title: fix.kind === 'site' ? fix.row.problems[0]!.entry.title : titleFor(fix.group) }]));
  return new Map(
    titled.flatMap(({ fix, f, title }): Array<[FirstFix, string]> => {
      const alike = titled.filter((other) => other.title === title);
      if (alike.length < 2) return [];
      const onOnePage = alike.filter((other) => other.f.route === f.route).length > 1;
      const which = onOnePage ? thingOf(f)?.shown : f.route;
      return which === undefined ? [] : [[fix, which]];
    }),
  );
}

function fixItem(ctx: PageCtx, card: Card, which: string | undefined): string {
  const g = card.group;
  const f = g.first;
  const title = which === undefined ? titleFor(g) : `${titleFor(g)} (${which})`;
  const chips = `${levelChip(groupLevel(g))}${criticalityChip(groupCriticality(ctx, g))}`;
  const picture = leadPicture(f);
  const said = `<div class="chips">${chips}</div><h3><a href="#finding-${e(f.id)}">${e(title)}</a></h3><p class="where">${named(card)}${whereOf(card)}</p>${standsFor(card)}<p class="todo">${e(todoFor(f, ruleOf(g), g.members))}</p>`;
  return `<li data-fix="${e(f.id)}"${picture === '' ? '' : ' class="pictured"'}><div>${said}</div>${picture}</li>`;
}

/**
 * A card of several groups says how many and links to each, closed: Findings has no filter that would show just these. Where
 * they name different things, as the files of one dead host do, each link says which.
 */
function standsFor({ groups }: Card): string {
  if (groups.length < 2) return '';
  const things = groups.map((g) => thingOf(g.first));
  const differ = new Set(things.map((thing) => thing?.full)).size > 1;
  const items = groups.map((g, i) => {
    const which = differ ? ` ${e(things[i]?.shown ?? '')}` : '';
    return `<li><a href="#finding-${e(g.first.id)}">${e(COPY.overview.problemOn(i + 1))} <code>${e(g.first.route)}</code>${which}</a></li>`;
  });
  return `<details class="also"><summary>${e(COPY.overview.standsFor(groups.length))}</summary><ul>${items.join('')}</ul></details>`;
}

/**
 * The thing and how many more are like it, ahead of the route on its line, so a phone's first screen keeps its first fix (D364).
 * The count of the other elements on the page is the one its card on Findings says; with none, the count the check stored.
 */
function named({ groups }: Card): string {
  const { first: f, members } = groups[0] as FindingGroup;
  const thing = thingOf(f);
  if (thing === null) return '';
  const here = elementsOn(members, f.route);
  const onPage = here.length > 1 ? COPY.findings.moreHere(moreElementsOn(members, f.route), here.every((m) => m.selector !== undefined)) : moreLikeIt(f);
  const alike = moreAlike(members, f.route);
  // cards of one host that failed alike name one address and count the others
  const others = f.source === 'failed-requests' ? new Set(groups.map((g) => thingOf(g.first)?.full)).size - 1 : 0;
  const more = others > 0 ? COPY.overview.moreFromHost(others) : alike > 0 ? COPY.findings.moreAlike(alike) : onPage;
  return `<span data-field="thing">${e(thing.shown)}</span>${more === '' ? '' : ` <span class="muted">${e(more)}</span>`} <span class="muted">·</span> `;
}

/** What the list does not hold, each with the tab that has it. */
function moreLines({ more, moreAi, suggestions }: FirstFixes): string {
  const line = (href: string, words: string): string => `<p class="more"><a href="${href}">${e(words)}</a></p>`;
  return `${more > 0 ? line(`#findings?level=${suggestions ? 'should' : 'must'}`, COPY.overview.fixRest(more)) : ''}${moreAi > 0 ? line('#review', COPY.overview.aiRest(moreAi)) : ''}`;
}

/** The list of fixes, or the all-clear when there is none anywhere. */
export function fixList(ctx: PageCtx, first: FirstFixes = firstFixes(ctx)): string {
  const { shown, more, moreAi, suggestions, anything } = first;
  if (shown.length === 0) return anything ? '' : `<div data-part="all-clear"><p>${e(COPY.overview.allClear)}</p></div>`;
  const aiItem = aiItems(ctx.report);
  const which = tellingApart(shown);
  const itemOf = (fix: FirstFix): string => (fix.kind === 'ai' ? aiItem(fix.finding) : fix.kind === 'site' ? siteItem(fix.row, true, which.get(fix)) : fixItem(ctx, fix.card, which.get(fix)));
  const title = suggestions ? COPY.overview.fixTitleSuggestions : COPY.overview.fixTitle;
  // every count on the page is of problems: a card of three counts three
  const [listed, all] = [countOf(shown), countOf(shown) + more + moreAi];
  const body = `<ol class="fixes">${shown.map(itemOf).join('')}</ol>${moreLines(first)}`;
  return `<div data-part="fix-list"${suggestions ? ' data-list="suggestions"' : ''}>${panel(title, body, { hint: suggestions ? COPY.hint.fixSuggest : COPY.hint.fix, note: COPY.overview.fixCount(listed, all) })}</div>`;
}

/** On a failing run, what was found, fails nothing and does not stand among the fixes: apart from them, as missing coverage is (D562). */
export function adviceLine(ctx: PageCtx, { shown }: FirstFixes): string {
  const listed = new Set(shown.flatMap((fix) => (fix.kind === 'card' ? fix.card.groups : fix.kind === 'site' ? fix.row.problems.map((problem) => problem.group) : [])));
  const levels = ctx.groups.filter((g) => !listed.has(g)).map(groupLevel);
  const count = (level: Level): number => levels.filter((of) => of === level).length;
  const [should, look] = [count('should'), count('look')];
  if (!ctx.groups.some((g) => groupLevel(g) === 'must') || should + look === 0) return '';
  const link = `<a href="#findings?level=${should > 0 ? 'should' : 'look'}">${e(COPY.overview.adviceLink)}</a>`;
  return `<div data-part="advice"><p>${e(COPY.overview.advice(should, look))} ${link}</p></div>`;
}
