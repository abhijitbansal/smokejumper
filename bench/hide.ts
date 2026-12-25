/** Takes everything out of a text that would tell a reviewer which build a report comes from. */

/** What a `report.json` says about its own run. */
export interface RunFacts {
  tool?: { version?: string };
  run?: { id?: string; startedAt?: string; git?: { commit?: string; branch?: string | null } | null; app?: { version?: string } | null };
}

export interface Hider {
  hide: (text: string) => string;
  /** the same in every text of a value. Never hide in serialised JSON: a line break there is a letter, and a number is no text. */
  hideIn: (value: unknown) => unknown;
  /** the words of the runs that are still in a text */
  tells: (text: string) => string[];
  /** the folders of the builds in a text that was not hidden: a blind list, which may name any day or version */
  tellsFolder: (text: string) => string[];
}

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** In serialised JSON and in an address a letter or a digit may end an escape: `\n`, `\u003c`, `%2F`. */
const ESCAPE = '(?<=\\\\[nrtbf]|\\\\u[0-9a-f]{4}|%[0-9a-f]{2})';
/** `word`, not inside a longer word, number or version; a `v` or a `_` may stand before it. */
const whole = (word: string): string => `(?:(?<![A-UW-Za-uw-z0-9]|\\d\\.)|${ESCAPE})${escaped(word)}(?![A-Za-z0-9]|\\.\\d)`;
/** The version of the tool looks like nothing else, so any letter may touch it. */
const loose = (word: string): string => `(?:(?<!\\d|\\d\\.)|${ESCAPE})${escaped(word)}(?!\\d|\\.\\d)`;
/** Any form of a commit from seven characters on. */
const commitish = (commit: string): string => `(?:(?<![0-9a-f])|${ESCAPE})${commit.slice(0, 7)}[0-9a-f]{0,33}(?![0-9a-f])`;

/** Only a run inside a repository says anything about git, so the whole passage goes and not only its values. */
const GIT_PASSAGES = [
  /^Commit `[^`\n]*`(?: on `[^`\n]*`| \(detached\))?(?:, \*\*dirty:[^*\n]*\*\*)?\. ?/gm,
  /<div data-(?:rs-)?fact="(?:commit|branch|dirty)">.*?<\/div>/gs,
  /<section data-rs="git">.*?<\/section>/gs,
  /<span data-part="dirty">.*?<\/span>/gs,
  /<div><dt>Commit<\/dt>.*?<\/div>/gs,
];
const RUN_ID = /(?<!\d)\d{8}-\d{6}-(?:[a-z0-9-]+-)?[0-9a-f]{4}(?![0-9a-z])/g;
const SHORTEST_BRANCH = 6;
/**
 * The version of the site can be any text: `dev`, `4.5`. It tells the builds apart only when they saw different ones, and then
 * only a version that stands for nothing else is hidden: with a letter and a digit, with two dots, or a long number.
 */
function siteVersions(runs: readonly RunFacts[]): string[] {
  const seen = new Set(runs.map((r) => r.run?.app?.version ?? ''));
  return seen.size < 2 ? [] : [...seen].filter((version) => /\d/.test(version) && (/[A-Za-z]/.test(version) || /\..*\./.test(version) || /^\d{6,}$/.test(version)));
}
const DAY = 86_400_000;

const dayOf = (time: number): string => new Date(time).toISOString().slice(0, 10);

function daysAround(startedAt: string | undefined): string[] {
  const time = Date.parse(startedAt ?? '');
  return Number.isNaN(time) ? [] : [dayOf(time - DAY), dayOf(time), dayOf(time + DAY)];
}

const longestFirst = (words: Iterable<string>): string[] => [...new Set(words)].filter((word) => word !== '').sort((a, b) => b.length - a.length || (a < b ? -1 : 1));

/** The names of fields are the tool's own, except one that holds more than letters, such as an address. */
const isPlain = (key: string): boolean => /^[A-Za-z]+$/.test(key);

