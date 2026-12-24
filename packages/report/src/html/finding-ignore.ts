/**
 * The Ignore button of a card and the bar that builds the `ignore` command (D413). The page changes nothing: it only writes a
 * command for the reader to paste. A run folder may be a downloaded file, so an id reaches the command only when it has the
 * shape the tool gives it, and the script checks it again. Both wait for the script, which shows them.
 */
import { RUN_ID_PATTERN, type Finding } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import type { FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { ruleIdOf } from './finding-members';

export const FINDING_ID_PATTERN = /^[0-9a-f]{12}$/;

/** A secret is ignored for one page at a time (D413). */
const SECRETS = new Set(['secret-in-url', 'secret-in-page']);

/** A finding that is ignored already, a page that did not load and an id that is none of the tool's get no button. */
export const canIgnore = (f: Finding): boolean => f.status !== 'suppressed' && f.source !== 'page' && FINDING_ID_PATTERN.test(f.id);

/**
 * Whether the problem could show on another page, so that "Everywhere" says something: not a journey or a page (their group is
 * one route), not a secret, and not a page that scrolls sideways as a whole (its element is the page itself).
 */
function canEverywhere(g: FindingGroup): boolean {
  const f = g.first;
  if (f.groupKey === undefined || f.source === 'flow' || f.source === 'page' || SECRETS.has(ruleIdOf(f))) return false;
  return f.source !== 'overflow' || g.members.every((m) => m.selector !== undefined && m.selector !== 'html');
}

const button = (what: string, label: string, attrs = ''): string => `<button type="button" data-ig="${what}"${attrs}>${e(label)}</button>`;

/**
 * A card that joins several `groupKey`s (D472) names one finding of each, as an `everywhere` entry covers one key. A card of
 * one key takes the finding on screen.
 */
const everyIds = (g: FindingGroup): string[] => [...new Map(g.members.filter(canIgnore).map((m) => [m.groupKey, m.id])).values()];

/**
 * A crawl of another site and a crawl with no config read no ignore file, so their report offers none (D413). There was no
 * config when the report stores `baseURL` among its settings and names no file (as `configFileText` of run-setup.ts reads it).
 */
function readsIgnores(ctx: PageCtx): boolean {
  const { anonymous, config } = ctx.report.run;
  const noConfig = config?.file === null && config.settings.some((s) => s.key === 'baseURL');
  return anonymous !== true && !noConfig;
}

/** The button and its small choice; a page that did not load says what to do instead. */
export function ignoreControl(ctx: PageCtx, g: FindingGroup): string {
  const words = COPY.ignore;
  if (!readsIgnores(ctx)) return '';
  if (g.first.source === 'page') return `<p class="muted" data-field="ignore-note">${e(words.pageNote)}</p>`;
  if (!g.members.some(canIgnore)) return '';
  const every = everyIds(g);
  const several = every.length > 1;
  // a card of several keys says how many entries its one choice writes
  const everywhere = canEverywhere(g) ? ` ${button('all', several ? words.everywhereOf(every.length) : words.everywhere)}` : '';
  return `<div class="ig" data-ignore${several ? ` data-every="${e(every.join(' '))}"` : ''} hidden>${button('open', words.open, ' aria-expanded="false"')}`
    + ` <span data-ig="choices" hidden>${button('page', words.page)}${everywhere} ${button('remove', words.remove, ' hidden')}</span></div>`;
}

/** The one bar of the chosen findings; absent when no card can be ignored, hidden until something is chosen, and not printed. */
export function ignoreBar(ctx: PageCtx): string {
  if (!readsIgnores(ctx) || !ctx.groups.some((g) => g.members.some(canIgnore))) return '';
  const words = COPY.ignore;
  const id = ctx.report.run.id;
  const run = RUN_ID_PATTERN.test(id) ? ` data-run="${e(id)}"` : '';
  return `<div class="ig-bar no-print" data-ig-bar${run} hidden><p><b>${e(words.barTitle)}</b>: <span data-ig-count></span></p>`
    + `<p><label for="ig-reason">${e(words.reason)}</label> <input id="ig-reason" type="text" maxlength="200" required autocomplete="off"></p>`
    + `<p class="muted" data-ig-dropped hidden>${e(words.dropped)}</p><p data-ig-need>${e(words.needReason)}</p>`
    + `<p data-ig-ready hidden><code data-ig-cmd></code> <button type="button" data-copy hidden>${e(COPY.findings.copy)}</button></p>`
    + `<p class="muted">${e(words.explain)} <span data-ig-hint>${e(COPY.live.hint)}</span></p></div>`;
}
