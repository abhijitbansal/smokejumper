import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { REVIEWERS, folderOf, readJson, runsOf, variantsOf, type Reviewer, type Role, type RunKind, type Scoring, type Variant } from './config.ts';
import type { Gone, Key, Known, ScoringData } from './figures.ts';
import { problemsOf, problemsOfSetup, type SetupLabels, type SiteLabels, type SiteMaterial } from './labels.ts';
import { crawlOf, type Report } from './report.ts';
import { refuseThawed } from './run.ts';
import { brokenSeals, seal } from './seal.ts';
import { isShown, sealShown, shownAnswers, shownBroken, shownProblems } from './shown.ts';
import { commandsIn, firstSteps, type Agent } from './steps.ts';

/**
 * The files of one sitting, in the private folder:
 *   review/            what both reviewers read: the pools, the blind lists, the reports and the evidence
 *   labels/A, labels/B what each of them writes
 *   lead/sealed/       which build is behind what, and the labels of earlier sittings
 *   lead/gone/         the listed problems that a site has fixed
 *   shown/, labels-shown/  part 4 with the summary shown (`shown.ts`)
 *   lead/*.sha256      the seals
 */
export const SEALS = ['material', 'lead', 'gone', 'A', 'B'] as const;
/** The copy of `scoring.json` under the seal of the lead. */
export const SEALED_SCORING = 'scoring.json';
export type Sealed = (typeof SEALS)[number];
/** The second answers of each reviewer, sealed apart: their first ones are sealed before they see the summary. */
export const SHOWN_SEALS = ['shown-A', 'shown-B'] as const;

const FOLDERS: Record<Sealed, string[]> = { material: ['review'], lead: ['lead', 'sealed'], gone: ['lead', 'gone'], A: ['labels', 'A'], B: ['labels', 'B'] };
const sealedFolder = (scoring: Scoring, what: Sealed): string => join(scoring.folder, ...FOLDERS[what]);
const sealFile = (scoring: Scoring, what: Sealed): string => join(scoring.folder, 'lead', `${what}.sha256`);

/** The names of the problems of a blind list: `- R1. text`, `1. F1. text`, `7. text` or `**B2.** text`. */
export const itemsOf = (list: string): string[] => [...list.matchAll(/^(?:[-*] )?(?:\d+\. )?(?:\*\*)?([A-Z]{0,3}\d+)[.:)]/gm)].map((match) => match[1] as string);

function defectsIn(file: string): Pick<SiteMaterial, 'defects' | 'firstNew'> {
  const { next, known } = readJson<{ next: number; known: Array<{ defect: number }> }>(file);
  return { defects: known.map((d) => d.defect), firstNew: next };
}

interface Pool {
  ai: Array<{ id: string }>;
  anomaly: Array<{ id: string }>;
  code: Array<{ id: string }>;
  idea?: Array<{ id: string }>;
}
const ids = (rows: ReadonlyArray<{ id: string }>): string[] => rows.map((row) => row.id);

export function materialOf(scoring: Scoring, site: string, who: Reviewer): SiteMaterial {
  const folder = join(scoring.folder, 'review', site);
  const pool = readJson<Pool>(join(folder, 'pool.json'));
  const defects = join(folder, `defects-${who}.json`);
  const compared = scoring.builds.before !== undefined;
  const list = (name: Reviewer): string[] => (!compared ? [] : itemsOf(readFileSync(join(folder, `blind-${name}.md`), 'utf8')));
  return {
    rows: ids(readJson<Array<{ id: string }>>(join(folder, 'rows.json'))),
    pool: [...ids(pool.ai), ...ids(pool.anomaly)],
    code: ids(pool.code),
    ...(pool.idea === undefined ? {} : { ideas: ids(pool.idea) }),
    blind: { A: list('A'), B: list('B') },
    letters: compared ? ['X', 'Y'] : [],
    ...(existsSync(defects) ? defectsIn(defects) : {}),
  };
}

