import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { REVIEWERS, readJson, runsOf, type Reviewer, type Scoring, type Site } from './config.ts';
import { hiderOf, type RunFacts } from './hide.ts';
import type { FindingLabel, Label, SiteLabels } from './labels.ts';
import { inPlace, KINDS, putBriefs, putEvidence, refuseTells, reviewedRun, withPictures, write } from './layout.ts';
import { labelsFile, refuseBroken } from './material.ts';
import { aiPool, codePool, randomOf, rowsToLabel, sharedKeys, type Random } from './pool.ts';
import { crawlOf } from './report.ts';

/**
 * The unseen sites (`PROTOCOL.md`): one build, one crawl a site, judged for truth only. There is no build to compare with, no
 * blind list and no score of 100.
 */

export const FINDING_KINDS = ['must fix', 'advice', 'AI finding', 'anomaly'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
type Kinds = Record<string, FindingKind>;

function putSite(scoring: Scoring, { id, crawlOnly }: Site, review: string, random: Random): Kinds {
  if (crawlOnly && runsOf(scoring, id, 'after', 'specrun').length > 0) throw new Error(`${id}: marked crawlOnly, but its journeys have run: their findings would be left out`);
  const runs = KINDS.filter(({ kind }) => kind === 'full' || !crawlOnly).map((kind) => reviewedRun(scoring, id, 'after', kind));
  const { folder, repeat } = scoring.builds.after;
  const hider = hiderOf(runs.map((run) => run.report as RunFacts), scoring.hide, [folder, repeat]);
  const crawl = runs[0]!;
  const pool = aiPool(runs, random);
  const rows = rowsToLabel({ site: id, crawls: [{ variant: 'after', folder: crawl.folder, report: crawl.report }], isKnown: () => false, details: sharedKeys([crawl.report], [crawl.report]), random });
  write(join(review, id, 'pool.json'), hider.hideIn({ site: id, ai: pool.ai, anomaly: pool.anomaly, code: codePool([crawl]).code }));
  write(join(review, id, 'rows.json'), hider.hideIn(withPictures(rows.rows, join(review, id))));
  for (const { run, folder: from } of runs) putEvidence(from, join(review, id, 'evidence', run));
  refuseTells(join(review, id), id, hider);
  const { counted } = crawlOf(crawl.report);
  return {
    ...Object.fromEntries(Object.entries(rows.groupKeys).map(([row, groupKey]) => [row, counted.get(groupKey) === true ? 'must fix' : 'advice'] as const)),
    ...Object.fromEntries(Object.keys(pool.key).map((row) => [row, row.startsWith('R') ? 'AI finding' : 'anomaly'] as const)),
  };
}

export function layOutUnseen(scoring: Scoring, seed: string = randomUUID()): Record<string, Kinds> {
  if (scoring.builds.before !== undefined) throw new Error('scoring.json: the unseen sites have no builds.before; use `layout` to compare two builds');
  return inPlace(scoring, (work) => {
    const random = randomOf(seed);
    const review = join(work, 'review');
    const kinds = Object.fromEntries(scoring.sites.map((site) => [site.id, putSite(scoring, site, review, random)]));
    putBriefs(scoring, review, { 'BRIEF.md': 'reviewer-unseen.md' });
    write(join(work, 'lead', 'sealed', 'key.json'), { seed, kinds });
    return kinds;
  });
}

/** How often each label was given, and how many defects are behind the real ones. */
export type UnseenTally = Record<Label, number> & { once: number };
type PerKind = Record<FindingKind, UnseenTally>;

const none = (): PerKind => Object.fromEntries(FINDING_KINDS.map((kind) => [kind, { real: 0, trivial: 0, false: 0, unverified: 0, once: 0 }])) as PerKind;

export function tallyUnseen(labels: readonly FindingLabel[], kinds: Kinds): PerKind {
  const tally = none();
  const seen = new Set<string>();
  for (const { id, label, defect } of labels) {
    const kind = kinds[id];
    if (kind === undefined) throw new Error(`${id} is not in the key`);
    tally[kind][label] += 1;
    if (label === 'real' && !seen.has(`${kind} ${defect}`)) tally[kind].once += 1;
    if (label === 'real') seen.add(`${kind} ${defect}`);
  }
  return tally;
}

export type UnseenFigures = Record<Reviewer, { sites: Record<string, PerKind>; all: PerKind }>;

export function scoreUnseen(scoring: Scoring): UnseenFigures {
  refuseBroken(scoring);
  const { kinds } = readJson<{ kinds: Record<string, Kinds> }>(join(scoring.folder, 'lead', 'sealed', 'key.json'));
  const reviewer = (who: Reviewer): UnseenFigures[Reviewer] => {
    const sites = Object.fromEntries(
      scoring.sites.map(({ id }) => {
        const { rows, pool } = readJson<SiteLabels>(labelsFile(scoring, who, id));
        return [id, tallyUnseen([...rows, ...pool], kinds[id]!)];
      }),
    );
    const all = none();
    for (const site of Object.values(sites)) for (const kind of FINDING_KINDS) for (const name of Object.keys(all[kind]) as Array<keyof UnseenTally>) all[kind][name] += site[kind][name];
    return { sites, all };
  };
  return { A: reviewer('A'), B: reviewer('B') };
}

function cell(tally: UnseenTally): string {
  const judged = tally.real + tally.trivial + tally.false;
  const share = judged === 0 ? 'none judged' : `${Math.round((100 * tally.real) / judged)} percent real`;
  return `${tally.real} real (${tally.once} defects), ${tally.trivial} trivial, ${tally.false} false, ${tally.unverified} unverified: ${share}`;
}

/** `alone`: the sites that were judged by their crawl alone. */
export function printedUnseen(figures: UnseenFigures, alone: readonly string[] = []): string {
  return REVIEWERS.flatMap((who) => [
    `## Reviewer ${who}`,
    '',
    '| Kind | All sites |',
    '|---|---|',
    ...FINDING_KINDS.map((kind) => `| ${kind} | ${cell(figures[who].all[kind])} |`),
    '',
    ...Object.entries(figures[who].sites).map(([site, tally]) => `- ${site}${alone.includes(site) ? ' (crawl only)' : ''}: ${FINDING_KINDS.map((kind) => `${kind} ${cell(tally[kind])}`).join('; ')}`),
    '',
  ]).join('\n');
}
