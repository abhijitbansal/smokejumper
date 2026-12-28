import { COMPARE_CONFIG_MAX, COMPARE_LIST_MAX, COPY, type CompareNote, type ComparedRun, type SizeSaid, type SizesChanged } from '@smokejumper/report';
import { siteKey } from '../provenance/shown';
import { entriesDiffer, entriesPutIn, listOf } from './coverage-settings';
import { gotAsFar } from './looked';
import type { RunRec } from './record';
import { nowNamed } from './renames';
import type { Comparison } from './rule';

const NOT_SET = '(not set)';

const minorOf = (version: string): string | null => /^(\d+)\.(\d+)/.exec(version)?.slice(1, 3).join('.') ?? null;

/** Whether the major or minor version of the tool differs: the lists then stand under "the tool changed", with no `compare:` line (28). A patch or a pre-release does not. */
export function toolChanged(a: string, b: string): boolean {
  const [x, y] = [minorOf(a), minorOf(b)];
  return x === null || y === null ? a !== b : x !== y;
}

/** The widths the run checked pages at: a pass that was skipped, refused or redirected as expected checked nothing. */
const widthsOf = (rec: RunRec): number[] => [...new Set(rec.pages.filter((p) => !p.skipped && !p.refused && !p.redirected).map((p) => p.viewport))].sort((a, b) => a - b);

const sizeOf = (rec: RunRec, width: number): SizeSaid => ({ width, name: COPY.sizes.name(width, rec.screens) });

/** The widths both runs used whose recorded height differs; a run made before 0.4 recorded none, so nothing is said of it. */
function resizedOf(then: RunRec, now: RunRec, shared: readonly number[]): SizesChanged['resized'] {
  const heightIn = (rec: RunRec, width: number): number | undefined => rec.screens.find((s) => s.width === width)?.height;
  return shared.flatMap((width) => {
    const [was, is] = [heightIn(then, width), heightIn(now, width)];
    return was === undefined || is === undefined || was === is ? [] : [{ ...sizeOf(now, width), then: was, now: is }];
  });
}

/** The screen sizes the two runs did not share (D411), or null when they used the same ones. */
export function sizesChanged(then: RunRec, now: RunRec): SizesChanged | null {
  const [was, is] = [widthsOf(then), widthsOf(now)];
  const added = is.filter((w) => !was.includes(w)).map((w) => sizeOf(now, w));
  const removed = was.filter((w) => !is.includes(w)).map((w) => sizeOf(then, w));
  const resized = resizedOf(then, now, is.filter((w) => was.includes(w)));
  return added.length + removed.length + resized.length === 0 ? null : { added, removed, resized };
}

/** Why a comparison of `then` with `now` may not mean what it seems to; in a fixed order, each once. */
export function notesOf(then: RunRec, now: RunRec): CompareNote[] {
  const notes: Array<[boolean, CompareNote]> = [
    [toolChanged(then.toolVersion, now.toolVersion), 'tool-version'],
    [siteKey(then.baseURL) !== siteKey(now.baseURL), 'base-url'],
    [then.command !== now.command, 'command'],
    [then.verdict === 'INCOMPLETE' || now.verdict === 'INCOMPLETE', 'incomplete'],
    [then.crawlAuth !== now.crawlAuth, 'auth'],
    [then.httpAccess !== now.httpAccess, 'http-access'],
    [then.devServer !== now.devServer, 'dev-server'],
    [sizesChanged(then, now) !== null, 'viewports'],
    [!then.recorded || !now.recorded, 'no-record'],
  ];
  return notes.filter(([on]) => on).map(([, note]) => note);
}

type ConfigRow = NonNullable<ComparedRun['config']>['rows'][number];

/** The entries of a list setting that were put in and taken out (D419); nothing for a setting that is no list in both runs. */
function entriesOf(then: RunRec, now: RunRec, key: string): Pick<ConfigRow, 'added' | 'removed'> {
  const [before, after] = [listOf(then, key), listOf(now, key)];
  if (before === null || after === null) return {};
  return { added: entriesPutIn(before, after).slice(0, COMPARE_LIST_MAX), removed: entriesPutIn(after, before).slice(0, COMPARE_LIST_MAX) };
}