function goneProblems(scoring: Scoring): string[] {
  const listed = new Set(scoring.sites.flatMap(({ id }) => Object.entries(materialOf(scoring, id, 'A').blind).flatMap(([list, items]) => items.map((item) => `${id} ${list} ${item}`))));
  const gone = readJson<Gone[]>(join(scoring.folder, 'lead', 'gone', 'gone.json'));
  if (!Array.isArray(gone)) return ['gone: a list is needed'];
  const names = gone.map(({ site, list, item }) => `${site} ${list} ${item}`);
  return names.flatMap((name, i) => (!listed.has(name) ? [`gone: ${name} is in no blind list`] : names.indexOf(name) !== i ? [`gone: ${name} stands twice`] : []));
}

export const labelsFile = (scoring: Scoring, who: Reviewer, name: string): string => join(scoring.folder, 'labels', who, `${name}.json`);
const setupIds = (scoring: Scoring): string[] => ids(readJson<Array<{ id: string }>>(join(scoring.folder, 'review', 'setup.json')));

/** The steps that a sitting asks for; a sitting laid out before rubric 2 asks for none. */
function stepIds(scoring: Scoring): string[] | undefined {
  const file = join(scoring.folder, 'review', 'steps.json');
  return existsSync(file) ? ids(readJson<Array<{ id: string }>>(file)) : undefined;
}

/** The sitting asks which obstacles blocked somebody; one laid out before D638 does not. */
const asksBlocked = (scoring: Scoring): boolean => existsSync(join(scoring.folder, 'review', 'blocked.json'));

/** What is missing or wrong in the files of one reviewer, one line each. */
export function checkReviewer(scoring: Scoring, who: Reviewer): string[] {
  const perSite = scoring.sites.flatMap(({ id }) => {
    const file = labelsFile(scoring, who, id);
    if (!existsSync(file)) return [`${id}: there is no file ${id}.json`];
    return problemsOf(readJson<SiteLabels>(file), materialOf(scoring, id, who)).map((problem) => `${id}: ${problem}`);
  });
  // the unseen sites are judged for truth only
  if (scoring.builds.before === undefined) return perSite;
  const file = labelsFile(scoring, who, 'setup');
  return [...perSite, ...(existsSync(file) ? problemsOfSetup(readJson<SetupLabels>(file), setupIds(scoring), stepIds(scoring), asksBlocked(scoring)) : ['setup: there is no file setup.json'])];
}

/** What `check` says: the labels, and the second answers once the reports with their summary are laid out. */
export const checkAll = (scoring: Scoring, who: Reviewer): string[] => [...checkReviewer(scoring, who), ...(isShown(scoring) ? shownProblems(scoring, who) : [])];

/** Seals one part. The labels of a reviewer are sealed only when they are complete. */
export function sealPart(scoring: Scoring, what: Sealed | (typeof SHOWN_SEALS)[number]): number {
  if (what === 'shown-A' || what === 'shown-B') return sealShown(scoring, what === 'shown-A' ? 'A' : 'B');
  if (what === 'gone') {
    const problems = goneProblems(scoring);
    if (problems.length > 0) throw new Error(`the list is wrong, so it is not sealed:\n  ${problems.join('\n  ')}`);
  }
  if (what === 'A' || what === 'B') {
    // nobody decides what a site has fixed after seeing a label
    if (scoring.builds.before !== undefined && !existsSync(sealFile(scoring, 'gone'))) throw new Error('seal "gone" first: it is decided before a label is opened');
    const problems = checkReviewer(scoring, what);
    if (problems.length > 0) throw new Error(`the labels of ${what} are not complete, so they are not sealed:\n  ${problems.join('\n  ')}`);
  }
  return seal(sealedFolder(scoring, what), sealFile(scoring, what)).length;
}

