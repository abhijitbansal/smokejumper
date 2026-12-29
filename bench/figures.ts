import { REVIEWERS, type Reviewer, type Role, type Variant } from './config.ts';
import type { FindingLabel, Label, List, SetupLabels, SiteLabels } from './labels.ts';
import { fixed, mean, signFlip, sum } from './numbers.ts';
import type { CrawlFacts } from './report.ts';
import { clarity, found, partFive, partOne, setup, totalOf, value, type Crawl, type Listed, type Row, type SetupScore, type Share } from './score.ts';
import { foundByWeight, setupPerAgent, withoutListedSmall } from './rubric3.ts';
import { setupSteps, type Agent, type StepsScore } from './steps.ts';

/** The lead's half of a lay-out: which build is behind each letter and each finding. No reviewer sees it. */
export interface Key {
  letters: Record<string, Record<string, Role>>;
  /** per site, the builds that report a finding (rows, AI findings, anomalies, code problems) */
  findings: Record<string, Record<string, Variant[]>>;
  /** per site, the line of the report behind the id of each AI finding that was joined with others (D650) */
  lines?: Record<string, Record<string, string>>;
  /** per site, the group key behind the id of a row */
  rows: Record<string, Record<string, string>>;
  notes: Record<string, { site: string; variant: Variant }>;
}

/** A label of an earlier sitting. It is never changed. */
export interface Known {
  site: string;
  groupKey: string;
  label: Label;
  defect: number;
}

/** A listed problem that the site has fixed since the list was written. */
export interface Gone {
  site: string;
  list: List;
  item: string;
  why: string;
}

export interface ScoringData {
  sites: string[];
  repeats: string[];
  reviewers: Record<Reviewer, { sites: Record<string, SiteLabels>; setup: SetupLabels }>;
  key: Key;
  ledger: Record<Reviewer, Known[]>;
  gone: Gone[];
  /** the two crawls of each build on each site */
  crawls: Record<Role, Record<string, CrawlFacts[]>>;
  /** what each site agent did of the ten steps; only where the sitting asks for them (rubric 2) */
  agents?: Agent[];
}

const ROLES: readonly Role[] = ['before', 'after'];

/** The labels of one reviewer: earlier ones first, and those of this sitting for what is new. */
export function labelTable(data: ScoringData, who: Reviewer): { labels: Map<string, { label: Label; defect: number }>; controls: [same: number, of: number] } {
  const old = new Map<string, Known>(data.ledger[who].map((k) => [`${k.site} ${k.groupKey}`, k]));
  const labels = new Map<string, { label: Label; defect: number }>(old);
  const controls: [number, number] = [0, 0];
  for (const site of data.sites) {
    for (const row of data.reviewers[who].sites[site]!.rows) {
      const name = `${site} ${data.key.rows[site]?.[row.id]}`;
      const before = old.get(name);
      if (before === undefined) labels.set(name, row);
      else {
        controls[1] += 1;
        if (before.label === row.label) controls[0] += 1;
      }
    }
  }
  return { labels, controls };
}

/** What the next sitting starts from: the first label of every problem stays, new ones are added. */
export function nextLedger(data: Pick<ScoringData, 'sites' | 'reviewers' | 'key' | 'ledger'>): Record<Reviewer, Known[]> {
  const next = (who: Reviewer): Known[] => {
    const known = new Set(data.ledger[who].map((k) => `${k.site} ${k.groupKey}`));
    const added = data.sites.flatMap((site) => data.reviewers[who].sites[site]!.rows.map(({ id, label, defect }): Known => ({ site, groupKey: data.key.rows[site]![id]!, label, defect })));
    return [...data.ledger[who], ...added.filter((k) => !known.has(`${k.site} ${k.groupKey}`))];
  };
  return { A: next('A'), B: next('B') };
}

const goneId = (site: string, list: List, item: string): string => `${site} ${list} ${item}`;

