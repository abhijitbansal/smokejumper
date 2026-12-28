import { describe, expect, it } from 'vitest';
import type { PageResult, RequestLogEntry } from '@smokejumper/core';
import { buildStats } from '../src/analyze/flags';
import { buildAnalysisPack, renderAnalysisPackMarkdown, type AnalysisPack, type ComparedRun } from '../src/analyze/pack';
import type { JourneyLog } from '../src/analyze/read-run';
import { buildPageStats } from '../src/analyze/stats';
import type { AnalysisStats, PageStats } from '../src/analyze/types';
import { entry, pageOf, reportOf } from './analyze-fixture';

// A run as large as the ones that agents worked on: 12 routes at 4 widths, many requests on each page, journeys, and a
// compare run whose addresses carry ids that are made anew on each view.

const RUN_DIR = '/Users/someone/projects/a-web-application/.smokejumper/runs/nightly/20261223-101500-a1b2';
const OLD_DIR = '/Users/someone/projects/a-web-application/.smokejumper/runs/nightly/20261222-101500-a1b1';
const ROUTES = Array.from({ length: 12 }, (_, i) => `/catalogue/section-number-${i + 1}/overview`);
const WIDTHS = [375, 768, 1024, 1440];
const ORIGIN = 'http://localhost:3000';

const hex = (seed: number): string => ((seed * 2_654_435_761) % 4_294_967_296).toString(16).padStart(8, '0');

/** The requests of one page load: assets, API calls, ad and challenge addresses with a new id each view. */
function logOf(route: number, width: number, view: number): RequestLogEntry[] {
  const own = (path: string, over: Partial<RequestLogEntry> = {}): RequestLogEntry => entry({ url: `${ORIGIN}${path}`, ...over });
  const assets = Array.from({ length: 30 }, (_, i) => own(`/_next/static/chunks/component-library-part-${i}.js?deployment=production-release`, { resourceType: 'script', ms: 40 + i, transferBytes: 9000 + i }));
  const api = Array.from({ length: 10 }, (_, i) => own(`/api/catalogue/section-number-${route}/items-and-their-prices-${i}?locale=en-GB`, { ms: 100 + i * 10 }));
  const ads = Array.from({ length: 12 }, (_, i) =>
    entry({ url: `https://ads-server-number-${i}.advertising-network.example/deliver/banner/${hex(view * 1000 + route * 100 + width + i)}${hex(i + view)}/creative`, resourceType: 'image', ms: 300 + i }),
  );
  const challenge = entry({ url: `${ORIGIN}/challenge/h/g/rc/${hex(view + route + width)}${hex(view * 7)}`, method: 'POST' });
  // one page is far heavier and slower than the rest, so that there are outliers too
  const heavy = route === 3 ? [own('/media/a-very-large-picture-of-the-whole-product-range.png', { resourceType: 'image', transferBytes: 3_000_000, ms: 2400 })] : [];
  return [...assets, ...assets.slice(0, 10), ...api, ...api.slice(0, 2), ...ads, challenge, ...heavy];
}

function passOf(index: number, width: number, view: number): PageStats {
  const route = ROUTES[index] as string;
  const slug = `catalogue-section-number-${index + 1}-overview`;
  const page: PageResult = pageOf(route, width, {
    requestLog: `requests/${slug}@${width}.json`,
    screenshot: `screenshots/${slug}@${width}.png`,
    screenshotFull: `screenshots/${slug}@${width}-full.png`,
    metrics: { lcpMs: (index === 3 ? 4200 : 900) + view * 500, cls: 0, inpMs: null, ttfbMs: 30 },
  });
  return buildPageStats(page, logOf(index + 1, width, view), []);
}

const pagesOfView = (view: number): PageStats[] => ROUTES.flatMap((_, index) => WIDTHS.map((width) => passOf(index, width, view)));

