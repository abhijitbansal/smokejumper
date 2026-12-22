// The settings and flags that make a run look at less or judge more softly than another (D419). A setting one of the runs did not
// store is not a change: an older run stored fewer of them.
import { defaultChecks } from '@smokejumper/checks';
import { lookedOf } from '@smokejumper/core';
import { type CoverageCause, type CoverageChange, type CoverageEffect } from '@smokejumper/report';
import { changeOf, REVERSE } from './coverage-change';
import { SETTING_DIRECTIONS, type Direction } from './coverage-direction';
import type { RunRec, SettingList } from './record';
import { storedGlobsMatcher } from './stored-globs';

/** The value of a stored setting as it was: undefined when the run has none, or the text is cut or no JSON. */
function valueOf(run: RunRec, key: string): unknown {
  const text = run.settings?.get(key);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The entries of a list setting: the stored ones, else read from the one-line value of a report that stored none. */
export function listOf(run: RunRec, key: string): SettingList | null {
  const stored = run.settingItems.get(key);
  if (stored !== undefined) return stored;
  const value = valueOf(run, key);
  if (!Array.isArray(value)) return null;
  return { items: value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))), complete: true };
}

/** The entries `after` has and `before` has not; none when `before` is not whole, because a missing one may be past its cut. */
export function entriesPutIn(before: SettingList, after: SettingList, keyOf: (item: string) => string = (item) => item): string[] {
  if (!before.complete) return [];
  const had = new Set(before.items.map(keyOf));
  return [...new Set(after.items.map(keyOf))].filter((item) => !had.has(item));
}

/**
 * Whether the stored entries of a list setting differ, for two one-line values that are cut to the same text. Only between two runs
 * that stored them; a run also writes a hash of the whole value into a cut one, so its values differ by themselves.
 */
export function entriesDiffer(a: RunRec, b: RunRec, key: string): boolean {
  const [x, y] = [a.settingItems.get(key), b.settingItems.get(key)];
  return x !== undefined && y !== undefined && (x.complete !== y.complete || JSON.stringify(x.items) !== JSON.stringify(y.items));
}

/** An ignore rule of the config by what it matches: another reason ignores the same findings. */
function ignoreName(item: string): string {
  try {
    const { check, rule, route, match } = JSON.parse(item) as Record<string, unknown>;
    return [check, rule, route, match].filter((part) => typeof part === 'string').join(' ');
  } catch {
    return item;
  }
}

interface Sided {
  key: string;
  then: RunRec;
  now: RunRec;
  /** `Routes.excluded` */
  excluded: readonly string[];
}

/** A glob of `exclude` or `crawl.exclude` that names a route already told as left out or back. */
function isSaid({ key, excluded }: Sided, entry: string): boolean {
  if (key !== 'exclude' && key !== 'crawl.exclude') return false;
  const named = storedGlobsMatcher([entry]);
  return excluded.some((path) => named(path) === true);
}

type ListDirection = 'added-less' | 'removed-less' | 'added-softer' | 'removed-softer';

/**
 * Whether a glob of `exclude` took nothing from `run`, which has it: the run says all it left out, and the glob names none of it
 * (D423). False when that cannot be told: an older report, a cut list, a glob that is not stored or not matched here.
 */
function leftNothing({ excluded, asked }: RunRec, glob: string): boolean {
  if (excluded === null || excluded.partial) return false;
  const named = storedGlobsMatcher([glob]);
  const routes = (asked?.specs ?? []).filter((s) => s.run === 'excluded').map((s) => s.route);
  return [...excluded.paths, ...routes].every((path) => named(path) === false);
}

/** Both directions of a list setting: what one side of the change is, and its reverse. */
function listChanges(sided: Sided, direction: ListDirection): CoverageChange[] {
  const { key, then, now } = sided;
  const [before, after] = [listOf(then, key), listOf(now, key)];
  if (before === null || after === null) return [];
  const keyOf = key === 'ignore' ? ignoreName : undefined;
  const fresh = (entries: string[]): string[] => entries.filter((entry) => !isSaid(sided, entry));
  const [put, taken] = [fresh(entriesPutIn(before, after, keyOf)), fresh(entriesPutIn(after, before, keyOf))];
  const idleIn = (run: RunRec) => (entry: string): boolean => key === 'exclude' && leftNothing(run, entry);
  const [added, removed] = [put.filter((e) => !idleIn(now)(e)), taken.filter((e) => !idleIn(then)(e))];
  const idle = [...put.filter(idleIn(now)), ...taken.filter(idleIn(then))];
  const effect = direction === 'added-softer' || direction === 'removed-softer' ? 'softer' : 'less';
  const [worse, better] = direction === 'removed-less' || direction === 'removed-softer' ? [removed, added] : [added, removed];
  const out: CoverageChange[] = [];
  if (worse.length > 0) out.push(changeOf({ effect, kind: 'setting', subject: key }, worse));
  if (better.length > 0) out.push(changeOf({ effect: REVERSE[effect], kind: 'setting', subject: key }, better));
  if (idle.length > 0) out.push(changeOf({ effect: 'neutral', kind: 'setting', subject: key }, idle));
  return out;
}