/** The settings of `run.config` that differ, by key; null when either run stored none. At most 30 rows, `total` counts all. */
export function configRows(then: RunRec, now: RunRec): ComparedRun['config'] {
  if (then.settings === null || now.settings === null) return null;
  const keys = [...new Set([...then.settings.keys(), ...now.settings.keys()])].sort();
  const rows = keys
    .map((key) => ({ key, now: now.settings?.get(key) ?? NOT_SET, then: then.settings?.get(key) ?? NOT_SET }))
    .filter((row) => row.now !== row.then || entriesDiffer(then, now, row.key));
  return { rows: rows.slice(0, COMPARE_CONFIG_MAX).map((row) => ({ ...row, ...entriesOf(then, now, row.key) })), total: rows.length };
}

const passId = (p: { route: string; path: string; viewport: number }): string => `${p.route}\n${p.path}\n${p.viewport}`;
const pageOnly = (p: { route: string; path: string }): string => `${p.route}\n${p.path}`;

/** A flow is a spec and a flow id: two specs of one route can have a flow of one id. */
const flowId = (f: { route: string; specId: string; flowId: string; viewport: number }): string => `${f.route}\n${f.specId}\n${f.flowId}\n${f.viewport}`;

/** The flows of the earlier run that this one did not get as far in, counted once each whatever the number of widths: route, spec and flow id. */
function flowsLost(then: RunRec, now: RunRec): number {
  const nowFlows = new Map(now.flows.map((f) => [flowId(f), f] as const));
  // a renamed flow is looked up under its new name: it did run as far (D423)
  const named = nowNamed(then.asked, now.asked);
  const lost = then.flows.filter((f) => f.reached !== null && !gotAsFar(nowFlows.get(flowId(named(f))), f));
  return new Set(lost.map((f) => `${f.route}\n${f.specId}\n${f.flowId}`)).size;
}

/**
 * The routes on which a list was cut by its own limit in either run: a page pass that names a capped rule or check, or a finding
 * whose nodes were dropped or whose list of addresses is full (the same marks as `isCut` of `looked.ts` reads).
 */
function routesCut(then: RunRec, now: RunRec): number {
  const routes = [then, now].flatMap((run) => [...run.pages.filter((p) => p.capped.length > 0).map((p) => p.route), ...run.findings.filter((f) => f.omitted || f.pathsCut).map((f) => f.route)]);
  return new Set(routes).size;
}

/**
 * What the earlier run had that this one did not: `pages` (a page, at any width, that this run did not load), `widths` (the screen sizes
 * at which this run did not load a page that it did load at another size, each size once), `flows` (a flow it started that this run did
 * not get as far in, each flow once), `checks` (a check that did not run), `rules` (a rule that is off in this run and was on then),
 * `cut` (the routes on which a list was cut by its own limit in either run) and `problems` (those that could not be called fixed for
 * it). A sign-in or HTTP access that differs is a note, not a count.
 */
export function notCheckedOf(then: RunRec, now: RunRec, comparison: Pick<Comparison, 'notChecked'>): ComparedRun['notChecked'] {
  const loaded = (p: RunRec['pages'][number]): boolean => p.kind === 'page' && !p.skipped && !p.refused && !p.redirected;
  const had = now.pages.filter(loaded);
  const nowPasses = new Set(had.map(passId));
  const nowPages = new Set(had.map(pageOnly));
  const before = then.pages.filter(loaded);
  const gone = new Map(before.filter((p) => !nowPasses.has(passId(p))).map((p) => [passId(p), p]));
  const pages = new Set([...gone.values()].filter((p) => !nowPages.has(pageOnly(p))).map(pageOnly)).size;
  const widths = new Set([...gone.values()].filter((p) => nowPages.has(pageOnly(p))).map((p) => p.viewport)).size;
  const checks = [...then.looked.checks].filter((c) => !now.looked.checks.has(c)).length;
  const rules = [...now.looked.rulesOff].filter((rule) => !then.looked.rulesOff.has(rule)).length;
  return { problems: comparison.notChecked, pages, widths, checks, flows: flowsLost(then, now), rules, cut: routesCut(then, now) };
}
