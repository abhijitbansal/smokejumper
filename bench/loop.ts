import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEWERS, readJson, readScoring, type Reviewer, type Role, type Scoring, type Variant } from './config.ts';
import { Judged, type Known, type ScoringData } from './figures.ts';
import type { Hider } from './hide.ts';
import { isWholeAnswer, type FindingLabel, type SiteLabels } from './labels.ts';
import { hiderFor, runsOfSite, type FoundRun, type SiteRuns } from './layout.ts';
import { writeAsk } from './loop-ask.ts';
import { lostPoints, type Lost } from './loop-lost.ts';
import { readSitting } from './material.ts';
import { crawlOf, problemsIn, type Finding } from './report.ts';
import { totalOf } from './score.ts';
import { at, keyOf, keyOfMessage, keyOfProblem, knownWords, learnedIn, rowsIn, type Kind, type KnownWords, type Verdict } from './verdicts.ts';

/**
 * The loop between two releases (D639): what the parts 1 to 5 of rubric 1 are for a build that no sitting has judged, from
 * the labels of the last one. It says where the points go. It is no score, and nothing of it is published as one.
 */

const ROLES: readonly Role[] = ['before', 'after'];

/** A finding of a run of the loop, once for each run that has it. */
export interface Entry {
  site: string;
  kind: Kind;
  key: string;
  /** the same problem by the words of its message */
  message?: string;
  variant: Variant;
  run: FoundRun['run'];
  folder: string;
  row: Record<string, unknown>;
  /** a problem that part 1 counts: it needs a label of its own */
  counted?: true;
}
/** A finding that has no label yet. */
export type Asked = Entry;

const problemRow = (findings: readonly Finding[]): Record<string, unknown> => {
  const first = findings[0]!;
  const picture = findings.map((f) => f.evidence?.screenshot).find((name) => name !== undefined);
  return { check: first.source, message: first.message.replace(/ \(not gating: .*\)$/, ''), routes: [...new Set(findings.map((f) => f.route))].slice(0, 12), ...(first.selector === undefined ? {} : { selector: first.selector }), ...(picture === undefined ? {} : { picture }) };
};

function entriesOf(site: string, runs: SiteRuns, hider: Hider): Entry[] {
  const countedIn = new Set(runs.crawls.flatMap(({ variant, report }) => [...crawlOf(report).counted.keys()].map((groupKey) => `${variant} ${groupKey}`)));
  const reviewed = runs.reviewed.flatMap(({ variant, run, folder, report }) => {
    const words = (['R', 'N'] as const).flatMap((kind) => rowsIn(kind, report).map((row): Entry => ({ site, kind, key: keyOf(kind, row), variant, run, folder, row })));
    const problems = [...problemsIn(report)].map(([groupKey, findings]): Entry => ({ site, kind: 'P', key: keyOfProblem(groupKey), message: keyOfMessage(findings[0]!, hider), variant, run, folder, row: problemRow(findings), ...(countedIn.has(`${variant} ${groupKey}`) ? { counted: true as const } : {}) }));
    return [...words, ...problems];
  });
  const seen = new Set(reviewed.map((e) => `${e.variant} ${e.key}`));
  // the crawl nobody reviewed gives part 1 only what is counted
  const counted = runs.crawls.flatMap(({ variant, folder, report }) =>
    [...crawlOf(report).counted.keys()].filter((groupKey) => !seen.has(`${variant} ${keyOfProblem(groupKey)}`)).map((groupKey): Entry => ({ site, kind: 'P', key: keyOfProblem(groupKey), variant, run: 'crawl', folder, row: problemRow(problemsIn(report).get(groupKey)!), counted: true })),
  );
  return [...reviewed, ...counted];
}

const verdictOf = (known: KnownWords, who: Reviewer, { site, key, message }: Entry): Verdict | undefined =>
  known.verdicts[who].get(at(site, key)) ?? (message === undefined ? undefined : known.verdicts[who].get(at(site, message)));

const hasLabel = (ledger: readonly Known[], { site, key }: Entry): boolean => ledger.some((k) => k.site === site && keyOfProblem(k.groupKey) === key);

/** A counted problem needs a label; every other one, and a new one, has to be held against the lists. */
const isKnown = (known: KnownWords, entry: Entry): boolean => (entry.kind === 'P' && hasLabel(known.ledger.A, entry)) || (entry.counted !== true && verdictOf(known, 'A', entry) !== undefined);

/** The labels of a site as a reviewer would have written them, from what is known. */
function siteLabels(entries: readonly Entry[], known: KnownWords, who: Reviewer, sealed: SiteLabels, clarity: SiteLabels['clarity']): { labels: SiteLabels; findings: Record<string, Variant[]>; lines: Record<string, string> } {
  const findings: Record<string, Variant[]> = {};
  const lines: Record<string, string> = {};
  const pool: FindingLabel[] = [];
  const byItem = new Map<string, string[]>();
  for (const [i, entry] of entries.entries()) {
    const id = `${entry.kind}${i}`;
    findings[id] = [entry.variant];
    if (typeof entry.row.line === 'string') lines[id] = `${entry.run} ${entry.row.line}`;
    const verdict = verdictOf(known, who, entry);
    for (const item of verdict?.items ?? []) byItem.set(item, [...(byItem.get(item) ?? []), id]);
    if (entry.kind !== 'P') pool.push({ id, label: verdict?.label ?? 'unverified', defect: verdict?.defect ?? -1, code: verdict?.code ?? false, explained: verdict?.explained ?? false });
  }
  const blind = sealed.blind.map((b) => ({ ...b, ids: byItem.get(`${b.list} ${b.item}`) ?? [] }));
  return { labels: { rows: [], pool, blind, clarity: clarity! }, findings, lines };
}

