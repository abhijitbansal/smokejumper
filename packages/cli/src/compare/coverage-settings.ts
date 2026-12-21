// The settings and flags that make a run look at less or judge more softly than another (D419). A setting one of the runs did not
// store is not a change: an older run stored fewer of them.
import { type CoverageCause, type CoverageChange, type CoverageEffect } from '@smokejumper/report';
import { changeOf, REVERSE } from './coverage-change';
import { SETTING_DIRECTIONS, type Direction } from './coverage-direction';
import type { RunRec, SettingList } from './record';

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
}

/** Both directions of a list setting: what one side of the change is, and its reverse. */
function listChanges({ key, then, now }: Sided, direction: 'added-less' | 'removed-less' | 'added-softer'): CoverageChange[] {
  const [before, after] = [listOf(then, key), listOf(now, key)];
  if (before === null || after === null) return [];
  const keyOf = key === 'ignore' ? ignoreName : undefined;
  const [added, removed] = [entriesPutIn(before, after, keyOf), entriesPutIn(after, before, keyOf)];
  const effect = direction === 'added-softer' ? 'softer' : 'less';
  const [worse, better] = direction === 'removed-less' ? [removed, added] : [added, removed];
  const out: CoverageChange[] = [];
  if (worse.length > 0) out.push(changeOf({ effect, kind: 'setting', subject: key }, worse));
  if (better.length > 0) out.push(changeOf({ effect: REVERSE[effect], kind: 'setting', subject: key }, better));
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
      return listChanges(sided, direction);
    default:
      return scalarChanges(sided, direction);
  }
}

/** The setting that a route told as gone or new already says: it is one change, not two. */
const SAID_BY: Readonly<Record<string, CoverageCause>> = { exclude: 'exclude', 'crawl.exclude': 'exclude', 'crawl.maxPages': 'page-limit' };

export function settingChanges(then: RunRec, now: RunRec, causes: ReadonlySet<CoverageCause>): CoverageChange[] {
  const bothCrawl = then.crawl && now.crawl;
  return Object.entries(SETTING_DIRECTIONS).flatMap(([key, direction]) => {
    if (key.startsWith('crawl.') && !bothCrawl) return [];
    const said = SAID_BY[key];
    if (said !== undefined && causes.has(said)) return [];
    return changesOfSetting({ key, then, now }, direction);
  });
}

function flagChange(flag: string, then: boolean, now: boolean): CoverageChange[] {
  return then === now ? [] : [{ effect: now ? 'softer' : 'stricter', kind: 'flag', subject: flag, count: 1, names: [] }];
}

export function flagChanges(then: RunRec, now: RunRec): CoverageChange[] {
  const judge = then.noJudge === null || now.noJudge === null ? [] : flagChange('--no-judge', then.noJudge, now.noJudge);
  return [...flagChange('--dev-server', then.devServer, now.devServer), ...judge];
}