type Scalar = 'lower-less' | 'higher-softer' | 'off-softer' | 'off-less';

/** The effect of a value that changed, or null when it did not or cannot be read. */
function scalarEffect(direction: Scalar, then: unknown, now: unknown): CoverageEffect | null {
  if (direction === 'off-less') {
    if ((then === 'off') === (now === 'off') || then === undefined || now === undefined) return null;
    return now === 'off' ? 'less' : 'more';
  }
  if (direction === 'off-softer') {
    if (typeof then !== 'boolean' || typeof now !== 'boolean' || then === now) return null;
    return now ? 'stricter' : 'softer';
  }
  if (typeof then !== 'number' || typeof now !== 'number' || then === now) return null;
  if (direction === 'lower-less') return now < then ? 'less' : 'more';
  return now > then ? 'softer' : 'stricter';
}

function scalarChanges({ key, then, now }: Sided, direction: Scalar): CoverageChange[] {
  const effect = scalarEffect(direction, valueOf(then, key), valueOf(now, key));
  if (effect === null) return [];
  return [{ effect, kind: 'setting', subject: key, count: 1, names: [], then: then.settings?.get(key) as string, now: now.settings?.get(key) as string }];
}

function changesOfSetting(sided: Sided, direction: Direction): CoverageChange[] {
  switch (direction) {
    case 'listed':
      return [];
    case 'added-less':
    case 'removed-less':
    case 'added-softer':
    case 'removed-softer':
      return listChanges(sided, direction);
    default:
      return scalarChanges(sided, direction);
  }
}

/** What the route changes already say: each is one change, not two. */
export interface Said {
  causes: ReadonlySet<CoverageCause>;
  excluded: readonly string[];
}

/** A default in both runs that two tool versions give another value: the tool changed it, and nobody else (D423). */
function ofTheTool(change: CoverageChange, then: RunRec, now: RunRec): boolean {
  return then.toolVersion !== now.toolVersion && then.settingDefaults.has(change.subject) && now.settingDefaults.has(change.subject);
}

/** A lower page limit took something away only when the crawl that had it reached it (D423). */
function neverReached({ subject, effect }: CoverageChange, then: RunRec, now: RunRec): boolean {
  return subject === 'crawl.maxPages' && !(effect === 'less' ? now : then).crawlCut;
}

function weighed(change: CoverageChange, then: RunRec, now: RunRec): CoverageChange {
  if (ofTheTool(change, then, now)) return { ...change, effect: 'neutral', cause: 'tool-default' };
  return neverReached(change, then, now) ? { ...change, effect: 'neutral' } : change;
}

export function settingChanges(then: RunRec, now: RunRec, { causes, excluded }: Said): CoverageChange[] {
  const bothCrawl = then.crawl && now.crawl;
  return Object.entries(SETTING_DIRECTIONS).flatMap(([key, direction]) => {
    if (key.startsWith('crawl.') && !bothCrawl) return [];
    if (key === 'crawl.maxPages' && causes.has('page-limit')) return [];
    return changesOfSetting({ key, then, now, excluded }, direction).map((change) => weighed(change, then, now));
  });
}

function flagChange(flag: string, then: boolean, now: boolean, turnsOffRules = false): CoverageChange[] {
  if (then === now) return [];
  const [set, unset] = turnsOffRules ? (['less', 'more'] as const) : (['softer', 'stricter'] as const);
  return [{ effect: now ? set : unset, kind: 'flag', subject: flag, count: 1, names: [] }];
}

/** The rules a run with `--dev-server` leaves out and another does not (`CheckPlugin.rulesOff`). */
function devServerRules(): ReadonlySet<string> {
  const without = new Set(lookedOf(defaultChecks, { devServer: false }).rulesOff);
  return new Set(lookedOf(defaultChecks, { devServer: true }).rulesOff.filter((rule) => !without.has(rule)));
}

/** The rules that differ between the two runs because one had `--dev-server`: they are told as the flag, once (D423). */
export function rulesOfDevServer(then: RunRec, now: RunRec): ReadonlySet<string> {
  if (then.devServer === now.devServer || !then.recorded || !now.recorded) return new Set();
  const [has, lacks] = now.devServer ? [now, then] : [then, now];
  return new Set([...devServerRules()].filter((rule) => has.looked.rulesOff.has(rule) && !lacks.looked.rulesOff.has(rule)));
}

/** `told`: `rulesOfDevServer`; a flag that stands for rules says that something was not checked, not only judged. */
export function flagChanges(then: RunRec, now: RunRec, told: ReadonlySet<string>): CoverageChange[] {
  const judge = then.noJudge === null || now.noJudge === null ? [] : flagChange('--no-judge', then.noJudge, now.noJudge);
  return [...flagChange('--dev-server', then.devServer, now.devServer, told.size > 0), ...judge];
}