/** Everything one reviewer's labels say, for any set of sites. */
export class Judged {
  readonly controls: [number, number];
  private readonly data: ScoringData;
  private readonly who: Reviewer;
  private readonly labels: ReturnType<typeof labelTable>['labels'];
  private readonly gone: ReadonlySet<string>;
  constructor(data: ScoringData, who: Reviewer) {
    this.data = data;
    this.who = who;
    const table = labelTable(data, who);
    this.labels = table.labels;
    this.controls = table.controls;
    this.gone = new Set(data.gone.map((g) => goneId(g.site, g.list, g.item)));
    this.refuseUnlabelled();
  }

  private refuseUnlabelled(): void {
    const missing = new Set(ROLES.flatMap((role) => this.data.sites.flatMap((site) => this.data.crawls[role][site]!.flatMap((c) => [...c.counted.keys()].map((key) => `${site} ${key}`)))));
    for (const name of this.labels.keys()) missing.delete(name);
    if (missing.size > 0) throw new Error(`reviewer ${this.who}: ${missing.size} counted problem${missing.size === 1 ? ' has' : 's have'} no label: ${[...missing].slice(0, 5).join(', ')}`);
  }

  private site(site: string): SiteLabels {
    return this.data.reviewers[this.who].sites[site]!;
  }

  private reports(site: string, id: string, variant: Variant): boolean {
    return this.data.key.findings[site]?.[id]?.includes(variant) ?? false;
  }

  one(role: Role, sites: readonly string[], once: boolean): ReturnType<typeof partOne> {
    return partOne([0, 1].map((n): Crawl => ({ mustFix: this.counted(role, sites, n, true), advice: this.counted(role, sites, n, false) })), once);
  }

  /** The labelled problems of crawl `n`: those that fail the run, or the drawn advice. */
  counted(role: Role, sites: readonly string[], n: number, must: boolean): Array<Row & { groupKey: string }> {
    return sites.flatMap((site) => [...this.data.crawls[role][site]![n]!.counted].filter(([, gates]) => gates === must).map(([groupKey]) => ({ site, ...this.labels.get(`${site} ${groupKey}`)!, groupKey })));
  }

  two(variant: Variant, sites: readonly string[], withGone = false): ReturnType<typeof found> {
    return found(this.listed(variant, sites, withGone));
  }

  listed(variant: Variant, sites: readonly string[], withGone = false): Listed[] {
    const items = sites.flatMap((site) => this.site(site).blind.map((b): Listed => ({ site, list: b.list, item: b.item, severity: b.severity, hit: b.ids.some((id) => this.reports(site, id, variant)) })));
    return withGone ? items : items.filter((i) => !this.gone.has(goneId(i.site, i.list, i.item)));
  }

  three(variant: Variant, sites: readonly string[], once: boolean): ReturnType<typeof value> & { labels: Record<'ai' | 'anomalies', Record<Label, number>> } {
    const [ai, anomalies] = [this.pooled('R', variant, sites), this.pooled('N', variant, sites)];
    const count = (of: Row[]): Record<Label, number> => ({ real: 0, trivial: 0, false: 0, unverified: 0, ...Object.fromEntries((['real', 'trivial', 'false', 'unverified'] as const).map((label) => [label, of.filter((r) => r.label === label).length])) });
    return { ...value(ai, anomalies, once), labels: { ai: count(ai), anomalies: count(anomalies) } };
  }

  /** The labelled findings of the AI review (`R`) or the anomalies (`N`) of a build. */
  pooled(prefix: 'R' | 'N', variant: Variant, sites: readonly string[]): Array<Row & { id: string }> {
    return sites.flatMap((site) => this.site(site).pool.filter((l: FindingLabel) => l.id.startsWith(prefix) && this.reports(site, l.id, variant)).map((l) => {
      const line = this.data.key.lines?.[site]?.[l.id];
      return { site, ...l, ...(line === undefined ? {} : { line }) };
    }));
  }

  /** Part 3 with every finding of a joined line counted by itself (D650); absent when nothing was joined. */
  apart(role: Role, sites: readonly string[]): { points: number; ai: Share } | undefined {
    const ai = this.pooled('R', role, sites);
    if (!ai.some((row) => row.line !== undefined)) return undefined;
    return value(ai.map(({ line: _, ...row }) => row), this.pooled('N', role, sites), false);
  }

