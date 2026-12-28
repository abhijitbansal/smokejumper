/**
 * The settings of "How this run was set up": every one the report holds, grouped by section, the changed ones first. A value is
 * shown so that a reader can read it (a list as a list, `true` as "on", a number with its unit), and the text as the config writes
 * it stays in sight where the readable form drops it. All of it is text of a report: each string goes through `escapeHtml`.
 */
import type { RunConfig } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { COPY } from './copy';

type Setting = RunConfig['settings'][number];
export type SettingDocs = Readonly<Record<string, string>>;
type GroupId = keyof typeof COPY.setup.group;

/** The groups in the order of the page. `report` may not import the table of the settings (D14), so a test of `cli` holds this one to it. */
const GROUP_ORDER: readonly GroupId[] = ['pages', 'checks', 'speed', 'access', 'model', 'files', 'run', 'other'];
const GROUP_OF_KEY: ReadonlyMap<string, GroupId> = new Map<string, GroupId>([
  ['baseURL', 'pages'], ['framework', 'pages'], ['viewports', 'pages'], ['colorSchemes', 'pages'], ['exclude', 'pages'], ['crawl.maxPages', 'pages'], ['crawl.sameOrigin', 'pages'],
  ['crawl.exclude', 'pages'], ['crawl.excludeQuery', 'pages'], ['crawl.robots', 'pages'], ['capture.fullPage', 'pages'], ['capture.hide', 'pages'],
  ['ignore', 'checks'], ['apiOrigins', 'checks'],
  ['auth', 'access'], ['loginPaths', 'access'], ['http.headers', 'access'], ['http.credentials', 'access'], ['http.ignoreHTTPSErrors', 'access'], ['crawl.auth', 'access'],
  ['budget.maxUsdPerRun', 'model'],
  ['specsDir', 'files'], ['cache.dir', 'files'], ['baseline.file', 'files'], ['runsDir', 'files'], ['logs.keep', 'files'],
  ['budget.maxMinutes', 'run'], ['concurrency', 'run'], ['app.version', 'run'], ['runIdHost', 'run'], ['impact.ignore', 'run'], ['impact.global', 'run'], ['review.instructions', 'model'],
]);
const GROUP_OF_SECTION: ReadonlyMap<string, GroupId> = new Map<string, GroupId>([['checks', 'checks'], ['perf', 'speed'], ['lighthouse', 'speed'], ['model', 'model'], ['ci', 'run']]);

/** The group of a setting; a key this version does not know goes to "Other", so a report of another version loses none. */
function groupOf(key: string): GroupId {
  return GROUP_OF_KEY.get(key) ?? GROUP_OF_SECTION.get(key.split('.')[0]!) ?? 'other';
}

const UNIT_OF_KEY: ReadonlyMap<string, string> = new Map([
  ['crawl.maxPages', 'pages'], ['budget.maxMinutes', 'minutes'], ['budget.maxUsdPerRun', 'US dollars'], ['perf.unusedJsPercent', '%'],
  ['perf.oversizedImageRatio', 'times'], ['logs.keep', 'log files'], ['concurrency', 'pages at once'],
]);

/** The unit of a number: by the key, else by the end of its name (`heavyPageKb`, `slowApiMs`). */
function unitOf(key: string): string | undefined {
  return UNIT_OF_KEY.get(key) ?? (key.endsWith('Kb') ? 'KB' : key.endsWith('Ms') ? 'ms' : undefined);
}

