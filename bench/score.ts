import type { Role, Variant } from './config.ts';
import type { FindingLabel, Label, List, SetupLabels, Severity } from './labels.ts';
import { fixed, mean, sum } from './numbers.ts';

/** Rubric 1 (`RUBRIC.md`) as arithmetic. Nothing here reads a file. `once`: a repeat of a defect counts as trivial. */

/** A labelled finding on one site. */
export type Row = Pick<FindingLabel, 'label' | 'defect' | 'code' | 'explained'> & {
  site: string;
  /** the line of the report that holds it with other small findings (D650) */
  line?: string;
};
export interface Crawl {
  mustFix: Row[];
  advice: Row[];
}
export type Tally = Record<Exclude<Label, 'unverified'>, number>;

const isSaid = (row: Row): row is Row & { label: keyof Tally } => row.label !== 'unverified';

function tally(rows: readonly Row[], once: boolean): Tally {
  const count: Tally = { real: 0, trivial: 0, false: 0 };
  const seen = new Set<string>();
  for (const row of rows.filter(isSaid)) {
    const defect = `${row.site} ${row.defect}`;
    const repeat = once && row.label === 'real' && seen.has(defect);
    if (row.label === 'real') seen.add(defect);
    count[repeat ? 'trivial' : row.label] += 1;
  }
  return count;
}

const precision = (count: Tally): number => {
  const all = count.real + count.trivial + count.false;
  return all === 0 ? 1 : count.real / all;
};

/** Part 1, findings are true (30): the mean over the crawls of a build. */
export function partOne(crawls: readonly Crawl[], once: boolean): { points: number; crawls: Array<{ points: number; mustFix: Tally; advice: Tally }> } {
  const each = crawls.map((crawl) => {
    const mustFix = tally(crawl.mustFix, once);
    const advice = tally(crawl.advice, once);
    return { points: 30 * (0.7 * precision(mustFix) + 0.3 * precision(advice)), mustFix, advice };
  });
  return { points: mean(each.map((crawl) => crawl.points)), crawls: each };
}

export interface Listed {
  site: string;
  list: List;
  item: string;
  severity: Severity;
  hit: boolean;
}
/** Hits, and of how many. */
export type Share = [hits: number, of: number];

const shareOf = (items: readonly Listed[]): Share => [items.filter((item) => item.hit).length, items.length];

/** Part 2, real problems are found (20): the mean of the shares of the two blind lists. */
export function found(items: readonly Listed[]): { points: number; lists: Record<List, Share>; mediumUp: Share } {
  const lists = { A: shareOf(items.filter((item) => item.list === 'A')), B: shareOf(items.filter((item) => item.list === 'B')) };
  const shares = Object.values(lists).filter(([, of]) => of > 0).map(([hits, of]) => hits / of);
  return { points: shares.length === 0 ? 0 : 20 * mean(shares), lists, mediumUp: shareOf(items.filter((item) => item.severity !== 'low')) };
}

function added(rows: readonly Row[], once: boolean, counts: (row: Row) => boolean): Share {
  const seen = new Set<string>();
  let good = 0;
  for (const row of rows) {
    if (row.label !== 'real') continue;
    const defect = `${row.site} ${row.defect}`;
    if (counts(row) && !(once && seen.has(defect))) good += 1;
    seen.add(defect);
  }
  return [good, rows.filter(isSaid).length];
}

const ratio = ([good, of]: Share): number => (of === 0 ? 0 : good / of);

/** Each line of joined small findings as one row that adds nothing, whatever its findings are; a false one of them stands by itself (D650). */
export function linesAsOne<T extends Row>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  return rows.flatMap((row): T[] => {
    if (row.line === undefined || row.label === 'false' || row.label === 'unverified') return [row];
    const line = `${row.site} ${row.line}`;
    if (seen.has(line)) return [];
    seen.add(line);
    return [{ ...row, label: 'trivial', defect: -1 }];
  });
}

/** Part 3, the AI review and the anomalies add value (10 and 5). The order of the rows counts: they come as the reviewer wrote them. */
export function value(ai: readonly Row[], anomalies: readonly Row[], once: boolean): { points: number; ai: Share; anomalies: Share; codeSaid: number } {
  const aiShare = added(linesAsOne(ai), once, (row) => row.code !== true);
  const anomalyShare = added(anomalies, once, (row) => row.code !== true && row.explained === true);
  return { points: 10 * ratio(aiShare) + 5 * ratio(anomalyShare), ai: aiShare, anomalies: anomalyShare, codeSaid: ai.filter((row) => row.code === true).length };
}

