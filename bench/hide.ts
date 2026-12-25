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
}

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `word`, not inside a longer word, number or version; a `v` or a `_` may stand before it. */
const whole = (word: string): string => `(?<![A-UW-Za-uw-z0-9]|\\d\\.)${escaped(word)}(?![A-Za-z0-9]|\\.\\d)`;
/** Wider than `whole`: any letter may touch the word, so that `tells` finds what `hide` left. */
const loose = (word: string): string => `(?<!\\d|\\d\\.)${escaped(word)}(?!\\d|\\.\\d)`;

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
/** The version of a site such as `1` would be hidden in every number of a text, and tells nobody anything. */
const isTelling = (version: string): boolean => version.length >= 3 && /\D/.test(version);
const DAY = 86_400_000;

const dayOf = (time: number): string => new Date(time).toISOString().slice(0, 10);

function daysAround(startedAt: string | undefined): string[] {
  const time = Date.parse(startedAt ?? '');
  return Number.isNaN(time) ? [] : [dayOf(time - DAY), dayOf(time), dayOf(time + DAY)];
}

const longestFirst = (words: Iterable<string>): string[] => [...new Set(words)].filter((word) => word !== '').sort((a, b) => b.length - a.length || (a < b ? -1 : 1));

/** `words`: further words of `scoring.json`; `folders`: the folders of the builds, whose names must be no ordinary words. */
export function hiderOf(runs: readonly RunFacts[], words: readonly string[], folders: readonly string[]): Hider {
  for (const folder of folders) if (!/\d/.test(folder)) throw new Error(`the build folder ${JSON.stringify(folder)} must hold a digit: an ordinary word cannot be hidden in a text`);
  const commits = runs.flatMap((r) => r.run?.git?.commit ?? []);
  const branches = runs.flatMap((r) => r.run?.git?.branch ?? []).filter((branch) => branch.length >= SHORTEST_BRANCH);
  const versions = longestFirst(runs.flatMap((r) => [r.tool?.version ?? '', r.run?.app?.version ?? '']).filter(isTelling));
  const names = longestFirst([...words, ...folders, ...branches]);
  const shortCommits = longestFirst(commits.flatMap((commit) => [40, 12, 11, 10, 9, 8, 7].map((length) => commit.slice(0, length))));
  const days = longestFirst(runs.flatMap((r) => daysAround(r.run?.startedAt)));
  const compactDays = days.map((day) => day.replaceAll('-', ''));
  const alternatives = [...longestFirst([...versions, ...names]), ...shortCommits].map(whole).join('|');
  const values = alternatives === '' ? undefined : new RegExp(alternatives, 'gi');
  const dayWithTime = days.length === 0 ? undefined : new RegExp(`(?<!\\d)(?:${[...days, ...compactDays].join('|')})(?:T[0-9:.]+Z| \\d{2}:\\d{2} UTC)?(?!\\d)`, 'g');
  const hide = (text: string): string => {
    let hidden = GIT_PASSAGES.reduce((t, passage) => t.replace(passage, ''), text).replace(RUN_ID, '(run)').replaceAll('Also reported: ', 'Also: ');
    if (dayWithTime !== undefined) hidden = hidden.replace(dayWithTime, '(day)');
    return values === undefined ? hidden : hidden.replace(values, '(hidden)');
  };
  const hideIn = (value: unknown): unknown => {
    if (typeof value === 'string') return hide(value);
    if (Array.isArray(value)) return value.map(hideIn);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, hideIn(inner)]));
  };
  const has = (text: string, pattern: string): boolean => new RegExp(pattern, 'i').test(text);
  return {
    hide,
    hideIn,
    tells: (text) => [
      ...versions.filter((word) => has(text, loose(word))),
      ...names.filter((word) => has(text, whole(word))),
      ...shortCommits.filter((commit) => commit.length === 7 && has(text, `(?<![0-9a-f])${commit}`)),
      ...[...days, ...compactDays].filter((day) => has(text, `(?<!\\d)${day}(?!\\d)`)),
    ],
  };
}

/** Every text of a JSON value, one a line. */
export function textsOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return '';
  return Object.values(value).map(textsOf).join('\n');
}
