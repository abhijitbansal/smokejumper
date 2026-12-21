/**
 * "How fast pages feel": the vitals of the page passes against Google's limits, in plain words. A table of one row per measure
 * (its name, what it means, the limits, the worst value over every page and screen size, and a word: Good, Needs work or Poor);
 * under it the routes (the URLs of a crawl of one pattern route) with a measure that is not good; the rest in a fold. INP is
 * measured by a click or a key press, which a plain page load has none of, so with no value it is left out and a note says why.
 * The glossary at the end explains each measure and does not print.
 */
import type { PageResult } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { fmtMs, panel, scrollTable } from './parts';
import { CWV_GOOD, fmtMetric } from './references';

type VitalKey = 'lcp' | 'cls' | 'inp' | 'ttfb' | 'tbt';
type Band = 'good' | 'needs-work' | 'poor';

interface Vital {
  key: VitalKey;
  /** the key of `PageResult.metrics` */
  metric: string;
  /** a value at or under this is good; at or under `poor`, it needs work; over it, poor */
  good: number;
  poor: number;
}

/** In the order of the table. The limits are Google's Core Web Vitals; TBT is Lighthouse's pair. The words that say them are `COPY.performance.vital`. */
const VITALS: readonly Vital[] = [
  { key: 'lcp', metric: 'lcpMs', good: CWV_GOOD.lcpMs, poor: 4000 },
  { key: 'cls', metric: 'cls', good: CWV_GOOD.cls, poor: 0.25 },
  { key: 'inp', metric: 'inpMs', good: 200, poor: 500 },
  { key: 'ttfb', metric: 'ttfbMs', good: 800, poor: 1800 },
  { key: 'tbt', metric: 'tbtMs', good: 200, poor: 600 },
];

/** INP and TBT are measures only when a page pass has a value; the others have a row whatever the passes hold. */
const ALWAYS_SHOWN: ReadonlySet<VitalKey> = new Set(['lcp', 'cls', 'ttfb']);
const vitalOf = (key: VitalKey): Vital => VITALS.find((v) => v.key === key) as Vital;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const valueOf = (p: PageResult, vital: Vital): number | null => {
  const value = p.metrics[vital.metric];
  return isNumber(value) ? value : null;
};

function worstOf(passes: readonly PageResult[], vital: Vital): number | null {
  const values = passes.map((p) => valueOf(p, vital)).filter(isNumber);
  return values.length === 0 ? null : Math.max(...values);
}

function bandOf(value: number | null, vital: Vital): Band | null {
  if (value === null) return null;
  if (value <= vital.good) return 'good';
  return value <= vital.poor ? 'needs-work' : 'poor';
}

const fmtValue = (vital: Vital, value: number): string => (vital.key === 'cls' ? fmtMetric('cls', value) : fmtMs(value));

function bandWord(band: Band | null): string {
  if (band === null) return `<span class="bw bw-none">${e(COPY.performance.notMeasured)}</span>`;
  return `<span class="bw" data-band-word="${band}">${e(COPY.performance.word[band])}</span>`;
}

/** The value at each screen size of the run, one line each, hidden by the width select when another size is chosen. */
function perWidth(passes: readonly PageResult[], vital: Vital, widths: readonly number[]): string {
  if (widths.length < 2) return '';
  return widths
    .map((w) => {
      const value = worstOf(passes.filter((p) => p.viewport === w), vital);
      return `<span class="pw" data-w="${e(w)}">${e(`${w} px: ${value === null ? COPY.performance.notMeasured : fmtValue(vital, value)}`)}</span>`;
    })
    .join('');
}

function measureRow(vital: Vital, passes: readonly PageResult[], widths: readonly number[]): string {
  const copy = COPY.performance.vital[vital.key];
  const worst = worstOf(passes, vital);
  const value = worst === null ? `<span class="muted">${e(COPY.performance.notMeasured)}</span>` : e(fmtValue(vital, worst));
  return `<tr data-vital="${vital.key}"><th scope="row">${e(copy.name)}</th><td>${e(copy.plain)}</td><td>${e(COPY.performance.limitLine(copy.good, copy.poor))}</td><td class="n">${value}${perWidth(passes, vital, widths)}</td><td>${bandWord(bandOf(worst, vital))}</td></tr>`;
}

function measureTable(vitals: readonly Vital[], passes: readonly PageResult[], widths: readonly number[]): string {
  const { cols } = COPY.performance;
  const head = `<thead><tr><th scope="col">${e(cols.measure)}</th><th scope="col">${e(cols.meaning)}</th><th scope="col">${e(cols.limits)}</th><th scope="col" class="n">${e(cols.worst)}</th><th scope="col">${e(cols.verdict)}</th></tr></thead>`;
  return scrollTable('Measures table', `<table class="m"><caption>${e(COPY.performance.measuresCaption)}</caption>${head}<tbody>${vitals.map((v) => measureRow(v, passes, widths)).join('')}</tbody></table>`);
}

interface Group {
  label: string;
  worst: ReadonlyMap<VitalKey, number | null>;
}