/** Part 4, the next fix is clear (15): five questions of up to 3 points, the mean over the sites. */
export function clarity(answers: ReadonlyArray<readonly number[]>): { points: number; questions: number[] } {
  return { points: mean(answers.map(sum)), questions: [0, 1, 2, 3, 4].map((i) => mean(answers.map((site) => site[i] as number))) };
}

export interface CrawlEnd {
  /** the group keys of the problems that fail the run */
  keys: string[];
  incomplete: number;
  exitCode: number;
}

function sameProblems([a, b]: readonly CrawlEnd[]): number {
  const [first, second] = [new Set(a!.keys), new Set(b!.keys)];
  const all = new Set([...first, ...second]);
  return all.size === 0 ? 1 : [...first].filter((key) => second.has(key)).length / all.size;
}

/** Part 5, runs finish (5) and repeat (5): exit code 0 or 1 without an incomplete page, and the same must-fix problems in both crawls. */
export function partFive(sites: ReadonlyArray<{ site: string; crawls: CrawlEnd[] }>): { points: number; sites: Array<{ site: string; clean: boolean; same: number }> } {
  const each = sites.map(({ site, crawls }) => {
    if (crawls.length !== 2) throw new Error(`${site}: ${crawls.length} crawl${crawls.length === 1 ? '' : 's'}, two are needed`);
    return { site, clean: crawls.every((c) => c.incomplete === 0 && (c.exitCode === 0 || c.exitCode === 1)), same: sameProblems(crawls) };
  });
  return { points: 5 * mean(each.map((s) => Number(s.clean))) + 5 * mean(each.map((s) => s.same)), sites: each };
}

export interface SetupOfBuild {
  weight: number;
  points: number;
  /** the same without the limit at 0: the only figure of this part that still moves */
  uncapped: number;
  met: Array<{ n: number; name: string; weight: number; sites: number }>;
  /** only where the labels say who was blocked */
  blocking?: BlockingSetup;
}
/** The same part from the obstacles alone that blocked somebody (D638). It stands beside the score and is in no total of a rubric. */
export interface BlockingSetup {
  points: number;
  names: string[];
}

export interface SetupScore extends Partial<Record<Role, SetupOfBuild>> {
  /** the obstacles the build before met and no run of the build after, its repeats included */
  notMetAgain: { of: number; names: string[] };
  metNewly: string[];
}

/** Part 6, setup is easy (10): 10 minus 5/9 of the weights of the distinct obstacles of the tool that a build met. */
export function setup(labels: SetupLabels, sources: ReadonlyMap<string, { site: string; variant: Variant }>): SetupScore {
  const metBy = (accepted: readonly Variant[]): Map<number, Set<string>> => {
    const met = new Map<number, Set<string>>();
    for (const note of labels.notes) {
      const source = sources.get(note.id);
      if (note.kind !== 'tool' || source === undefined || !accepted.includes(source.variant)) continue;
      for (const n of note.obstacle) met.set(n, (met.get(n) ?? new Set()).add(source.site));
    }
    return met;
  };
  const byNumber = new Map(labels.obstacles.map((o) => [o.n, o]));
  const names = (numbers: number[]): string[] => numbers.map((n) => byNumber.get(n)!.name);
  const says = labels.obstacles.length > 0 && labels.obstacles.every((o) => typeof o.blocked === 'boolean');
  const ofBuild = (role: Role): SetupOfBuild => {
    const met = [...metBy([role])].map(([n, sites]) => ({ ...byNumber.get(n)!, sites: sites.size }));
    const weight = sum(met.map((o) => o.weight));
    const uncapped = 10 - (weight * 5) / 9;
    const blocking = met.filter((o) => o.blocked === true);
    return { weight, uncapped, points: Math.max(0, uncapped), ...(says ? { blocking: { points: Math.max(0, 10 - (sum(blocking.map((o) => o.weight)) * 5) / 9), names: blocking.map((o) => o.name) } } : {}), met: met.map(({ n, name, weight: w, sites }) => ({ n, name, weight: w, sites })).sort((a, b) => b.sites - a.sites || a.n - b.n) };
  };
  const before = [...metBy(['before']).keys()];
  const after = metBy(['after', 'after2']);
  const everBefore = metBy(['before', 'before2']);
  return {
    before: ofBuild('before'),
    after: ofBuild('after'),
    notMetAgain: { of: before.length, names: names(before.filter((n) => !after.has(n))) },
    metNewly: names([...metBy(['after']).keys()].filter((n) => !everBefore.has(n))),
  };
}

/** The total is the sum of the parts as they are printed, one decimal each: so every total can be added up from the table. */
export const totalOf = (parts: readonly number[]): string => fixed(sum(parts.map((points) => Number(fixed(points, 1)))), 1);
