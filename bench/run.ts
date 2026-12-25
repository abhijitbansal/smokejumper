import { constants, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { folderOf, frozenFile, readJson, runsOf, type Role, type Scoring, type Site, type Variant } from './config.ts';
import { refuseWords } from './hide.ts';
import { median } from './numbers.ts';
import type { Report } from './report.ts';
import { brokenSeals, filesUnder, seal } from './seal.ts';
import { hasRefused, links429, refuseRefused, TAKE_OUT, tool } from './tool.ts';

/** The steps that run a build on a site: crawls, spec packs, journeys. Sites are only read. */

export type Wait = (ms: number) => Promise<void>;
const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `PROTOCOL.md`, "Crawls". */
const BETWEEN_CRAWLS_MS = 60_000;
const MOST_LOAD_RATIO = 1.25;

const siteOf = (scoring: Scoring, id: string): Site => {
  const site = scoring.sites.find((s) => s.id === id);
  if (site === undefined) throw new Error(`${JSON.stringify(id)} is no site of this scoring; accepted: ${scoring.sites.map((s) => s.id).join(', ')}`);
  return site;
};

/** Without a build before it is a sitting of unseen sites: one crawl each, and robots.txt is obeyed. */
const isUnseen = (scoring: Scoring): boolean => scoring.builds.before === undefined;

const configOf = (site: Site, robots: boolean): string =>
  [
    `baseURL: ${site.baseURL ?? new URL(site.url).origin}`,
    'concurrency: 2',
    'runIdHost: false',
    'crawl:',
    '  maxPages: 12',
    ...(robots ? ['  robots: respect'] : []),
    ...(site.exclude === undefined || site.exclude.length === 0 ? [] : ['  exclude:', ...site.exclude.map((path) => `    - '${path.replaceAll("'", "''")}'`)]),
    'budget:',
    '  maxMinutes: 20',
    '',
  ].join('\n');

export interface Crawled {
  site: string;
  refused: boolean;
  crawls: number;
}

const hadLighthouse = (folder: string, run: string): boolean => {
  const log = join(folder, 'commands.log');
  return existsSync(log) && readFileSync(log, 'utf8').split('\n').some((line) => line.includes(` run=${basename(run)} `) && line.endsWith(' --lighthouse'));
};

/** The crawls of one build on one site: two, or one of an unseen site. A site that refuses gets no further request, in this call or a later one. */
export async function crawlSite(scoring: Scoring, id: string, role: Role, wait: Wait = sleep): Promise<Crawled> {
  const site = siteOf(scoring, id);
  refuseRefused(scoring, id);
  refuseWords([scoring.builds[role]?.folder ?? [], scoring.builds[role]?.repeat ?? []].flat());
  const done = (): string[] => runsOf(scoring, id, role, 'full');
  const wanted = isUnseen(scoring) ? 1 : 2;
  if (done().length >= wanted) throw new Error(`${id}: the build ${role} has ${done().length} finished crawl${wanted === 1 ? '' : 's'} already`);
  const folder = folderOf(scoring, id, role);
  if (done().length === 1 && hadLighthouse(folder, done()[0]!)) throw new Error(`${id}: only the crawl with Lighthouse is left; set both aside and crawl twice`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'smokejumper.config.yaml'), configOf(site, isUnseen(scoring)));
  while (done().length < wanted) {
    const before = done().length;
    if (before === 1) await wait(BETWEEN_CRAWLS_MS);
    await tool(scoring, id, role, ['crawl', site.url, '--run-id', 'full', ...(before === 1 ? ['--lighthouse'] : [])]);
    if (hasRefused(scoring, id)) return { site: id, refused: true, crawls: done().length };
    if (done().length === before) throw new Error(`${id}: the crawl left no report, see last-crawl.err`);
  }
  return { site: id, refused: false, crawls: wanted };
}

const loadsOf = (run: string): number[] => readJson<Report>(join(run, 'report.json')).pages.flatMap((page) => page.metrics?.loadMs || []);

/** The load rule: a crawl counts when its median page load is at most 1.25 times that of both crawls of the build before. */
export function loadRatios(scoring: Scoring, id: string): Array<{ run: string; ratio: number; counts: boolean }> {
  const [old, now] = [runsOf(scoring, id, 'before', 'full'), runsOf(scoring, id, 'after', 'full')];
  if (old.length !== 2 || now.length !== 2) throw new Error(`${id}: two crawls of each build are needed; there are ${old.length} and ${now.length}`);
  if ([...old, ...now].some((run) => loadsOf(run).length === 0)) throw new Error(`${id}: a crawl holds no page load`);
  const base = median(old.flatMap(loadsOf));
  return now.map((run) => {
    const ratio = median(loadsOf(run)) / base;
    return { run: basename(run), ratio, counts: ratio <= MOST_LOAD_RATIO };
  });
}