/** The JSON a value holds, or undefined for a text that is none: `set`, `3 entries`, a path, an address, a cut value. */
function parsed(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One entry of a list or of an object: a text as it is, an object as `name: value` pairs, anything else as JSON. */
function entryText(item: unknown): string {
  if (typeof item === 'string') return item;
  if (isRecord(item)) return Object.entries(item).map(([name, v]) => `${name}: ${entryText(v)}`).join(', ');
  return JSON.stringify(item);
}

const listHtml = (entries: readonly string[]): string =>
  entries.length === 0 ? e(COPY.setup.word.none) : `<ul class="rs-list">${entries.map((entry) => `<li>${e(entry)}</li>`).join('')}</ul>`;

function readableHtml(key: string, value: string): string {
  if (value === '') return `<span class="rs-empty">${e(COPY.setup.emptyValue)}</span>`;
  const data = parsed(value);
  if (typeof data === 'boolean') return e(data ? COPY.setup.word.on : COPY.setup.word.off);
  if (Array.isArray(data)) return listHtml(data.map(entryText));
  if (isRecord(data)) return listHtml(Object.entries(data).map(([name, v]) => `${name}: ${entryText(v)}`));
  if (typeof data === 'string') return data === '' ? `<span class="rs-empty">${e(COPY.setup.emptyValue)}</span>` : e(data);
  const unit = typeof data === 'number' ? unitOf(key) : undefined;
  return e(unit === undefined ? value : `${value} ${unit}`);
}

/** The text as the config writes it, where the readable form drops it: a switch read as "on" or "off", and a list or an object. */
function rawHtml(value: string): string {
  const data = parsed(value);
  const isDropped = typeof data === 'boolean' || (Array.isArray(data) ? data.length > 0 : isRecord(data));
  return isDropped ? `<code class="rs-raw">${e(value)}</code>` : '';
}

/** The default beside a changed value. A report of another build may hold none, and then the page says so. */
function defaultHtml(s: Setting): string {
  if (s.state !== 'changed') return '';
  if (s.default === undefined) return `<span class="rs-def">${e(COPY.setup.defaultNotRecorded)}</span>`;
  return `<span class="rs-def">${e(COPY.setup.defaultIs)} <span class="rs-read">${readableHtml(s.key, s.default)}</span></span>`;
}

const stateWord = (state: string): string => (Object.hasOwn(COPY.setup.state, state) ? COPY.setup.state[state as keyof typeof COPY.setup.state] : state);

function settingRow(s: Setting, docs: SettingDocs): string {
  const doc = Object.hasOwn(docs, s.key) ? docs[s.key] : undefined;
  const value = `<div class="rs-val"><span class="rs-read">${readableHtml(s.key, s.value)}</span>${rawHtml(s.value)}${defaultHtml(s)}</div>`;
  const line = doc === undefined ? '' : `<p class="rs-doc">${e(doc)}</p>`;
  return `<li data-setting="${e(s.key)}" data-state="${e(s.state)}"><code class="rs-key">${e(s.key)}</code> <span class="rs-tag">${e(stateWord(s.state))}</span>${value}${line}</li>`;
}

const STATE_RANK: Readonly<Record<Setting['state'], number>> = { changed: 0, set: 1, default: 2 };

/** The rows under their group headings; inside a group the changed ones, then the set ones, then the defaults. */
function groupsHtml(settings: readonly Setting[], docs: SettingDocs): string {
  return GROUP_ORDER.map((group) => {
    const rows = settings.filter((s) => groupOf(s.key) === group).sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state]);
    if (rows.length === 0) return '';
    return `<div class="rs-group"><h4>${e(COPY.setup.group[group])}</h4><ul class="rs-settings">${rows.map((s) => settingRow(s, docs)).join('')}</ul></div>`;
  }).join('');
}

/**
 * Every setting, the defaults included. The printed copy (`forPrint`) writes the ones that are not a default and says how many
 * it leaves out, so a paper page stays short.
 */
export function settingsBlock(config: RunConfig, docs: SettingDocs, forPrint: boolean): string {
  const shown = forPrint ? config.settings.filter((s) => s.state !== 'default') : config.settings;
  const left = config.settings.length - shown.length;
  const note = left === 0 ? '' : `<p class="rs-note">${e(COPY.setup.atDefaultNotPrinted(left))}</p>`;
  return `<p class="rs-note">${e(COPY.setup.stateKey)}</p>${groupsHtml(shown, docs)}${note}`;
}
