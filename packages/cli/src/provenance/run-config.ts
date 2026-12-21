// What a report keeps of the config, the command line and the environment of a run (v0.4 design, section 3). A report is made to be
// sent to somebody, so the rule is an allowlist and not a filter: a setting is shown as its row of `CONFIG_REFERENCE` says, a flag
// as its row of `FLAG_REFERENCE` says, a value with no row is never stored, and the environment is a fixed list of names. Each
// text goes through the known secrets of the session first; `buildReport` redacts it by shape and only then cuts it.
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { RunConfig } from '@smokejumper/core';
import { CONFIG_REFERENCE, type ConfigReportMode, type ConfigRow, type ResolvedConfig } from '@smokejumper/spec';
import { FLAG_REFERENCE, type FlagRow } from '../flag-reference';
import type { GivenFlag } from '../given-flags';
import { scrubberFor, type Scrub } from './known-secrets';
import { countShown, originOf, pathShown } from './shown';

/**
 * What the run is of. `project`: the project's own run or crawl, all of its setup. `elsewhere`: a crawl of another site, which
 * stores only what its rows mark as behaviour and no file name. `none`: a crawl with no config file, which stores the defaults.
 */
export type RunScope = 'project' | 'elsewhere' | 'none';

export interface RunConfigInput {
  /** the config the run used: the environment's headers applied, the base address of a flag or a crawl in place */
  config: ResolvedConfig;
  scope: RunScope;
  /** the flags the user typed (`givenFlags`) */
  flags: readonly GivenFlag[];
  env: Readonly<Record<string, string | undefined>>;
  /** the known secrets of the session (`knownSecrets`) */
  secrets: readonly string[];
  /** the home directories of the user, which a stored text writes as `~` */
  homes?: readonly string[];
}

/**
 * The environment variables that change a run, by name. One fixed list: a name is stored only when it is on it and set, and no value
 * ever is. `PREVIEW_URL` is the variable the template of `init` reads for `baseURL`.
 */
export const RUN_ENV_NAMES = [
  'SMOKEJUMPER_HEADERS',
  'SMOKEJUMPER_APP_VERSION',
  'SMOKEJUMPER_RUN_ID',
  'SMOKEJUMPER_RUN_ID_HOST',
  'SMOKEJUMPER_BROWSER_WS',
  'SMOKEJUMPER_BROWSER_CDP_PORT',
  'SMOKEJUMPER_API_KEY',
  'PREVIEW_URL',
] as const;

/** The rows whose value is shown as text only when it is their default: a name that differs may be the key itself, so only `set` is stored (S5). */
const DEFAULT_ONLY_ROWS: ReadonlySet<string> = new Set(['model.apiKeyEnv']);

type Mode = ConfigReportMode | 'count';
type Setting = RunConfig['settings'][number];

interface Ctx {
  root: string;
  scrub: Scrub;
}

export function runConfigOf(input: RunConfigInput): RunConfig {
  const scrub = scrubberFor(input.secrets, input.homes ?? []);
  const ctx: Ctx = { root: input.config.root, scrub };
  return {
    file: input.scope === 'project' && input.config.file !== null ? scrub(basename(input.config.file)) : null,
    settings: settingsOf(input.config, input.scope, ctx),
    flags: flagsOf(input.flags, input.scope, ctx),
    env: RUN_ENV_NAMES.filter((name) => (input.env[name] ?? '').trim() !== ''),
  };
}

function valueAt(config: ResolvedConfig, path: string): unknown {
  return path.split('.').reduce<unknown>((at, key) => (at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined), config);
}

const isEmptyRecord = (raw: unknown): boolean => raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 0;

function settingsOf(config: ResolvedConfig, scope: RunScope, ctx: Ctx): Setting[] {
  const out: Setting[] = [];
  for (const row of CONFIG_REFERENCE) {
    if (scope === 'elsewhere' && row.elsewhere === 'none') continue;
    // a setting the schema leaves out when it is the default (`http.ignoreHTTPSErrors`) is shown as its default
    const raw = valueAt(config, row.path) ?? row.default;
    if (raw === undefined || (row.noDefault === true && isEmptyRecord(raw))) continue;
    const mode: Mode = scope === 'elsewhere' && row.elsewhere === 'count' ? 'count' : row.report;
    out.push({ key: row.path, value: settingText(row, raw, mode, ctx), state: stateOf(row, raw, ctx) });
  }
  return out;
}

/** `set` for a setting with no fixed default, else whether it equals its default (a path by where it points, the rest as it is written). */
function stateOf(row: ConfigRow, raw: unknown, ctx: Ctx): Setting['state'] {
  if (row.noDefault === true) return 'set';
  const same = row.report === 'path' ? pathShown(raw, ctx.root) === pathShown(row.default, ctx.root) : isDeepStrictEqual(raw, row.default);
  return same ? 'default' : 'changed';
}

function settingText(row: ConfigRow, raw: unknown, mode: Mode, ctx: Ctx): string {
  switch (mode) {
    case 'count':
      return countShown(raw);
    case 'set':
      return 'set';
    case 'origin':
      return ctx.scrub(originOf(raw) ?? 'set');
    case 'path':
      return ctx.scrub(pathShown(raw, ctx.root));
    case 'names':
      return JSON.stringify(namesOf(raw).map(ctx.scrub));
    case 'value':
      if (DEFAULT_ONLY_ROWS.has(row.path) && raw !== row.default) return 'set';
      // the secrets go out of the strings, record keys included, before the text is escaped: an escaped secret no longer matches
      return JSON.stringify(scrubLeaves(raw, ctx.scrub));
  }
}

/** The names of a record (`auth`, `http.headers`), or the one name a setting holds (`crawl.auth`). */
function namesOf(raw: unknown): string[] {
  if (typeof raw === 'string') return [raw];
  return raw !== null && typeof raw === 'object' ? Object.keys(raw) : [];
}

function scrubLeaves(value: unknown, scrub: Scrub): unknown {
  if (typeof value === 'string') return scrub(value);
  if (Array.isArray(value)) return value.map((item) => scrubLeaves(item, scrub));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrub(key), scrubLeaves(item, scrub)]));
  return value;
}

const FLAG_ROWS: ReadonlyMap<string, FlagRow> = new Map(FLAG_REFERENCE.map((row) => [row.flag, row]));

function flagsOf(flags: readonly GivenFlag[], scope: RunScope, ctx: Ctx): RunConfig['flags'] {
  const out: RunConfig['flags'] = [];
  for (const given of flags) {
    const row = FLAG_ROWS.get(given.flag);
    if (row === undefined || (scope === 'elsewhere' && row.elsewhere === 'none')) continue;
    const mode: Mode = scope === 'elsewhere' && row.elsewhere === 'count' ? 'count' : row.report;
    out.push({ name: row.flag, value: flagText(given.value, mode, ctx) });
  }
  return out;
}

function flagText(value: GivenFlag['value'], mode: Mode, ctx: Ctx): string {
  const parts = value === true ? ['true'] : typeof value === 'string' ? [value] : [...value];
  switch (mode) {
    case 'count':
      return countShown(parts);
    case 'set':
      return 'set';
    case 'origin':
      return ctx.scrub(parts.map((part) => originOf(part) ?? 'set').join(', '));
    case 'path':
      return ctx.scrub(parts.map((part) => pathShown(part, ctx.root)).join(', '));
    case 'names':
    case 'value':
      return ctx.scrub(parts.join(', '));
  }
}