const packsOf = (scoring: Scoring, id: string, variant: Variant): string[] => {
  const base = join(folderOf(scoring, id, variant), '.smokejumper', 'runs', 'specs');
  return existsSync(base) ? readdirSync(base).sort().map((name) => join(base, name)).filter((run) => existsSync(join(run, 'plan'))) : [];
};

function lastOf(runs: readonly string[], what: string): string {
  const last = runs.at(-1);
  if (last === undefined) throw new Error(`there is no ${what}`);
  return last;
}

/** The second run of the AI part starts from a copy of the same crawl and the same pack, whose files name their own folder. */
function copyForRepeat(scoring: Scoring, id: string, role: Role): void {
  const [from, to] = [folderOf(scoring, id, role), folderOf(scoring, id, `${role}2`)];
  mkdirSync(to, { recursive: true });
  cpSync(join(from, 'smokejumper.config.yaml'), join(to, 'smokejumper.config.yaml'));
  for (const run of [lastOf(runsOf(scoring, id, role, 'full'), `crawl of ${id}`), lastOf(packsOf(scoring, id, role), `spec pack of ${id}`)]) {
    const target = run.replace(from, to);
    cpSync(run, target, { recursive: true, mode: constants.COPYFILE_FICLONE });
    for (const name of filesUnder(target).filter((file) => /\.(?:json|md|txt)$/.test(file))) {
      const text = readFileSync(join(target, name), 'utf8');
      if (text.includes(`${from}/`)) writeFileSync(join(target, name), text.replaceAll(`${from}/`, `${to}/`));
    }
  }
}

const FIRST_ROUTES = 4;

/** The routes of a site from `scoring.json`, or the first pages of its crawl that opened, in the order of the report. */
function routesFor(scoring: Scoring, id: string, role: Role): string[] {
  const { routes } = siteOf(scoring, id);
  if (routes.length > 0) return routes;
  const { pages } = readJson<Report>(join(lastOf(runsOf(scoring, id, role, 'full'), `crawl of ${id}`), 'report.json'));
  return [...new Set(pages.filter((page) => (page.status ?? 200) < 400).flatMap((page) => page.route ?? []))].slice(0, FIRST_ROUTES);
}

/** Out of the folder that `accept` reads, so that nobody drafts from a pack that was refused. */
function setAside(pack: string): void {
  const to = join(dirname(dirname(pack)), 'specs-refused');
  mkdirSync(to, { recursive: true });
  renameSync(pack, join(to, basename(pack)));
}

/** An unseen site that answered 429 on a link asked for fewer requests: nothing opens it any more (D548). */
function refuseAsked(scoring: Scoring, id: string, role: Role): void {
  refuseRefused(scoring, id);
  if (!isUnseen(scoring)) return;
  const asked = runsOf(scoring, id, role, 'full').some((run) => links429(readJson<Report>(join(run, 'report.json'))).size > 0);
  if (asked) throw new Error(`${id}: a link answered 429 in its crawl: write "crawlOnly": true beside it in scoring.json; it gets no further request (README.md, unseen sites)`);
}

/** The spec pack of one site, for the same routes with every build, and the copies of a repeat site. */
export async function packSite(scoring: Scoring, id: string, role: Role): Promise<void> {
  refuseAsked(scoring, id, role);
  const copy = scoring.repeats.includes(id) ? folderOf(scoring, id, `${role}2`) : undefined;
  if (copy !== undefined && existsSync(copy)) throw new Error(`${copy} exists: the pack of a repeat site is made once`);
  const before = packsOf(scoring, id, role).at(-1);
  const code = await tool(scoring, id, role, ['plan', '--pack', ...routesFor(scoring, id, role), '--run-id', 'specs']);
  const skipped = readFileSync(join(folderOf(scoring, id, role), 'last-plan.err'), 'utf8').split('\n').find((line) => line.startsWith('warning: skipped '));
  const problem = hasRefused(scoring, id)
    ? `${id} refused during the spec pack: it gets no further request. ${TAKE_OUT}`
    : skipped !== undefined
      ? `${id}: the pack lacks a route: ${skipped}`
      : code !== 0
        ? `${id}: the spec pack ended with ${code}, see last-plan.err`
        : undefined;
  if (problem !== undefined) {
    const pack = packsOf(scoring, id, role).at(-1);
    if (pack !== undefined && pack !== before) setAside(pack);
    throw new Error(problem);
  }
  if (copy !== undefined) copyForRepeat(scoring, id, role);
}