/** Every seal holds and no label is missing, or nothing is computed. */
export function refuseBroken(scoring: Scoring): void {
  const parts = SEALS.filter((what) => what !== 'gone' || scoring.builds.before !== undefined);
  const broken = parts.flatMap((what) => {
    const broken = brokenSeals(sealedFolder(scoring, what), sealFile(scoring, what));
    return broken.length === 0 ? [] : [`the seal "${what}" does not hold: ${broken.slice(0, 5).join(', ')}${broken.length > 5 ? ` and ${broken.length - 5} more` : ''}`];
  });
  if (scoring.builds.before !== undefined) broken.push(...shownBroken(scoring));
  if (broken.length > 0) throw new Error(broken.join('\n'));
  const written = (...name: string[]): string => readFileSync(join(scoring.folder, ...name), 'utf8');
  if (written('scoring.json') !== written('lead', 'sealed', SEALED_SCORING)) throw new Error('scoring.json changed since the lay-out');
  refuseThawed(scoring);
  const incomplete = REVIEWERS.flatMap((who) => checkReviewer(scoring, who).map((problem) => `${who}: ${problem}`));
  if (incomplete.length > 0) throw new Error(`the labels are not complete:\n  ${incomplete.join('\n  ')}`);
}

function stepsOfAgent(scoring: Scoring, site: string, variant: Variant): Agent['steps'] {
  const log = join(folderOf(scoring, site, variant), 'commands.log');
  const ids = (kind: RunKind): Set<string> => new Set(runsOf(scoring, site, variant, kind).map((run) => basename(run)));
  return firstSteps(existsSync(log) ? commandsIn(readFileSync(log, 'utf8')) : [], { full: ids('full'), specrun: ids('specrun') });
}

/** What every site agent did of the ten steps. A repeat starts from a copy of the crawl and the spec pack of its site. */
export function agentsOf(scoring: Scoring): Agent[] {
  return scoring.sites.flatMap(({ id }) =>
    variantsOf(scoring, id).map((variant): Agent => {
      const own = stepsOfAgent(scoring, id, variant);
      if (!variant.endsWith('2')) return { site: id, variant, steps: own };
      const site = stepsOfAgent(scoring, id, variant.replace('2', '') as Role);
      const copied = Object.fromEntries((['crawl', 'spec-pack'] as const).flatMap((step) => (site[step] === undefined ? [] : [[step, site[step]]])));
      return { site: id, variant, steps: { ...own, ...copied } };
    }),
  );
}

/** Reads a sealed sitting. Refuses when a seal is missing or broken, or a site has not two crawls of each build. */
export function readSitting(scoring: Scoring): ScoringData {
  refuseBroken(scoring);
  const sites = scoring.sites.map((site) => site.id);
  const lead = <T>(...name: string[]): T => readJson<T>(join(scoring.folder, 'lead', ...name));
  const crawls = (role: Role): ScoringData['crawls'][Role] =>
    Object.fromEntries(
      sites.map((site) => {
        const runs = runsOf(scoring, site, role, 'full');
        if (runs.length !== 2) throw new Error(`${site}: the build ${role} has ${runs.length} finished crawls; the two that count are needed, and no other`);
        return [site, runs.map((run) => crawlOf(readJson<Report>(join(run, 'report.json'))))];
      }),
    );
  const reviewer = (who: Reviewer): ScoringData['reviewers'][Reviewer] => ({
    sites: Object.fromEntries(sites.map((site) => [site, { ...readJson<SiteLabels>(labelsFile(scoring, who, site)), ...shownAnswers(scoring, who, site) }])),
    setup: readJson<SetupLabels>(labelsFile(scoring, who, 'setup')),
  });
  return {
    sites,
    repeats: scoring.repeats,
    reviewers: { A: reviewer('A'), B: reviewer('B') },
    key: lead<Key>('sealed', 'key.json'),
    ledger: lead<Record<Reviewer, Known[]>>('sealed', 'ledger.json'),
    gone: lead<Gone[]>('gone', 'gone.json'),
    crawls: { before: crawls('before'), after: crawls('after') },
    ...(stepIds(scoring) === undefined ? {} : { agents: agentsOf(scoring) }),
  };
}
