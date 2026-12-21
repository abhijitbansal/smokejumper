// The five places a person reads a comparison (D423), drawn from reports made the way a run makes them: the Compare tab and the
// Overview line of the page, `smokejumper compare`, the closing `compare:` line of a run, and `summary.md`.
import type { Report } from '@smokejumper/core';
import { renderHtml, renderMarkdown, type ComparedRun, type CompareExtras } from '@smokejumper/report';
import { buildCompareExtras } from '../src/compare/extras';
import { compareText } from '../src/compare/line';
import { recordOf } from '../src/compare/record';
import { compareLines } from '../src/compare/text';

export interface Surfaces {
  extras: CompareExtras;
  /** the comparison the page opens on */
  run: ComparedRun;
  /** the text of that comparison on the Compare tab */
  page: string;
  /** the marked block above its result sentence; `''` when there is none */
  warn: string;
  /** the line beside the verdict of the Overview; `''` when there is none */
  overview: string;
  terminal: string;
  closing: string;
  markdown: string;
  /** the whole report, for what must never be markup in it */
  html: string;
}

const ENTITIES: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };

const textOf = (html: string): string =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity] as string)
    .replace(/\s+/g, ' ')
    .trim();

/** The section of one comparison: it starts at its own marker and ends at its command line. */
function sectionOf(html: string, ref: string): string {
  const start = html.indexOf(`data-compare-run="${ref}"`);
  const end = html.indexOf('data-part="cmp-command"', start);
  return html.slice(html.indexOf('>', start) + 1, html.lastIndexOf('<', end));
}

const partOf = (html: string, pattern: RegExp): string => textOf(pattern.exec(html)?.[0] ?? '');

/** `earlier` newest first, as the scan gives it. */
export async function surfaces(now: Report, ...earlier: Report[]): Promise<Surfaces> {
  const scan = { runs: earlier.map((report) => ({ rec: recordOf(report), dir: '/nowhere' })), how: 'group' as const, warnings: [], cut: false };
  const extras = await buildCompareExtras({ report: now, place: { runsDir: '/nowhere', id: now.run.id, name: null }, stats: null, scan, chosen: null });
  const run = extras.runs.find((r) => r.ref === extras.selected) ?? (extras.runs[0] as ComparedRun);
  const html = renderHtml(now, { compare: extras });
  const section = sectionOf(html, run.ref);
  return {
    extras,
    run,
    page: textOf(section),
    warn: partOf(section, /<div class="cmp-warn"[\s\S]*?<\/div>/),
    overview: partOf(html, /<p class="cov-line"[\s\S]*?<\/p>/),
    terminal: compareLines(run, now.run.id, recordOf(now).verdict).join('\n'),
    closing: compareText(extras) ?? '',
    markdown: renderMarkdown(now, { comparison: run }),
    html,
  };
}