function hiddenIn(value: unknown, hide: (text: string) => string): unknown {
  if (typeof value === 'string') return hide(value);
  if (Array.isArray(value)) return value.map((inner) => hiddenIn(inner, hide));
  if (typeof value !== 'object' || value === null) return value;
  const fields: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    let name = isPlain(key) ? key : hide(key);
    while (Object.hasOwn(fields, name)) name += ' +';
    fields[name] = hiddenIn(inner, hide);
  }
  return fields;
}

/** Everything that tells a build, with the pattern that finds it. `hide` and `tells` use the same ones, so nothing that was hidden can stop a lay-out. */
function patternsOf(runs: readonly RunFacts[], words: readonly string[], folders: readonly string[]): { word: string; pattern: string }[] {
  const branches = runs.flatMap((r) => r.run?.git?.branch ?? []).filter((branch) => branch.length >= SHORTEST_BRANCH);
  const commits = runs.flatMap((r) => r.run?.git?.commit ?? []);
  return [
    ...longestFirst(runs.map((r) => r.tool?.version ?? '')).map((word) => ({ word, pattern: loose(word) })),
    ...longestFirst([...words, ...folders, ...branches, ...siteVersions(runs)]).map((word) => ({ word, pattern: whole(word) })),
    ...longestFirst(commits.map((commit) => commit.slice(0, 7))).map((word) => ({ word, pattern: commitish(word) })),
  ];
}

const anyOf = (patterns: readonly { pattern: string }[]): RegExp | undefined => (patterns.length === 0 ? undefined : new RegExp(patterns.map((p) => p.pattern).join('|'), 'gi'));

export function refuseWords(folders: readonly string[]): void {
  for (const folder of folders) if (!/\d/.test(folder)) throw new Error(`the build folder ${JSON.stringify(folder)} must hold a digit: an ordinary word cannot be hidden in a text`);
}

/** `words`: further words of `scoring.json`, and paths; `folders`: the folders of the builds, whose names must be no ordinary words. */
export function hiderOf(runs: readonly RunFacts[], words: readonly string[], folders: readonly string[]): Hider {
  refuseWords(folders);
  const patterns = patternsOf(runs, words, folders);
  // a path goes first and whole: a day hidden inside it would leave its other words
  const [paths, values] = [anyOf(patterns.filter((p) => p.word.startsWith('/'))), anyOf(patterns.filter((p) => !p.word.startsWith('/')))];
  const days = longestFirst(runs.flatMap((r) => daysAround(r.run?.startedAt)));
  const allDays = [...days, ...days.map((day) => day.replaceAll('-', ''))];
  const dayWithTime = days.length === 0 ? undefined : new RegExp(`(?<!\\d)(?:${allDays.join('|')})(?:T[0-9:.]+Z| \\d{2}:\\d{2} UTC)?(?!\\d)`, 'g');
  const replaced = (text: string, pattern: RegExp | undefined, by: string): string => (pattern === undefined ? text : text.replace(pattern, by));
  const hide = (text: string): string => {
    const bare = GIT_PASSAGES.reduce((t, passage) => t.replace(passage, ''), replaced(text, paths, '(hidden)')).replace(RUN_ID, '(run)').replaceAll('Also reported: ', 'Also: ');
    return replaced(replaced(bare, dayWithTime, '(day)'), values, '(hidden)');
  };
  const found = (text: string, of: readonly { word: string; pattern: string }[]): string[] => of.filter((p) => new RegExp(p.pattern, 'i').test(text)).map((p) => p.word);
  return {
    hide,
    hideIn: (value) => hiddenIn(value, hide),
    tells: (text) => [...found(text, patterns), ...allDays.filter((day) => new RegExp(`(?<!\\d)${day}(?!\\d)`).test(text))],
    tellsFolder: (text) => found(text, folders.map((word) => ({ word, pattern: whole(word) }))),
  };
}

/** Every text of a JSON value, one a line, and the names of its fields. */
export function textsOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return '';
  return Object.entries(value).map(([key, inner]) => `${isPlain(key) ? '' : key}\n${textsOf(inner)}`).join('\n');
}
