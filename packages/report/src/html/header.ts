import { countRun } from '@smokejumper/core';
import { levelOf } from '../classify';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { fmtCollected, fmtDuration, runRef, verdictOf } from './parts';

/** Only an address a browser opens as a page is a link: a hand-edited report may hold `javascript:` or `data:` text. */
function isWebAddress(text: string): boolean {
  try {
    const { protocol } = new URL(text);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The address that was scanned, large, right under the title. An http(s) address is a link to a new tab; it is written whole (the
 * style clamps a very long one to two lines) and its title holds the full text. Any other text is shown as text only.
 */
function scanned(baseURL: string): string {
  const label = `<span class="scanned-label">${e(COPY.shell.scanned)}</span>`;
  if (baseURL === '') return `<p class="scanned" data-part="scanned">${label} <span class="scanned-none">${e(COPY.shell.scannedNone)}</span></p>`;
  if (!isWebAddress(baseURL)) return `<p class="scanned" data-part="scanned">${label} <span class="scanned-url" title="${e(baseURL)}">${e(baseURL)}</span></p>`;
  return `<p class="scanned" data-part="scanned">${label} <a class="scanned-url" href="${e(baseURL)}" title="${e(baseURL)}" target="_blank" rel="noopener noreferrer">${e(baseURL)}</a></p>`;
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

/** The masthead: the tool, the title, the address that was scanned, the run in numbers, the run's reference, the Day and Night switch and the verdict. */
export function header(ctx: PageCtx): string {
  const { report, groups } = ctx;
  const v = verdictOf(report);
  const gating = groups.filter((g) => g.gating).length;
  const command = report.run.command ?? report.run.mode;
  return `<header class="top"><div class="ident"><p class="mark">smokejumper</p><h1>Run result report</h1>
${scanned(report.run.baseURL)}
${stats(ctx)}</div>
<div class="side"><button type="button" class="mode no-print" data-part="mode-toggle" aria-pressed="false" hidden>${e(COPY.shell.modeToggle)}</button>
<p class="verdict verdict-${v.cls}" data-part="verdict" data-verdict="${v.cls}"><strong>${v.label}</strong> <span>exit ${e(report.summary.exitCode)} · ${e(gating)} gating</span></p>
<dl class="specimen"><div><dt>${e(COPY.shell.runReference)}</dt><dd><code>${e(runRef(report))}</code></dd></div><div><dt>${e(COPY.shell.command)}</dt><dd>${e(command)}</dd></div></dl></div></header>`;
}
