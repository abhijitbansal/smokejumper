import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REVIEWERS, folderOf, readJson, runsOf, variantsOf, type Reviewer, type Role, type RunKind, type Scoring, type Variant } from './config.ts';
import type { Key, Known } from './figures.ts';
import { hiderOf, textsOf, type Hider, type RunFacts } from './hide.ts';
import { BLOCKED, FIRST_NEW_DEFECT } from './labels.ts';
import { itemsOf, SEALED_SCORING } from './material.ts';
import { aiPool, codePool, ideaPool, knownDefects, notesIn, randomOf, rowsToLabel, sharedKeys, shuffled, type CrawlRun, type Random, type RowToLabel, type Run } from './pool.ts';
import type { Report } from './report.ts';
import { refuseThawed } from './run.ts';
import { filesUnder, refuseUnsealed, seal } from './seal.ts';
import { hasSummary, withoutPacked, withoutSummary } from './shown.ts';
import { STEPS } from './steps.ts';

/** Lays out one sitting: `review/` for the two blind reviewers and `lead/` for the lead, both sealed. */

export interface FoundRun extends Run {
  folder: string;
}
export interface SiteRuns {
  id: string;
  /** the reviewed crawl and the reviewed journeys of every variant */
  reviewed: FoundRun[];
  /** both crawls of both builds */
  crawls: CrawlRun[];
}

type Kind = { kind: RunKind; run: Run['run'] };
export const KINDS: readonly Kind[] = [{ kind: 'full', run: 'crawl' }, { kind: 'specrun', run: 'journeys' }];
const ROLES: readonly Role[] = ['before', 'after'];
const HERE = dirname(fileURLToPath(import.meta.url));

export const reportOf = (folder: string): Report => readJson<Report>(join(folder, 'report.json'));

function lastReviewed(scoring: Scoring, site: string, variant: Variant, { kind, run }: Kind): FoundRun | undefined {
  const last = runsOf(scoring, site, variant, kind).map((folder) => ({ variant, run, folder, report: reportOf(folder) })).filter(({ report }) => report.review?.findings !== undefined).at(-1);
  const stored = last?.report.review?.storedAnswers ?? [];
  if (stored.length > 0) throw new Error(`${site}: a picture job of the reviewed ${run} of the build ${variant} has a stored answer (${stored.map(({ job }) => job).join(', ')}): every reading of the benchmark is a new one (review --fresh)`);
  if (last?.report.review?.level === 'economy') throw new Error(`${site}: the reviewed ${run} of the build ${variant} was read at the economy level, which has no official score (D660): review at the thorough level`);
  return last;
}

/** Before a build is frozen: afterwards nothing can be read anew. */
export function refuseStoredAnswers(scoring: Scoring, role: Role): void {
  for (const { id } of scoring.sites) for (const variant of variantsOf(scoring, id)) if (variant.startsWith(role)) for (const kind of KINDS) lastReviewed(scoring, id, variant, kind);
}

/** The last run of a kind that the site agent reviewed. A review with a stored answer is no reading of its own (D651). */
export function reviewedRun(scoring: Scoring, site: string, variant: Variant, kind: Kind): FoundRun {
  const last = lastReviewed(scoring, site, variant, kind);
  if (last === undefined) throw new Error(`${site}: the build ${variant} has no reviewed ${kind.run}`);
  return last;
}

function crawlsOf(scoring: Scoring, site: string, role: Role): CrawlRun[] {
  const runs = runsOf(scoring, site, role, 'full');
  if (runs.length !== 2) throw new Error(`${site}: the build ${role} has ${runs.length} finished crawl${runs.length === 1 ? '' : 's'}, two are needed`);
  return runs.map((folder) => ({ variant: role, folder, report: reportOf(folder) }));
}

export const runsOfSite = (scoring: Scoring, id: string): SiteRuns => ({
  id,
  crawls: ROLES.flatMap((role) => crawlsOf(scoring, id, role)),
  reviewed: variantsOf(scoring, id).flatMap((variant) => KINDS.map((kind) => reviewedRun(scoring, id, variant, kind))),
});

