import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, constants, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { folderOf, readJson, runsOf, type Role, type Scoring, type Site, type Variant } from './config.ts';
import { median } from './numbers.ts';
import type { Report } from './report.ts';
import { brokenSeals, filesUnder, seal } from './seal.ts';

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

/** Runs one command of a build in the folder of a site. Its output lies beside it, for the site agent to read. */
export function tool(scoring: Scoring, site: string, variant: Variant, args: readonly string[]): Promise<number> {
  siteOf(scoring, site);
  const role = variant.replace('2', '') as Role;
  const installed = scoring.builds[role]?.tool;
  if (installed === undefined) return Promise.reject(new Error(`scoring.json: builds.${role}.tool is needed to run the build`));
  const cwd = folderOf(scoring, site, variant);
  mkdirSync(cwd, { recursive: true });
  const [out, err] = [openSync(join(cwd, `last-${args[0]}.out`), 'w'), openSync(join(cwd, `last-${args[0]}.err`), 'w')];
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(installed, 'node_modules', 'smokejumper', 'dist', 'cli.js'), '--cwd', cwd, ...args], {
      stdio: ['ignore', out, err],
      env: { ...process.env, SMOKEJUMPER_PLAIN: '1', SMOKEJUMPER_RUN_ID_HOST: '0' },
    });
    for (const file of [out, err]) closeSync(file);
    child.on('error', reject);
    child.on('close', (code) => {
      const at = new Date().toISOString();
      appendFileSync(join(cwd, 'commands.log'), `${site} ${variant} exit=${code} secs=${Math.round((Date.now() - start) / 1000)} at=${at} args=${args.join(' ')}\n`);
      resolve(code ?? 1);
    });
  });
}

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

const REFUSED_LINKS = 3;

/** A page or the start address answered 403 or 429, or three links or more answered 429. */
export function isRefused(errors: string, report: Pick<Report, 'pages' | 'findings'> | undefined): boolean {
  if (/status (403|429)/.test(errors)) return true;
  if (report === undefined) return false;
  const links = new Set(report.findings.map((finding) => finding.message).filter((message) => message.includes('returns 429')));
  return report.pages.some((page) => page.status === 403 || page.status === 429) || links.size >= REFUSED_LINKS;
}

const refusalFile = (scoring: Scoring, site: string): string => join(scoring.folder, 'refused', site);

export interface Crawled {
  site: string;
  refused: boolean;
  crawls: number;
}

/** The crawls of one build on one site: two, or one of an unseen site. A site that refuses gets no further request, in this call or a later one. */
export async function crawlSite(scoring: Scoring, id: string, role: Role, wait: Wait = sleep): Promise<Crawled> {
  const site = siteOf(scoring, id);
  if (existsSync(refusalFile(scoring, id))) throw new Error(`${id} refused before: it gets no further request`);
  const done = (): string[] => runsOf(scoring, id, role, 'full');
  const wanted = isUnseen(scoring) ? 1 : 2;
  if (done().length >= wanted) throw new Error(`${id}: the build ${role} has ${done().length} finished crawl${wanted === 1 ? '' : 's'} already`);
  const folder = folderOf(scoring, id, role);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'smokejumper.config.yaml'), configOf(site, isUnseen(scoring)));
  while (done().length < wanted) {
    const before = done().length;
    if (before === 1) await wait(BETWEEN_CRAWLS_MS);
    await tool(scoring, id, role, ['crawl', site.url, '--run-id', 'full', ...(before === 1 ? ['--lighthouse'] : [])]);
    const errors = readFileSync(join(folder, 'last-crawl.err'), 'utf8');
    const last = done().length > before ? readJson<Report>(join(done().at(-1)!, 'report.json')) : undefined;
    if (isRefused(errors, last)) {
      mkdirSync(dirname(refusalFile(scoring, id)), { recursive: true });
      writeFileSync(refusalFile(scoring, id), `${new Date().toISOString()} ${role}\n`);
      return { site: id, refused: true, crawls: done().length };
    }
    if (last === undefined) throw new Error(`${id}: the crawl left no report: ${errors.trim().split('\n').at(-1) ?? ''}`);
  }
  return { site: id, refused: false, crawls: wanted };
}

