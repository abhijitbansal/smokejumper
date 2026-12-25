import { countRun, type Report } from '@smokejumper/core';
import { levelOf } from '../classify';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { fmtCollected, fmtDuration, isRunPath, verdictOf } from './parts';

/** Only an address a browser opens as a page is a link: a hand-edited report may hold `javascript:` or `data:` text. */
function isWebAddress(text: string): boolean {
  try {
    const { protocol } = new URL(text);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** The icon of the site as the run drew it, or a globe: decoration, since the address beside it says what the site is. */
function siteIcon(icon: string | undefined): string {
  if (isRunPath(icon)) return `<img class="site-icon" src="${relativeHref(icon)}" alt="" width="24" height="24">`;
  return '<svg class="site-icon" aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5c-7 6-7 13 0 19c7-6 7-13 0-19"/></svg>';
}

/** What the site says of itself (D543), in quotes: these are its words and not the tool's, and a site can write what it likes. */
function siteWords({ title, tagline }: NonNullable<Report['run']['site']>): string {
  const said = [title, tagline].filter((words) => words !== undefined && words !== '').map((words) => `“${words}”`);
  if (said.length === 0) return '';
  return `\n<p class="site" data-part="site" title="${e(said.join(' '))}">${said.map((words) => `<span>${e(words)}</span>`).join(' ')}</p>`;
}

/**
 * The address that was scanned, large, right under the title, behind the icon of the site and over its words. An http(s) address is
 * a link to a new tab; it is written whole (the style clamps a very long one to two lines) and its title holds the full text. Any
 * other text is shown as text only.
 */
function scanned({ baseURL, site = {} }: Report['run']): string {
  const at = (address: string): string => `<p class="scanned" data-part="scanned"><span class="scanned-label">${e(COPY.shell.scanned)}</span> <span class="scanned-at">${siteIcon(site.icon)}${address}</span></p>${siteWords(site)}`;
  if (baseURL === '') return at(`<span class="scanned-none">${e(COPY.shell.scannedNone)}</span>`);
  if (!isWebAddress(baseURL)) return at(`<span class="scanned-url" title="${e(baseURL)}">${e(baseURL)}</span>`);
  return at(`<a class="scanned-url" href="${e(baseURL)}" title="${e(baseURL)}" target="_blank" rel="noopener noreferrer">${e(baseURL)}</a>`);
}

/**
 * The run in one line: URLs, routes, screen sizes and checks as `countRun` counts them (D310); Must fix and Should fix as the page
 * counts fixes (a defect on 20 routes is one, as on the Findings tab); how long it took and when it started. Plain ink: a level
 * word with no finding behind it must not show a level colour.
 */
function stats(ctx: PageCtx): string {
  const { report, groups } = ctx;
  const counts = countRun(report);
  const levels = groups.map((g) => levelOf({ gating: g.gating, severity: g.severity, status: g.status }));
  const stat = COPY.shell.stat;
  const items: Array<[name: string, text: string]> = [
    ['urls', stat.urls(counts.urls)],
    ['routes', stat.routes(counts.routes)],
    ['widths', stat.widths(counts.widths.length)],
    ['checks', stat.checks(counts.pageChecks)],
    ['must', stat.must(levels.filter((l) => l === 'must').length)],
    ['should', stat.should(levels.filter((l) => l === 'should').length)],
    ['took', stat.took(fmtDuration(report.run.durationMs))],
    ['date', fmtCollected(report.run.startedAt)],
  ];
  return `<ul class="stats" data-part="run-stats">${items.map(([name, text]) => `<li data-stat="${name}">${e(text)}</li>`).join('')}</ul>`;
}

/** The masthead: the tool, the title, the address that was scanned, the run in numbers, the Day and Night switch and the verdict. The run's reference and command are in "How this run was set up" on the Overview. */
export function header(ctx: PageCtx): string {
  const { report, groups } = ctx;
  const v = verdictOf(report);
  const gating = groups.filter((g) => g.gating).length;
  return `<header class="top"><div class="ident"><p class="mark">smokejumper</p><h1>Run result report</h1>
${scanned(report.run)}
${stats(ctx)}</div>
<div class="side"><button type="button" class="mode no-print" data-part="mode-toggle" aria-pressed="false" hidden>${e(COPY.shell.modeToggle)}</button>
<p class="verdict verdict-${v.cls}" data-part="verdict" data-verdict="${v.cls}"><strong>${v.label}</strong> <span>exit ${e(report.summary.exitCode)} · ${e(gating)} gating</span></p></div></header>`;
}