export function write(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 1)}\n`);
}

/** Copies the pictures of the rows beside them, under names that say nothing. */
export function withPictures(rows: readonly RowToLabel[], siteFolder: string): RowToLabel[] {
  mkdirSync(join(siteFolder, 'pictures'), { recursive: true });
  return rows.map((row) => {
    if (row.picture === undefined) return row;
    if (!existsSync(row.picture)) throw new Error(`a picture is missing: ${row.picture}`);
    const picture = `pictures/${row.id}${extname(row.picture)}`;
    copyFileSync(row.picture, join(siteFolder, picture), constants.COPYFILE_FICLONE);
    return { ...row, picture };
  });
}

/** The report a user would share, or the plain one. */
function pageOf(folder: string): string {
  const shared = readdirSync(folder).find((name) => /^smokejumper-.*\.html$/.test(name));
  return join(folder, shared ?? 'report.html');
}

/** The pictures and the page texts of a run. */
export function putEvidence(run: string, to: string): void {
  for (const part of ['screenshots', 'snapshots']) {
    const from = join(run, part);
    if (!existsSync(from)) throw new Error(`the evidence is missing: ${from}`);
    cpSync(from, join(to, part), { recursive: true, mode: constants.COPYFILE_FICLONE });
  }
}

const REPORT_FILES: ReadonlyArray<[string, (folder: string) => string]> = [['summary.md', (folder) => join(folder, 'summary.md')], ['report.html', pageOf]];

/** Whether a report of this build has a summary on any site: then all its reports are judged a second time. */
const writesSummary = (sites: readonly SiteRuns[], role: Role): boolean =>
  sites.some((site) => site.reviewed.some((r) => r.variant === role && REPORT_FILES.some(([, from]) => hasSummary(readFileSync(from(r.folder), 'utf8')))));

/** The reports without their summary, for the score; those of a build that writes one also as they are, in `shown`. */
function putReports(runs: SiteRuns, letters: Record<string, Role>, siteFolder: string, hider: Hider, shown: { folder: string; roles: readonly Role[] }): void {
  for (const [letter, role] of Object.entries(letters)) {
    for (const { run, folder } of runs.reviewed.filter((r) => r.variant === role)) {
      const out = join(siteFolder, 'reports', letter, run);
      for (const [name, from] of REPORT_FILES) {
        const where = `${runs.id}/${run}/${name}`;
        const text = hider.hide(withoutPacked(readFileSync(from(folder), 'utf8'), where));
        write(join(out, name), withoutSummary(text, where));
        if (shown.roles.includes(role)) write(join(shown.folder, letter, run, name), text);
      }
      putEvidence(folder, join(siteFolder, 'evidence', `${run}-${letter}`));
    }
  }
}

interface Sitting {
  scoring: Scoring;
  review: string;
  /** where the reports with their summary wait, and the builds that write one */
  shown: { folder: string; roles: readonly Role[] };
  random: Random;
  ledger: Record<Reviewer, Known[]>;
  details: ReturnType<typeof sharedKeys>;
  key: Key;
}

export function hiderFor(scoring: Scoring, runs: SiteRuns): Hider {
  const builds = ROLES.map((role) => scoring.builds[role]!);
  // a note may quote the call of `bench.ts tool <folder> <site> <build>`
  const calls = variantsOf(scoring, runs.id).flatMap((variant) => [`${runs.id} ${variant}`, ...(variant.endsWith('2') ? [variant] : [])]);
  // whole paths first, so that no other part of a path tells the build
  const paths = [scoring.folder, ...builds.flatMap((build) => [build.runs, build.tool ?? [], build.frozen === undefined ? [] : dirname(build.frozen)].flat())];
  return hiderOf([...runs.crawls, ...runs.reviewed].map((r) => r.report as RunFacts), [...scoring.hide, ...calls, ...paths], builds.flatMap((build) => [build.folder, build.repeat]));
}

function putLists(scoring: Scoring, site: string, siteFolder: string): void {
  for (const who of REVIEWERS) {
    const file = join(scoring.lists!, `${site}-${who}.md`);
    const list = readFileSync(file, 'utf8');
    if (itemsOf(list).length === 0) throw new Error(`${file} names no problem`);
    write(join(siteFolder, `blind-${who}.md`), list);
  }
}

/** Only what a tell would give away in the reports and the pools: the evidence is the page itself, the same for both builds. */
export function refuseTells(siteFolder: string, site: string, hider: Hider): void {
  for (const name of filesUnder(siteFolder)) {
    if (name.startsWith('evidence/') || name.startsWith('pictures/')) continue;
    const raw = readFileSync(join(siteFolder, name), 'utf8');
    // parsed, so a file that hiding broke stops the lay-out too
    const words = name.startsWith('blind-') ? hider.tellsFolder(raw) : hider.tells(name.endsWith('.json') ? textsOf(JSON.parse(raw)) : raw);
    if (words.length > 0) throw new Error(`${site}/${name} still says ${words.join(', ')}`);
  }
}

function putSite(sitting: Sitting, runs: SiteRuns, hider: Hider): void {
  const { scoring, random, ledger, key } = sitting;
  const { id } = runs;
  const folder = join(sitting.review, id);
  const pool = aiPool(runs.reviewed, random);
  const code = codePool(runs.reviewed);
  const isKnown = (groupKey: string): boolean => REVIEWERS.every((who) => ledger[who].some((k) => k.site === id && k.groupKey === groupKey));
  const rows = rowsToLabel({ site: id, crawls: runs.crawls, isKnown, reporting: runs.reviewed, details: sitting.details, random });
  const ideas = ideaPool(runs.reviewed, random);
  write(join(folder, 'pool.json'), hider.hideIn({ site: id, ai: pool.ai, anomaly: pool.anomaly, code: code.code, ...(ideas.rows.length === 0 ? {} : { idea: ideas.rows }) }));
  write(join(folder, 'rows.json'), hider.hideIn(withPictures(rows.rows, folder)));
  for (const who of REVIEWERS) {
    const mine = ledger[who].filter((k) => k.site === id);
    write(join(folder, `defects-${who}.json`), { next: Math.max(FIRST_NEW_DEFECT, ...mine.map((k) => k.defect + 1)), known: hider.hideIn(knownDefects(mine, id, runs.crawls.map((c) => c.report))) });
  }
  const [x, y] = shuffled(ROLES, random);
  key.letters[id] = { X: x!, Y: y! };
  key.findings[id] = { ...pool.key, ...code.key, ...rows.key, ...ideas.key };
  if (Object.keys(pool.lines).length > 0) key.lines = { ...key.lines, [id]: pool.lines };
  key.rows[id] = rows.groupKeys;
  putLists(scoring, id, folder);
  const shown = join(sitting.shown.folder, id);
  putReports(runs, key.letters[id], folder, hider, { ...sitting.shown, folder: shown });
  refuseTells(folder, id, hider);
  if (existsSync(shown)) refuseTells(shown, `shown/${id}`, hider);
}

function putNotes(sitting: Sitting, hiders: ReadonlyMap<string, Hider>): void {
  const { scoring, random, review, key } = sitting;
  // a note of one site may speak of another
  const hide = (text: string): string => [...hiders.values()].reduce((t, hider) => hider.hide(t), text);
  const notes = scoring.sites.flatMap(({ id }) =>
    variantsOf(scoring, id).flatMap((variant) => {
      const log = readFileSync(join(folderOf(scoring, id, variant), 'friction.md'), 'utf8');
      return notesIn(log).map((text) => ({ site: id, variant, text: hide(text) }));
    }),
  );
  const shown = shuffled(notes, random).map(({ site, variant, text }, i) => {
    const id = `S${String(i + 1).padStart(3, '0')}`;
    key.notes[id] = { site, variant };
    return { id, text };
  });
  const words = new Set([...hiders.values()].flatMap((hider) => hider.tells(textsOf(shown.map((note) => note.text)))));
  if (words.size > 0) throw new Error(`setup.json still says ${[...words].join(', ')}`);
  write(join(review, 'setup.json'), shown);
}

export function putBriefs(scoring: Scoring, review: string, briefs: Record<string, string>): void {
  const fill = (text: string): string =>
    text.replaceAll('{{REVIEW}}', join(scoring.folder, 'review')).replaceAll('{{LABELS}}', join(scoring.folder, 'labels')).replaceAll('{{SITES}}', scoring.sites.map((site) => site.id).join(', '));
  for (const [name, brief] of Object.entries(briefs)) write(join(review, name), fill(readFileSync(join(HERE, 'briefs', brief), 'utf8')));
  write(join(review, 'RUBRIC.md'), readFileSync(join(HERE, 'RUBRIC.md'), 'utf8'));
}

export interface LaidOut {
  /** how many problems the frozen lists hold: `PROTOCOL.md` says 144 and 161 */
  listed: Record<Reviewer, number>;
  sites: Array<{ site: string; ai: number; anomalies: number; rows: number }>;
  notes: number;
}

function build(scoring: Scoring, seed: string, work: string): LaidOut {
  const runs = scoring.sites.map((site) => runsOfSite(scoring, site.id));
  const reports = (role: Role): Report[] => runs.flatMap((site) => site.crawls.filter((c) => c.variant === role).map((c) => c.report));
  const sitting: Sitting = {
    scoring,
    review: join(work, 'review'),
    shown: { folder: join(work, 'lead', 'sealed', 'shown'), roles: ROLES.filter((role) => writesSummary(runs, role)) },
    random: randomOf(seed),
    ledger: readJson<Record<Reviewer, Known[]>>(scoring.ledger!),
    details: sharedKeys(reports('before'), reports('after')),
    key: { letters: {}, findings: {}, rows: {}, notes: {} },
  };
  const hiders = new Map(runs.map((site) => [site.id, hiderFor(scoring, site)]));
  for (const site of runs) putSite(sitting, site, hiders.get(site.id)!);
  putNotes(sitting, hiders);
  // says that the obstacles of this sitting name a step (rubric 2)
  write(join(sitting.review, 'steps.json'), STEPS);
  // says that they also say whether it blocked somebody (D638)
  write(join(sitting.review, 'blocked.json'), { blocked: BLOCKED });
  putBriefs(scoring, sitting.review, { 'BRIEF.md': 'reviewer.md', 'BRIEF-setup.md': 'reviewer-setup.md' });
  write(join(work, 'lead', 'sealed', 'key.json'), { seed, ...sitting.key });
  write(join(work, 'lead', 'sealed', 'ledger.json'), sitting.ledger);
  const count = (site: string, prefix: string): number => Object.keys(sitting.key.findings[site]!).filter((id) => id.startsWith(prefix)).length;
  const listed = (who: Reviewer): number => runs.map(({ id }) => itemsOf(readFileSync(join(sitting.review, id, `blind-${who}.md`), 'utf8')).length).reduce((a, b) => a + b, 0);
  return { listed: { A: listed('A'), B: listed('B') }, sites: runs.map(({ id }) => ({ site: id, ai: count(id, 'R'), anomalies: count(id, 'N'), rows: Object.keys(sitting.key.rows[id]!).length })), notes: Object.keys(sitting.key.notes).length };
}

/** Once per scoring. Built in a folder of its own and moved into place at the end, so a refusal leaves nothing half made. */
export function inPlace<T>(scoring: Scoring, make: (work: string) => T): T {
  for (const name of ['review', 'lead', 'labels']) if (existsSync(join(scoring.folder, name))) throw new Error(`${name} exists: a sitting is laid out once`);
  refuseThawed(scoring);
  const work = join(scoring.folder, `.layout-${randomUUID()}`);
  try {
    const made = make(work);
    copyFileSync(join(scoring.folder, 'scoring.json'), join(work, 'lead', 'sealed', SEALED_SCORING));
    seal(join(work, 'review'), join(work, 'lead', 'material.sha256'));
    seal(join(work, 'lead', 'sealed'), join(work, 'lead', 'lead.sha256'));
    for (const name of ['review', 'lead']) renameSync(join(work, name), join(scoring.folder, name));
    for (const who of REVIEWERS) mkdirSync(join(scoring.folder, 'labels', who), { recursive: true });
    return made;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function layOut(scoring: Scoring, seed: string = randomUUID()): LaidOut {
  if (scoring.builds.before === undefined) throw new Error('scoring.json: the lay-out needs builds.before; without it use `unseen-layout`');
  if (scoring.lists === undefined || scoring.ledger === undefined) throw new Error('scoring.json: the lay-out needs `lists` and `ledger`');
  refuseUnsealed(scoring.lists, true);
  refuseUnsealed(scoring.ledger, false);
  return inPlace(scoring, (work) => build(scoring, seed, work));
}