const loadsOf = (run: string): number[] => readJson<Report>(join(run, 'report.json')).pages.flatMap((page) => page.metrics?.loadMs || []);

/** The load rule: a crawl counts when its median page load is at most 1.25 times that of both crawls of the build before. */
export function loadRatios(scoring: Scoring, id: string): Array<{ run: string; ratio: number; counts: boolean }> {
  const base = median(runsOf(scoring, id, 'before', 'full').flatMap(loadsOf));
  return runsOf(scoring, id, 'after', 'full').map((run) => {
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
  if (existsSync(to)) throw new Error(`${to} exists`);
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

/** The routes of a site from `scoring.json`, or the first of its crawl in the order of the report. */
function routesFor(scoring: Scoring, id: string, role: Role): string[] {
  const { routes } = siteOf(scoring, id);
  if (routes.length > 0) return routes;
  const { pages } = readJson<Report>(join(lastOf(runsOf(scoring, id, role, 'full'), `crawl of ${id}`), 'report.json'));
  return [...new Set(pages.flatMap((page) => page.route ?? []))].slice(0, FIRST_ROUTES);
}

/** The spec pack of one site, for the same routes with every build, and the copies of a repeat site. */
export async function packSite(scoring: Scoring, id: string, role: Role): Promise<void> {
  const code = await tool(scoring, id, role, ['plan', '--pack', ...routesFor(scoring, id, role), '--run-id', 'specs']);
  if (code !== 0) throw new Error(`${id}: the spec pack ended with ${code}, see last-plan.err`);
  if (scoring.repeats.includes(id)) copyForRepeat(scoring, id, role);
}

function proposalsIn(value: unknown): Array<{ spec: string; digest: string }> {
  if (typeof value !== 'object' || value === null) return [];
  const { digest, specId } = value as { digest?: unknown; specId?: unknown };
  const own = typeof digest === 'string' && typeof specId === 'string' ? [{ spec: specId, digest }] : [];
  return [...own, ...Object.values(value).flatMap(proposalsIn)];
}

/** Accepts the drafts of the site agent as they are written and runs the journeys once. Read the drafts before. */
export async function accept(scoring: Scoring, id: string, variant: Variant): Promise<void> {
  if (runsOf(scoring, id, variant, 'specrun').length > 0) throw new Error(`${id}: the journeys of the build ${variant} have run already`);
  const pack = lastOf(packsOf(scoring, id, variant), `spec pack of ${id}`);
  await tool(scoring, id, variant, ['spec', 'proposals', pack, '--json']);
  const drafts = proposalsIn(readJson(join(folderOf(scoring, id, variant), 'last-spec.out')));
  if (drafts.length === 0) throw new Error(`${id}: the pack holds no draft`);
  for (const { spec, digest } of drafts) {
    const code = await tool(scoring, id, variant, ['spec', 'accept', pack, spec, '--proposal', digest]);
    if (code !== 0) throw new Error(`${id}: the draft ${spec} was not accepted, see last-spec.err`);
  }
  await tool(scoring, id, variant, ['run', '--run-id', 'specrun']);
  if (runsOf(scoring, id, variant, 'specrun').length === 0) throw new Error(`${id}: the journeys left no report, see last-run.err`);
}

const FROZEN = /\/(?:friction\.md|summary\.md|report\.json|[^/]*answer[^/]*\.json)$/;
const frozenFile = (scoring: Scoring, role: Role): string => join(scoring.folder, `frozen-${role}.sha256`);

function frozenPart(scoring: Scoring, role: Role): (file: string) => boolean {
  const { folder, repeat } = scoring.builds[role]!;
  const ids = scoring.sites.map((site) => site.id);
  return (file) => {
    const [site, at] = file.split('/');
    return FROZEN.test(file) && ids.includes(site!) && (at === folder || at === repeat);
  };
}

/** Hashes what the runs and the agents of a build have said. From here on nothing of it changes. */
export const freeze = (scoring: Scoring, role: Role): number => seal(scoring.builds[role]!.runs, frozenFile(scoring, role), frozenPart(scoring, role)).length;
export const brokenFreeze = (scoring: Scoring, role: Role): string[] => brokenSeals(scoring.builds[role]!.runs, frozenFile(scoring, role), frozenPart(scoring, role));