  four(role: Role, sites: readonly string[], shown = false): ReturnType<typeof clarity> | undefined {
    const answers = sites.map((site) => {
      const letter = Object.entries(this.data.key.letters[site]!).find(([, r]) => r === role)?.[0] as string;
      return (shown ? this.site(site).clarityShown : this.site(site).clarity)?.[letter];
    });
    return answers.some((a) => a === undefined) ? undefined : clarity(answers as number[][]);
  }

  five(role: Role, sites: readonly string[]): ReturnType<typeof partFive> {
    return partFive(sites.map((site) => ({ site, crawls: this.data.crawls[role][site]!.map((c) => c.end) })));
  }

  /** Of the usability ideas of a build, those that are real; none when it gave none. */
  ideas(role: Role, sites: readonly string[]): Share | undefined {
    const labels = sites.flatMap((site) => (this.site(site).ideas ?? []).filter(({ id }) => this.reports(site, id, role)));
    return labels.length === 0 ? undefined : [labels.filter((idea) => idea.label === 'real').length, labels.length];
  }

  /** Parts 1 to 5 by the rubric for some sites; for one site alone it is what the comparison of two builds rests on. */
  siteParts(role: Role, ...sites: string[]): number[] {
    return [this.one(role, sites, false).points, this.two(role, sites).points, this.three(role, sites, false).points, this.four(role, sites)!.points, this.five(role, sites).points];
  }

  /** Parts 1 to 5 by rubric 3 (D657): 2 by severity, 3 without the small findings that a reviewer listed too; the others as in rubric 1. */
  partsOfThree(role: Role, sites: readonly string[], once = false, how: { withGone?: boolean; apart?: boolean } = {}): number[] {
    const rows = this.valued(role, sites).map(({ line, ...row }) => (how.apart === true || line === undefined ? row : { ...row, line }));
    return [
      this.one(role, sites, once).points,
      foundByWeight(this.listed(role, sites, how.withGone)),
      value(rows, this.pooled('N', role, sites), once).points,
      this.four(role, sites)!.points,
      this.five(role, sites).points,
    ];
  }

  /** The AI findings that part 3 of rubric 3 counts. */
  valued(role: Role, sites: readonly string[]): Array<Row & { id: string }> {
    const listed = new Set(sites.flatMap((site) => this.site(site).blind.flatMap((b) => b.ids.map((id) => `${site} ${id}`))));
    return withoutListedSmall(this.pooled('R', role, sites), listed);
  }

  /** Part 6 by rubric 3 for the agent of each site; undefined when the labels do not say who was blocked. */
  setupOfAgents(sites: readonly string[]): Record<Role, number[]> | undefined {
    return setupPerAgent(this.data.reviewers[this.who].setup, new Map(Object.entries(this.data.key.notes)), sites);
  }

  setup(): SetupScore {
    return setup(this.data.reviewers[this.who].setup, new Map(Object.entries(this.data.key.notes)));
  }
}

/** Rubric 3, the headline from 0.8 on (D657), both ways of counting. */
export interface RubricThree {
  every: Pick<Counting, 'parts' | 'total'>;
  once: Pick<Counting, 'parts' | 'total'>;
  /** the total with what a site has fixed still counted */
  withGone: string;
  /** the total with every finding of a joined line counted by itself (D650) */
  apart?: string;
}
/** One way of counting. `parts` and `total` leave out what a site has fixed; `withGone` has it in. */
export interface Counting {
  parts: number[];
  total: string;
  withGone: { partTwo: number; total: string };
}
export interface BuildFigures {
  /** every row counts */
  every: Counting;
  /** a repeat of a defect counts as trivial */
  once: Counting;
  one: Record<'every' | 'once', ReturnType<typeof partOne>>;
  two: ReturnType<typeof found>;
  three: Record<'every' | 'once', ReturnType<Judged['three']>>;
  four: ReturnType<typeof clarity>;
  five: ReturnType<typeof partFive>;
  /** part 4 with the summary shown, and what the total would be with it: beside the score, never in it */
  shown?: { partFour: number; total: string };
  /** absent for labels that do not say which obstacle blocked somebody */
  rubric3?: RubricThree;
  /** part 6 of rubric 2 in the place of that of rubric 1, and the total with it; absent while its evidence is missing */
  rubric2?: { points: number; every: string; once: string };
  /** part 3 with every finding of a joined line counted by itself, and the total with it: beside the score, never in it (D650) */
  apart?: { partThree: number; every: string; ai: Share };
  /** usability ideas: real, of how many. Beside the score, in no part of it */
  ideas?: Share;
}
export interface Spread {
  site: string;
  variant: Variant;
  partTwo: number;
  partThree: number;
}
export interface Difference {
  differences: number[];
  mean: number;
  p: number;
}
export type Gain = { name: string } & Record<Reviewer | 'both', Difference>;
export type ReviewerFigures = Record<Role, BuildFigures> & { controls: [number, number]; setup: SetupScore; spread: Spread[] };
export interface Figures {
  reviewers: Record<Reviewer, ReviewerFigures>;
  gains: Gain[];
  /** the ten steps per build; only where the sitting asks for them (rubric 2) */
  steps?: Record<Role, StepsScore>;
}