function largeRun(): { stats: AnalysisStats; pack: AnalysisPack; md: string; journeys: JourneyLog[] } {
  const compared = pagesOfView(0);
  const stats = buildStats({
    report: reportOf('20261223-101500-a1b2', []),
    name: 'nightly',
    ref: 'nightly/20261223-101500-a1b2',
    pages: pagesOfView(1),
    notAnalyzed: [],
    compare: { run: { id: '20261222-101500-a1b1', ref: 'nightly/20261222-101500-a1b1', command: 'qa', baseURL: ORIGIN, startedAt: '2026-12-22T10:15:00.000Z' }, how: 'group', pages: compared },
  });
  const journeys = ROUTES.map((route, index) => ({ route, viewport: 1440, requestLog: `requests/catalogue-section-number-${index + 1}-overview@1440-flows.json` }));
  const run: ComparedRun = { dir: OLD_DIR, pages: compared };
  const purposes = new Map(ROUTES.map((route) => [route, 'Lists what the section holds with a price for each item, and lets a visitor filter it, compare two items and add one to the basket.']));
  const pack = buildAnalysisPack(stats, RUN_DIR, purposes, run, journeys);
  return { stats, pack, md: renderAnalysisPackMarkdown(pack, stats), journeys };
}

/** The most characters an agent reads of one file is 25,000 tokens, at about 2.1 characters a token. */
const BUDGET = 40_000;

describe('the analysis pack of a large run (12 routes at 4 widths)', () => {
  const run = largeRun();

  it('is at most 40,000 characters', () => {
    expect(run.md.length).toBeLessThanOrEqual(BUDGET);
  });

  it('still lists the calls of a flagged route, once its addresses made anew are joined', () => {
    expect(run.md).toContain('- Slowest calls at 1440 px:');
    expect(run.stats.flags.filter((flag) => flag.kind === 'endpoint-new' || flag.kind === 'endpoint-gone')).toEqual([]);
  });

  it('names every flag id, alone or in a run such as "F9 to F12"', () => {
    const inRuns = [...run.md.matchAll(/\bF(\d+) to F(\d+)\b/g)].flatMap(([, from, to]) => Array.from({ length: Number(to) - Number(from) + 1 }, (_, i) => `F${Number(from) + i}`));
    const named = new Set([...(run.md.match(/\bF\d+\b/g) ?? []), ...inRuns]);
    expect(run.stats.flags.map((flag) => flag.id).filter((id) => !named.has(id))).toEqual([]);
  });

  it('lets every file it may cite be built from the pattern and the route lines', () => {
    // what a reader does: take each "key `<stem>@<width>`" with its widths, and the folders the pattern gives
    const files = new Set<string>(['analysis/stats.json']);
    const widthsOf = (text: string | undefined): string[] => (text === undefined ? [] : (text.match(/\d+/g) ?? []));
    for (const line of run.md.split('\n')) {
      for (const part of line.matchAll(/key `([^`]+)@<width>` at ([\d, ]+)(?:; screenshot at ([\d, ]+))?(?:; full-page at ([\d, ]+))?/g)) {
        const [, stem, logs, shots, fulls] = part;
        for (const width of widthsOf(logs)) files.add(`requests/${stem}@${width}.json`);
        for (const width of widthsOf(shots)) files.add(`screenshots/${stem}@${width}.png`);
        for (const width of widthsOf(fulls)) files.add(`screenshots/${stem}@${width}-full.png`);
      }
      for (const [, file] of line.matchAll(/`(requests\/[^`<]+-flows\.json)`/g)) files.add(file as string);
    }
    expect(run.pack.citable.filter((cite) => !/^F\d+$/.test(cite) && !files.has(cite))).toEqual([]);
  });

  it('gives the run folder and the pattern once, with one worked example', () => {
    // the statistics, answer and schema paths, the ingest command (the answer and the folder), the folder line and the example
    expect(run.md.split(RUN_DIR).length - 1).toBeLessThanOrEqual(7);
    expect(run.md).toContain('`requests/<key>.json`');
    // the example is the first file of the first route: the one with the most flags
    const first = 'requests/catalogue-section-number-3-overview@375.json';
    expect(run.md).toContain(`\`${first}\` is the file \`${RUN_DIR}/${first}\``);
  });
});
