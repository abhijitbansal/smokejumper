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
  /** false when the command makes no model client whatever the flags say (`baseline`); absent: `--no-model` among the flags decides */
  callsModel?: boolean;
}

/**
 * The environment variables that change a run, by name. One fixed list of names (the key variable is the one the config names, so
 * `model.apiKeyEnv` adds its own): a name is stored only when it is set and the run read it, and no value ever is. The model key is
 * read unless the run is `--no-model` or its command calls no model. `PREVIEW_URL` is the variable the template of `init` reads for
 * `baseURL`: it counts only when the project's config address is that address.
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
    env: envNamesOf(input),
  };
}

const isSet = (env: RunConfigInput['env'], name: string): boolean => (env[name] ?? '').trim() !== '';

/** The two addresses are the same address: `https://a.test` and `https://a.test/` are, and so is a value that is no address only when it is the same text. */
function sameAddress(a: string, b: string): boolean {
  const bare = (text: string): string => {
    try {
      return new URL(text.trim()).href.replace(/\/+$/, '');
    } catch {
      return text.trim().replace(/\/+$/, '');
    }
  };
  return bare(a) === bare(b);
}

/** A variable name, as a shell takes it; `model.apiKeyEnv` can hold anything that was typed there, the key itself too. */
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** The name of the model key variable when the run read it: the config's `model.apiKeyEnv` if it is a variable name, and not with `--no-model` or a command that calls no model. */
function keyVariableOf(input: RunConfigInput): string | null {
  const name = input.config.model.apiKeyEnv;
  const off = input.callsModel === false || input.flags.some((f) => f.flag === '--no-model');
  return off || !ENV_NAME_PATTERN.test(name) ? null : name;
}

/** The names of the variables that were set and read by this run, the fixed ones in the order of their list, then a key variable of another name. */
function envNamesOf(input: RunConfigInput): string[] {
  const key = keyVariableOf(input);
  const read = (name: string): boolean => {
    if (!isSet(input.env, name)) return false;
    if (name === 'SMOKEJUMPER_API_KEY') return key === name;
    if (name === 'PREVIEW_URL') return input.scope === 'project' && sameAddress(input.env[name] as string, input.config.baseURL);
    return true;
  };
  const names: string[] = RUN_ENV_NAMES.filter(read);
  if (key !== null && !(RUN_ENV_NAMES as readonly string[]).includes(key) && isSet(input.env, key)) names.push(key);
  return names;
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
    const state = stateOf(row, raw, ctx);
    // the default is stored with a changed setting, so a page drawn later shows the default of the tool that made the run
    const beside = state === 'changed' ? { default: settingText(row, row.default, mode, ctx) } : {};
    const items = itemsOf(raw, mode, ctx);
    out.push({ key: row.path, value: settingText(row, raw, mode, ctx), state, ...beside, ...(items === null ? {} : { items }) });
  }
  return out;
}

/**
 * The entries of a setting that is a list and is stored as its values or names, each with the secrets out (D419); null for every
 * other setting. A comparison reads them: the one-line value is cut, and an entry past the cut would be lost.
 */
function itemsOf(raw: unknown, mode: Mode, ctx: Ctx): string[] | null {
  if (mode === 'names') return typeof raw === 'string' ? null : namesOf(raw).map(ctx.scrub);
  if (mode !== 'value' || !Array.isArray(raw)) return null;
  return raw.map((item) => (typeof item === 'string' ? ctx.scrub(item) : JSON.stringify(scrubLeaves(item, ctx.scrub))));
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
