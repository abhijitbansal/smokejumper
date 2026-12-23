import type { Finding, Report } from '@smokejumper/core';
import type { PerfConfigFacts } from '../src/html/extras';

/** The perf settings of a default config, as the CLI writes them into the extras. */
export const PERF: PerfConfigFacts = { heavyPageKb: 3072, gateBudgets: false, slowApiMs: 1000, slowWarnMs: 5000, slowFailMs: 10_000 };

export function finding(over: Partial<Finding> = {}): Finding {
  return {
    id: 'abc123def456',
    fingerprint: 'abc123def456'.padEnd(64, '0'),
    source: 'overflow',
    severity: 'high',
    status: 'new',
    gating: true,
    route: '/products',
    url: 'http://localhost:3100/products',
    viewports: [375],
    message: 'Text is clipped horizontally',
    selector: '.card',
    evidence: { screenshot: 'screenshots/abc123def456@375.png', trace: 'traces/products@375.zip', requestLog: 'requests/products@375.json', specFile: 'smokejumper/specs/products.md', specLine: 2 },
    ...over,
  };
}

/** The text of one tab section: from `<section id="<id>" class="tab"` to the next tab section, or to `</main>` for the last. */
export function tab(html: string, id: string): string {
  const start = html.indexOf(`<section id="${id}" class="tab"`);
  if (start === -1) throw new Error(`no tab section "${id}" in the page`);
  const after = start + 1;
  const next = /<section id="[a-z]+" class="tab"/g;
  next.lastIndex = after;
  const hit = next.exec(html);
  const end = hit ? hit.index : html.indexOf('</main>', after);
  return html.slice(start, end === -1 ? undefined : end);
}

/** The values of the attribute `data-<name>`, as written in the page, in page order. */
export function dataValues(html: string, name: string): string[] {
  const pattern = new RegExp(`\\sdata-${name.replace(/[^\w-]/g, '')}="([^"]*)"`, 'g');
  return [...html.matchAll(pattern)].map((m) => m[1]!);
}

/**
 * What a reader sees of `html`: tags removed, the five entities `escapeHtml` writes decoded (`&amp;` last), runs of space collapsed.
 * The end of a block (`</p>`, `</li>`, `</td>`, ...) and a `<br>` leave a space, so two blocks never run together; an inline tag leaves none,
 * so `<code>/a</code>, <code>/b</code>.` reads `/a, /b.`.
 */
/** The markup without the table roles the Review tab writes on every part, for assertions about cells and their content. */
export const withoutRoles = (html: string): string => html.replace(/ role="(?:table|rowgroup|row|columnheader|cell)"/g, '');

export function textOf(html: string): string {
  return html
    .replace(/<\/(?:p|li|h[1-6]|div|tr|td|th|dt|dd|summary|section|header|figure|figcaption|caption|ul|ol|table)>|<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** How many panels `html` holds, and how many of them have a hint right under their heading. */
export function panelHints(html: string): { panels: number; hinted: number } {
  const panels = html.match(/<section aria-labelledby="h-[^"]*">/g)?.length ?? 0;
  const hinted = html.match(/<section aria-labelledby="h-[^"]*"><h2[^>]*>[^<]*(?:<span>[^<]*<\/span>)?<\/h2><p data-part="hint">/g)?.length ?? 0;
  return { panels, hinted };
}

/** The executable scripts of a page, its JSON data blocks by id, and the page without any script element. */
export function pageScripts(html: string): { code: string[]; data: Record<string, string>; rest: string } {
  const code: string[] = [];
  const data: Record<string, string> = {};
  const rest = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/g, (_element, attrs: string, body: string) => {
    if (!/\btype="application\/json"/.test(attrs)) {
      code.push(body);
      return '';
    }
    const id = /\bid="([^"]*)"/.exec(attrs)?.[1];
    if (id === undefined) throw new Error(`a JSON data block with no id: <script${attrs}>`);
    data[id] = body;
    return '';
  });
  return { code, data, rest };
}

export function report(findings: Finding[] = [finding()], over: Partial<Report> = {}): Report {
  const gating = findings.filter((f) => f.gating).length;
  return {
    schemaVersion: 1,
    tool: { name: 'smokejumper', version: '0.0.0' },
    run: { id: '20261203-120000-abcd', mode: 'crawl', startedAt: '2026-12-03T12:00:00.000Z', durationMs: 1234, baseURL: 'http://localhost:3100', devServer: false, judge: 'off' },
    summary: {
      exitCode: gating > 0 ? 1 : 0, pages: 1, findings: findings.length, gating,
      new: findings.filter((f) => f.status === 'new').length, baseline: 0, suppressed: findings.filter((f) => f.status === 'suppressed').length,
      flows: { passed: 0, healed: 0, failed: 0, skipped: 0 }, judgments: { pass: 0, fail: 0, unsure: 0, skipped: 0 },
      modelCalls: 0, costUsd: 0, budgetExhausted: false,
    },
    pages: [{ route: '/products', url: 'http://localhost:3100/products', viewport: 375, kind: 'page', status: 200, durationMs: 900, metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 }, screenshot: 'screenshots/products@375.png', requestLog: 'requests/products@375.json' }],
    findings, flows: [], judgments: [], newRoutes: [], warnings: [],
    ...over,
  };
}