function rubricThree(judged: Judged, role: Role, sites: readonly string[]): RubricThree | undefined {
  const agents = judged.setupOfAgents(sites);
  if (agents === undefined) return undefined;
  const parts = (once: boolean, how?: Parameters<Judged['partsOfThree']>[3]): number[] => [...judged.partsOfThree(role, sites, once, how), mean(agents[role])];
  const [every, once] = [parts(false), parts(true)];
  const joined = judged.apart(role, sites) !== undefined;
  return { every: { parts: every, total: totalOf(every) }, once: { parts: once, total: totalOf(once) }, withGone: totalOf(parts(false, { withGone: true })), ...(joined ? { apart: totalOf(parts(false, { apart: true })) } : {}) };
}

function buildFigures(judged: Judged, role: Role, sites: readonly string[], steps: number | undefined): BuildFigures {
  const one = { every: judged.one(role, sites, false), once: judged.one(role, sites, true) };
  const three = { every: judged.three(role, sites, false), once: judged.three(role, sites, true) };
  const [two, twoWithGone, four, five] = [judged.two(role, sites), judged.two(role, sites, true), judged.four(role, sites), judged.five(role, sites)];
  if (four === undefined) throw new Error(`the five answers on the build ${role} are missing on a site`);
  const six = judged.setup()[role]!.points;
  const counting = (way: 'every' | 'once'): Counting => {
    const parts = (partTwo: number): number[] => [one[way].points, partTwo, three[way].points, four.points, five.points, six];
    return { parts: parts(two.points), total: totalOf(parts(two.points)), withGone: { partTwo: twoWithGone.points, total: totalOf(parts(twoWithGone.points)) } };
  };
  const [every, once] = [counting('every'), counting('once')];
  const apart = judged.apart(role, sites);
  const [shown, ideas] = [judged.four(role, sites, true), judged.ideas(role, sites)];
  const three3 = rubricThree(judged, role, sites);
  const withSteps = (counting: Counting): string => totalOf(counting.parts.with(5, steps!));
  return {
    every,
    once,
    one,
    two,
    three,
    four,
    five,
    ...(shown === undefined ? {} : { shown: { partFour: shown.points, total: totalOf(every.parts.with(3, shown.points)) } }),
    ...(three3 === undefined ? {} : { rubric3: three3 }),
    ...(steps === undefined ? {} : { rubric2: { points: steps, every: withSteps(every), once: withSteps(once) } }),
    ...(apart === undefined ? {} : { apart: { partThree: apart.points, every: totalOf(every.parts.with(2, apart.points)), ai: apart.ai } }),
    ...(ideas === undefined ? {} : { ideas }),
  };
}

const GAIN_BY_THREE = 'rubric 3, all six parts';
const differenceOf = (differences: number[]): Difference => ({ differences, mean: mean(differences), p: signFlip(differences) });