/** `clarity.json`: per site, what two readers said of the report of the new build. Without it the answers on the build before stand in. */
type Clarity = Record<string, Record<Reviewer, number[]>>;

function clarityOf(loop: Scoring): Clarity {
  const file = join(loop.folder, 'clarity.json');
  if (!existsSync(file)) return {};
  const answers = readJson<Clarity>(file);
  for (const [site, of] of Object.entries(answers)) for (const who of REVIEWERS) if (!isWholeAnswer(of[who])) throw new Error(`clarity.json: ${site} ${who}: five numbers from 0 to 3 are needed`);
  return answers;
}

function sealedSitting(loop: Scoring): { scoring: Scoring; data: ScoringData } {
  if (loop.judged === undefined) throw new Error('scoring.json names no `judged`: the folder of the sealed scoring whose labels the loop looks up');
  const scoring = readScoring(loop.judged);
  const [start, last] = [loop.builds.before, scoring.builds.after];
  if (start === undefined || join(start.runs, start.folder) !== join(last.runs, last.folder)) throw new Error('builds.before is not the new build of the sealed scoring');
  return { scoring, data: readSitting(scoring) };
}

export interface PartsOf {
  parts: number[];
  /** parts 1 to 5 by rubric 3, the headline (D657) */
  rubric3: number[];
  /** of 90; absent while a finding has no label */
  total?: string;
  /** part 3 with every finding of a joined line counted by itself (D650) */
  apart?: number;
}
export interface LoopFigures {
  reviewers: Record<Reviewer, Record<Role, PartsOf>>;
  /** parts 1 to 5 of each site alone, the mean of both reviewers */
  sites: Array<{ site: string } & Record<Role, number[]>>;
  asked: Asked[];
  lost: Lost[];
  /** the sites whose part 4 is still that of the build before */
  notRead: string[];
}

export function loopOf(loop: Scoring, { write = false }: { write?: boolean } = {}): LoopFigures {
  const sealed = sealedSitting(loop);
  const known = knownWords(sealed, learnedIn(loop));
  const clarity = clarityOf(loop);
  const sites = loop.sites.map((site) => site.id);
  const found = sites.map((site) => {
    const runs = runsOfSite(loop, site);
    const hider = hiderFor(loop, runs);
    return { site, runs, hider, entries: entriesOf(site, runs, hider) };
  });
  const asked = found.flatMap(({ entries }) => entries.filter((entry) => !isKnown(known, entry)));
  const counted = new Set(asked.map((entry) => at(entry.site, entry.key)));
  const key: ScoringData['key'] = { letters: Object.fromEntries(sites.map((site) => [site, { X: 'before', Y: 'after' }])), findings: {}, rows: {}, notes: {} };
  const of = (who: Reviewer): ScoringData['reviewers'][Reviewer] => ({
    setup: { notes: [], obstacles: [] },
    sites: Object.fromEntries(
      found.map(({ site, entries }) => {
        const labels = sealed.data.reviewers[who].sites[site]!;
        const letter = Object.entries(sealed.data.key.letters[site]!).find(([, role]) => role === 'after')![0];
        const before = labels.clarity![letter]!;
        const made = siteLabels(entries, known, who, labels, { X: before, Y: clarity[site]?.[who] ?? before });
        key.findings[site] = made.findings;
        key.lines = { ...key.lines, [site]: made.lines };
        return [site, made.labels];
      }),
    ),
  });
  // a counted problem without a label is left out of part 1, and there is no total then
  const missing = (who: Reviewer): Known[] => asked.filter((e) => e.kind === 'P').map((e) => ({ site: e.site, groupKey: e.key.slice(2), label: 'unverified' as const, defect: -1 })).filter((k) => !known.ledger[who].some((l) => l.site === k.site && l.groupKey === k.groupKey));
  const crawls = (role: Role): ScoringData['crawls'][Role] => Object.fromEntries(found.map(({ site, runs }) => [site, runs.crawls.filter((c) => c.variant === role).map((c) => crawlOf(c.report))]));
  const data: ScoringData = { sites, repeats: [], reviewers: { A: of('A'), B: of('B') }, key, ledger: { A: [...known.ledger.A, ...missing('A')], B: [...known.ledger.B, ...missing('B')] }, gone: sealed.data.gone, crawls: { before: crawls('before'), after: crawls('after') } };
  const judged = { A: new Judged(data, 'A'), B: new Judged(data, 'B') };
  const partsOf = (who: Reviewer, role: Role): PartsOf => {
    const parts = judged[who].siteParts(role, ...sites);
    const apart = judged[who].apart(role, sites);
    return { parts, rubric3: judged[who].partsOfThree(role, sites), ...(apart === undefined ? {} : { apart: apart.points }), ...(asked.some((e) => e.variant === role) ? {} : { total: totalOf(parts) }) };
  };
  const mean = (role: Role, site: string): number[] => judged.A.siteParts(role, site).map((points, i) => (points + judged.B.siteParts(role, site)[i]!) / 2);
  if (write) for (const { site, runs, hider, entries } of found) writeAsk(loop, { site, runs, hider, entries, asked: entries.filter((e) => counted.has(at(e.site, e.key))), known, listed: sealed.scoring });
  return {
    reviewers: { A: { before: partsOf('A', 'before'), after: partsOf('A', 'after') }, B: { before: partsOf('B', 'before'), after: partsOf('B', 'after') } },
    sites: sites.map((site) => ({ site, before: mean('before', site), after: mean('after', site) })),
    asked,
    lost: lostPoints(judged, data, found.flatMap(({ entries }) => entries), 'after'),
    notRead: sites.filter((site) => clarity[site] === undefined),
  };
}

export { learn } from './loop-ask.ts';