/** A route, or a URL for a crawl of one pattern route, with the worst of each measure over its passes. */
function groupsOf(passes: readonly PageResult[], vitals: readonly Vital[], byUrl: boolean): Group[] {
  const byLabel = new Map<string, PageResult[]>();
  for (const p of passes) {
    const label = byUrl ? urlPath(p) : p.route;
    byLabel.set(label, [...(byLabel.get(label) ?? []), p]);
  }
  return [...byLabel.entries()].map(([label, list]) => ({ label, worst: new Map(vitals.map((v) => [v.key, worstOf(list, v)] as const)) }));
}

function urlPath(p: PageResult): string {
  try {
    const parsed = new URL(p.url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return p.url;
  }
}

function groupRow(group: Group, vitals: readonly Vital[]): string {
  const cells = vitals
    .map((v) => {
      const value = group.worst.get(v.key) ?? null;
      return `<td data-vital="${v.key}">${bandWord(bandOf(value, v))}${value === null ? '' : ` <span class="val">${e(fmtValue(v, value))}</span>`}</td>`;
    })
    .join('');
  return `<tr><th scope="row"><code>${e(group.label)}</code></th>${cells}</tr>`;
}

function groupTable(groups: readonly Group[], vitals: readonly Vital[], byUrl: boolean, label: string, caption?: string): string {
  const first = byUrl ? COPY.performance.cols.url : COPY.performance.cols.route;
  const heads = vitals.map((v) => `<th scope="col">${e(COPY.performance.vital[v.key].name.split(':')[0] ?? v.key)}</th>`).join('');
  const head = `<thead><tr><th scope="col">${e(first)}</th>${heads}</tr></thead>`;
  const title = caption === undefined ? '' : `<caption>${e(caption)}</caption>`;
  return scrollTable(label, `<table class="m vtable">${title}${head}<tbody>${groups.map((g) => groupRow(g, vitals)).join('')}</tbody></table>`);
}

const isNotGood = (group: Group, vitals: readonly Vital[]): boolean => vitals.some((v) => {
  const band = bandOf(group.worst.get(v.key) ?? null, v);
  return band !== null && band !== 'good';
});
const isMeasured = (group: Group): boolean => [...group.worst.values()].some((value) => value !== null);

export function vitalsPanel(ctx: PageCtx): string {
  const hint = { hint: COPY.hint.vitals };
  const passes = ctx.report.pages.filter((p) => p.kind === 'page' && p.skipped === undefined);
  if (passes.length === 0) return panel(COPY.performance.vitalsTitle, '<p>No vitals were measured in this run.</p>', hint);
  const measured = (v: Vital): boolean => passes.some((p) => valueOf(p, v) !== null);
  const vitals = VITALS.filter((v) => ALWAYS_SHOWN.has(v.key) || measured(v));
  const widths = [...new Set(passes.map((p) => p.viewport))].sort((a, b) => a - b);
  const byUrl = new Set(passes.map((p) => p.url)).size > new Set(passes.map((p) => p.route)).size;
  const groups = groupsOf(passes, vitals, byUrl).filter(isMeasured);
  const notGood = groups.filter((g) => isNotGood(g, vitals));
  const good = groups.filter((g) => !isNotGood(g, vitals));
  const unit = byUrl ? 'URL' : 'route';
  const inpNote = measured(vitalOf('inp')) ? '' : `<p data-part="inp-note" class="note">${e(COPY.performance.inpNote)}</p>`;
  const problems = notGood.length === 0 ? '' : groupTable(notGood, vitals, byUrl, 'Problems table', COPY.performance.problemCaption(notGood.length, unit));
  const fold =
    good.length === 0 ? '' : `<details data-part="perf-clean"><summary>${e(COPY.performance.cleanFold(good.length, unit))}</summary>${groupTable(good, vitals, byUrl, 'Good table')}</details>`;
  const intro = `<p class="intro">${e(COPY.performance.vitalsIntro)}</p>`;
  return panel(COPY.performance.vitalsTitle, `${intro}${measureTable(vitals, passes, widths)}${inpNote}${problems}${fold}`, hint);
}

/** What each measure means, in a fold that does not print. INP is explained even when it was not measured; TBT only when it was. */
export function glossary(ctx: PageCtx): string {
  const passes = ctx.report.pages.filter((p) => p.kind === 'page' && p.skipped === undefined);
  const shown = VITALS.filter((v) => v.key !== 'tbt' || passes.some((p) => valueOf(p, v) !== null));
  const entries = shown
    .map((v) => {
      const copy = COPY.performance.vital[v.key];
      return `<div><dt>${e(copy.name)}</dt><dd>${e(copy.plain)} ${e(COPY.performance.limitLine(copy.good, copy.poor))}</dd></div>`;
    })
    .join('');
  return `<details data-part="glossary" class="glossary no-print"><summary>${e(COPY.performance.glossaryTitle)}</summary><dl>${entries}</dl><p class="muted">${e(COPY.performance.glossaryNoPrint)}</p></details>`;
}