/** The comparisons (`PROTOCOL.md`): the first one decides, the others explain. By rubric 3 that is the whole total, for its part 6 has a figure per site. */
function gainsOf(judged: Record<Reviewer, Judged>, sites: readonly string[]): Gain[] {
  const perSite = (who: Reviewer): number[][] => sites.map((site) => {
    const [before, after] = [judged[who].siteParts('before', site), judged[who].siteParts('after', site)];
    return after.map((points, i) => points - before[i]!);
  });
  const [a, b] = [perSite('A'), perSite('B')];
  const compare = (name: string, mine: number[], other: number[]): Gain => {
    return { name, A: differenceOf(mine), B: differenceOf(other), both: differenceOf(mine.map((d, i) => (d + other[i]!) / 2)) };
  };
  const gain = (name: string, take: (parts: number[]) => number): Gain => compare(name, a.map(take), b.map(take));
  const byThree = (who: Reviewer): number[] | undefined => {
    const agents = judged[who].setupOfAgents(sites);
    return agents && sites.map((site, i) => sum(judged[who].partsOfThree('after', [site])) + agents.after[i]! - sum(judged[who].partsOfThree('before', [site])) - agents.before[i]!);
  };
  const [mine, other] = [byThree('A'), byThree('B')];
  return [...(mine === undefined || other === undefined ? [] : [compare(GAIN_BY_THREE, mine, other)]), gain('parts 1 to 5', sum), gain('part 2', (p) => p[1]!), gain('part 3', (p) => p[2]!), gain('part 4', (p) => p[3]!)];
}

function refuseUnknownGone(data: ScoringData): void {
  for (const { site, list, item } of data.gone) {
    if (!data.reviewers.A.sites[site]?.blind.some((b) => b.list === list && b.item === item)) throw new Error(`gone: ${goneId(site, list, item)} is in no blind list`);
  }
}

export function figuresOf(data: ScoringData): Figures {
  refuseUnknownGone(data);
  const judged = { A: new Judged(data, 'A'), B: new Judged(data, 'B') };
  // both reviewers speak against a step alike, so both are given the same part 6 of rubric 2
  const steps = data.agents === undefined ? undefined : setupSteps(data.agents, [data.reviewers.A.setup, data.reviewers.B.setup], data.key.notes);
  const reviewer = (who: Reviewer): ReviewerFigures => ({
    before: buildFigures(judged[who], 'before', data.sites, steps?.before.points),
    after: buildFigures(judged[who], 'after', data.sites, steps?.after.points),
    controls: judged[who].controls,
    setup: judged[who].setup(),
    spread: data.repeats.flatMap((site) =>
      (['before', 'before2', 'after', 'after2'] as const).map((variant) => ({ site, variant, partTwo: judged[who].two(variant, [site]).points, partThree: judged[who].three(variant, [site], false).points })),
    ),
  });
  return { reviewers: { A: reviewer('A'), B: reviewer('B') }, gains: gainsOf(judged, data.sites), ...(steps === undefined ? {} : { steps }) };
}

/** A gain is claimed for a mean above 0 with p below this, over the mean of both reviewers. */
export const P_LIMIT = 0.05;

export function verdictOf(gain: Gain): string {
  const { mean: difference, p } = gain.both;
  const figures = `${difference > 0 ? '+' : ''}${fixed(difference, 1)} a site, p = ${fixed(p, 3)}`;
  if (p >= P_LIMIT) return `no difference shown (${figures})`;
  return `${difference > 0 ? 'better' : 'worse'} (${figures})`;
}

/** What a release needs by D640 and D657: more than this from each reviewer, and a gain below this p, 0.05 divided by the three scorings allowed. */
export const PASS_ABOVE = 80;
export const PASS_P = 0.0167;

/** Undefined for a sitting without rubric 3. */
export function releaseCondition({ reviewers, gains }: Figures): { met: boolean; misses: string[] } | undefined {
  const gain = gains.find(({ name }) => name === GAIN_BY_THREE);
  if (gain === undefined) return undefined;
  const { mean: difference, p } = gain.both;
  const low = REVIEWERS.flatMap((who) => {
    const total = reviewers[who].after.rubric3!.every.total;
    return Number(total) > PASS_ABOVE ? [] : [`reviewer ${who} gives ${total}, more than ${fixed(PASS_ABOVE, 1)} is needed`];
  });
  const clear = difference > 0 && p < PASS_P;
  const misses = [...low, ...(clear ? [] : [`no clear gain over the build before (${difference > 0 ? '+' : ''}${fixed(difference, 1)} a site, p = ${fixed(p, 3)}; p below ${PASS_P} is needed)`])];
  return { met: misses.length === 0, misses };
}
