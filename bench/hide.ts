/** Takes everything out of a text that would tell a reviewer which build a report comes from. */

/** What a `report.json` says about its own run. */
export interface RunFacts {
  tool?: { version?: string };
  run?: { id?: string; startedAt?: string; git?: { commit?: string; branch?: string | null } | null; app?: { version?: string } | null };
}

export interface Hider {
  hide: (text: string) => string;
  /** the words of the runs that are still in a text */
  tells: (text: string) => string[];
}

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `word`, not inside a longer word, number or version. */
const whole = (word: string): string => `(?<![A-Za-z0-9_]|\\d\\.)${escaped(word)}(?![A-Za-z0-9_]|\\.\\d)`;

/** Only a run inside a repository says anything about git, so the whole passage goes and not only its values. */
const GIT_PASSAGES = [
  /^Commit `[^`\n]*`(?: on `[^`\n]*`| \(detached\))?(?:, \*\*dirty:[^*\n]*\*\*)?\. ?/gm,
  /<div data-(?:rs-)?fact="(?:commit|branch|dirty)">.*?<\/div>/gs,
  /<section data-rs="git">.*?<\/section>/gs,
  /<span data-part="dirty">.*?<\/span>/gs,
  /<div><dt>Commit<\/dt>.*?<\/div>/gs,
];
const RUN_ID = /\b\d{8}-\d{6}-(?:[a-z0-9-]+-)?[0-9a-f]{4}\b/g;
const SHORTEST_BRANCH = 6;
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
  const plain = longestFirst([...words, ...folders, ...branches, ...runs.flatMap((r) => [r.tool?.version ?? '', r.run?.app?.version ?? ''])]);
  const shortCommits = longestFirst(commits.flatMap((commit) => [40, 12, 11, 10, 9, 8, 7].map((length) => commit.slice(0, length))));
  const days = longestFirst(runs.flatMap((r) => daysAround(r.run?.startedAt)));
  const compactDays = days.map((day) => day.replaceAll('-', ''));
  const alternatives = [...plain, ...shortCommits].map(whole).join('|');
  const values = alternatives === '' ? undefined : new RegExp(alternatives, 'g');
  const dayWithTime = days.length === 0 ? undefined : new RegExp(`(?:${days.join('|')})(?:T[0-9:.]+Z| \\d{2}:\\d{2} UTC)?(?!\\d)`, 'g');
  return {
    hide(text) {
      let hidden = GIT_PASSAGES.reduce((t, passage) => t.replace(passage, ''), text).replace(RUN_ID, '(run)').replaceAll('Also reported: ', 'Also: ');
      if (dayWithTime !== undefined) hidden = hidden.replace(dayWithTime, '(day)');
      return values === undefined ? hidden : hidden.replace(values, '(hidden)');
    },
    tells(text) {
      const found = [...plain, ...shortCommits.filter((commit) => commit.length === 7)].filter((word) => new RegExp(whole(word)).test(text));
      return [...found, ...days.filter((day) => text.includes(day)), ...compactDays.filter((day) => new RegExp(`(?<![A-Za-z0-9+/])${day}(?![A-Za-z0-9+/])`).test(text))];
    },
  };
}