interface Draft {
  spec: string;
  digest: string;
  state: string;
}

function proposalsIn(value: unknown): Draft[] {
  if (typeof value !== 'object' || value === null) return [];
  const { digest, specId, state } = value as { digest?: unknown; specId?: unknown; state?: unknown };
  const own = typeof digest === 'string' && typeof specId === 'string' ? [{ spec: specId, digest, state: String(state) }] : [];
  return [...own, ...Object.values(value).flatMap(proposalsIn)];
}

/**
 * Accepts the drafts of the site agent as they are written and runs the journeys once. Read the drafts before. Gives back what
 * could not be accepted. After a crash it can be called again: the tool takes a draft that is accepted already as done.
 */
export async function accept(scoring: Scoring, id: string, variant: Variant): Promise<string[]> {
  refuseAsked(scoring, id, variant === 'before' || variant === 'before2' ? 'before' : 'after');
  if (runsOf(scoring, id, variant, 'specrun').length > 0) throw new Error(`${id}: the journeys of the build ${variant} have run already`);
  const pack = lastOf(packsOf(scoring, id, variant), `spec pack of ${id}`);
  await tool(scoring, id, variant, ['spec', 'proposals', pack, '--json']);
  const drafts = proposalsIn(readJson(join(folderOf(scoring, id, variant), 'last-spec.out')));
  if (drafts.length === 0) throw new Error(`${id}: the pack holds no draft`);
  const usable = (draft: Draft): boolean => draft.state === 'pending' || draft.state === 'accepted';
  if (!drafts.some(usable)) throw new Error(`${id}: no draft can be accepted: ${drafts.map((d) => `${d.spec} is ${d.state}`).join(', ')}`);
  for (const { spec, digest } of drafts.filter(usable)) {
    const code = await tool(scoring, id, variant, ['spec', 'accept', pack, spec, '--proposal', digest]);
    if (code !== 0) throw new Error(`${id}: the draft ${spec} was not accepted, see last-spec.err`);
  }
  await tool(scoring, id, variant, ['run', '--run-id', 'specrun']);
  if (hasRefused(scoring, id)) throw new Error(`${id} refused during the journeys: it gets no further request. ${TAKE_OUT}`);
  if (runsOf(scoring, id, variant, 'specrun').length === 0) throw new Error(`${id}: the journeys left no report, see last-run.err`);
  return drafts.filter((draft) => !usable(draft)).map((draft) => `${draft.spec} is ${draft.state}`);
}

/** Everything in the folders of a build but the browser traces, which nobody reads. */
function frozenPart(scoring: Scoring, role: Role): (file: string) => boolean {
  const { folder, repeat } = scoring.builds[role]!;
  const ids = scoring.sites.map((site) => site.id);
  return (file) => {
    const [site, at] = file.split('/');
    return !file.includes('/traces/') && ids.includes(site!) && (at === folder || at === repeat);
  };
}

/**
 * Hashes what the runs and the agents of a build have said. From here on nothing of it changes. The build before was frozen in
 * an earlier scoring: its seal of then (`frozen`) must still hold, and is taken over.
 */
export function freeze(scoring: Scoring, role: Role): number {
  if (scoring.builds[role] === undefined) throw new Error(`this scoring has no build "${role}"`);
  const { runs, frozen } = scoring.builds[role];
  const [wanted, file] = [frozenPart(scoring, role), frozenFile(scoring, role)];
  if (frozen === undefined) return seal(runs, file, wanted).length;
  const broken = brokenSeals(runs, frozen, wanted);
  if (broken.length > 0) throw new Error(`the build ${role} is not as it was frozen: ${broken.slice(0, 5).join(', ')}`);
  copyFileSync(frozen, file, constants.COPYFILE_EXCL);
  return filesUnder(runs).filter(wanted).length;
}
export const isFrozen = (scoring: Scoring, role: Role): boolean => existsSync(frozenFile(scoring, role));
export const brokenFreeze = (scoring: Scoring, role: Role): string[] => brokenSeals(scoring.builds[role]!.runs, frozenFile(scoring, role), frozenPart(scoring, role));

export function refuseThawed(scoring: Scoring): void {
  for (const role of ['before', 'after'] as const) {
    const broken = scoring.builds[role] === undefined ? [] : brokenFreeze(scoring, role);
    if (broken.length > 0) throw new Error(`the reports of the build ${role} are not as they were frozen: ${broken.slice(0, 5).join(', ')}`);
  }
}
