import type { ComparePage, PageList } from '@smokejumper/report';
import { COMPARE_LIST_MAX } from '@smokejumper/report';
import { lcpGrew, transferGrew } from '../analyze/compare';
import type { NumberDelta, PageStats } from '../analyze/types';
import type { RunRec } from './record';

/** A page pass as the comparison of speed and weight reads it: the same page in two runs has the same route, path and width. */
export interface Measure {
  route: string;
  path: string;
  viewport: number;
  lcpMs: number | null;
  transferBytes: number | null;
}

/** The identity of a page pass across runs: the text `passId` and `pageId` of analyze give for it. */
export const idOf = (p: { route: string; path: string; viewport: number }): string => `${p.route}\n${p.path}\n${p.viewport}`;
/** by code unit, so the list does not depend on the locale */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The pages of an analysed run (its request logs were read), with LCP and transfer. */
export const measuresOfStats = (pages: readonly PageStats[]): Measure[] =>
  pages.map((p) => ({ route: p.route, path: p.path, viewport: p.viewport, lcpMs: p.vitals.lcpMs, transferBytes: p.didNotLoad === true ? null : p.transferBytes }));

/** The page passes that ran, from the digest: LCP is in report.json, transfer is not (it needs the request log). */
export const measuresOfRec = (rec: RunRec): Measure[] =>
  rec.pages.filter((p) => p.kind === 'page' && !p.skipped && !p.redirected && !p.beside).map((p) => ({ route: p.route, path: p.path, viewport: p.viewport, lcpMs: p.lcpMs, transferBytes: null }));

function delta(current: number | null, previous: number | null): NumberDelta | null {
  return current === null || previous === null ? null : { current, previous, delta: current - previous };
}

/** How far `worse` is over `better` in LCP and transfer, for the order of a list: the biggest rise first. */
const rise = (worse: number | null, better: number | null): number => (worse === null || better === null ? Number.NEGATIVE_INFINITY : worse - better);

interface Pair {
  now: Measure;
  then: Measure;
}

/** The metrics of `grew` that went the wrong way from `better` to `worse`, with `lcpGrew` and `transferGrew` of analyze (D337). */
function grown(worse: Measure, better: Measure): Array<'lcp' | 'transfer'> {
  const out: Array<'lcp' | 'transfer'> = [];
  if (lcpGrew(delta(worse.lcpMs, better.lcpMs))) out.push('lcp');
  if (transferGrew(delta(worse.transferBytes, better.transferBytes))) out.push('transfer');
  return out;
}

const rowOf = ({ now, then }: Pair, changed: Array<'lcp' | 'transfer'>): ComparePage => ({
  route: now.route,
  path: now.path,
  viewport: now.viewport,
  before: { lcpMs: then.lcpMs, transferBytes: then.transferBytes },
  now: { lcpMs: now.lcpMs, transferBytes: now.transferBytes },
  changed,
});

function listOf(pairs: Array<{ pair: Pair; changed: Array<'lcp' | 'transfer'>; lcp: number; transfer: number }>): PageList {
  const sorted = [...pairs].sort((a, b) => b.lcp - a.lcp || b.transfer - a.transfer || byText(a.pair.now.path, b.pair.now.path) || a.pair.now.viewport - b.pair.now.viewport);
  return { rows: sorted.slice(0, COMPARE_LIST_MAX).map(({ pair, changed }) => rowOf(pair, changed)), total: sorted.length };
}

/**
 * The pages that got slower or heavier from `then` to `now`, and the pages that got faster or lighter: the limits of `analyze --compare`
 * (LCP 30 percent and 300 ms, transfer 25 percent and 100 KB), and faster is the same rule with the two runs swapped. A page only one
 * run has, or a value only one run has, is never a change. The biggest rise (or fall) first; at most 20 rows, `total` counts all.
 */
export function pageChanges(now: readonly Measure[], then: readonly Measure[]): { slower: PageList; faster: PageList } {
  const earlier = new Map<string, Measure>();
  for (const m of then) if (!earlier.has(idOf(m))) earlier.set(idOf(m), m);
  const slower: Parameters<typeof listOf>[0] = [];
  const faster: Parameters<typeof listOf>[0] = [];
  const seen = new Set<string>();
  for (const m of now) {
    const before = earlier.get(idOf(m));
    if (before === undefined || seen.has(idOf(m))) continue;
    seen.add(idOf(m));
    const pair = { now: m, then: before };
    const up = grown(m, before);
    if (up.length > 0) slower.push({ pair, changed: up, lcp: rise(m.lcpMs, before.lcpMs), transfer: rise(m.transferBytes, before.transferBytes) });
    const down = grown(before, m);
    if (down.length > 0) faster.push({ pair, changed: down, lcp: rise(before.lcpMs, m.lcpMs), transfer: rise(before.transferBytes, m.transferBytes) });
  }
  return { slower: listOf(slower), faster: listOf(faster) };
}
