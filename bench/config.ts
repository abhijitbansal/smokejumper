import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** The rubric these scripts compute (`RUBRIC.md`). Another rubric is another version of the scripts, never a change of this one. */
export const RUBRIC = 1;

export interface Site {
  id: string;
  /** where the crawl starts */
  url: string;
  /** the `baseURL` of the config; default: the origin of `url` */
  baseURL?: string;
  /** the pages of the spec pack: the same for every build */
  routes: string[];
  exclude?: string[];
  /** an unseen site that answered 429 on a link: it gets no further request, and its crawl is judged without journeys */
  crawlOnly?: boolean;
}

export interface Build {
  /** the folder of the build beside the other builds of a site */
  folder: string;
  /** the folder of its second run on a repeat site; default: the folder with `-repeat` behind it */
  repeat: string;
  /** the folder that holds `<site>/<folder>/.smokejumper/runs` */
  runs: string;
  /** the folder the build is installed in (`node_modules/smokejumper`); only the crawls need it */
  tool?: string;
  /** the seal `frozen-after.sha256` of the scoring in which this build was the new one */
  frozen?: string;
}

export type Role = 'before' | 'after';
/** A build, or its second run on a repeat site. */
export type Variant = Role | 'before2' | 'after2';
export type RunKind = 'full' | 'specrun' | 'specs';

/** `scoring.json` of a private folder. Every name of a site or a build lives there and none in this repository. */
export interface Scoring {
  folder: string;
  rubric: number;
  sites: Site[];
  /** the sites that are done twice with each build, to measure chance */
  repeats: string[];
  /** no `before`: the unseen sites */
  builds: { before?: Build; after: Build };
  /** words that would tell a reviewer which build it is, such as both version numbers */
  hide: string[];
  /** the folder with the frozen blind lists, `<site>-A.md` and `<site>-B.md`; only the lay-out needs it */
  lists?: string;
  /** the labels of earlier sittings, as `ledger` writes them; only the lay-out needs it */
  ledger?: string;
  /** three sites before the full scoring (D554): it proves no gain, and its labels never enter the ledger */
  smallCheck?: boolean;
  /** a loop folder (D639): the sealed scoring whose labels it looks up. Its new build is the build before of the loop */
  judged?: string;
}

/** `scoring.json` as it is written: paths from its folder, and the repeat folders optional. */
type Written = Omit<Scoring, 'folder' | 'builds'> & { builds?: Partial<Record<Role, Omit<Build, 'repeat'> & { repeat?: string }>> };

export const REVIEWERS = ['A', 'B'] as const;
export type Reviewer = (typeof REVIEWERS)[number];

export function readJson<T>(file: string): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch (e) {
    throw new Error(`cannot read ${file}: ${(e as Error).message}`);
  }
}

export function known(value: object, accepted: readonly string[], where: string): void {
  for (const key of Object.keys(value)) if (!accepted.includes(key)) throw new Error(`${where}: unknown key ${JSON.stringify(key)}; accepted: ${accepted.join(', ')}`);
}

const twice = (values: readonly string[]): string | undefined => values.find((value, i) => values.indexOf(value) !== i);

function siteOf(site: Site, where: string): Site {
  known(site, ['id', 'url', 'baseURL', 'routes', 'exclude', 'crawlOnly'], where);
  if (typeof site.id !== 'string' || !/^[a-z0-9-]+$/.test(site.id)) throw new Error(`${where}.id: ${JSON.stringify(site.id)} is not made of a-z, 0-9 and -`);
  for (const key of ['url', 'baseURL'] as const) {
    const address = site[key];
    if (key === 'baseURL' && address === undefined) continue;
    if (address === undefined || !URL.canParse(address) || !/^https?:$/.test(new URL(address).protocol)) throw new Error(`${where}.${key}: ${JSON.stringify(address)} is not an http address`);
  }
  if (!Array.isArray(site.routes) || site.routes.some((route) => typeof route !== 'string' || !route.startsWith('/'))) throw new Error(`${where}.routes: a list of paths that start with / is needed`);
  if (site.crawlOnly !== undefined && typeof site.crawlOnly !== 'boolean') throw new Error(`${where}.crawlOnly: true or false is needed`);
  return site;
}

const isPlainName = (name: unknown): boolean => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);

function buildOf(build: NonNullable<NonNullable<Written['builds']>[Role]>, folder: string, where: string): Build {
  known(build, ['folder', 'repeat', 'runs', 'tool', 'frozen'], where);
  const repeat = build.repeat ?? `${build.folder}-repeat`;
  for (const name of [build.folder, repeat]) if (!isPlainName(name)) throw new Error(`${where}: ${JSON.stringify(name)} is no plain folder name`);
  if (repeat === build.folder) throw new Error(`${where}: the repeat needs a folder of its own`);
  if (typeof build.runs !== 'string') throw new Error(`${where}.runs is needed`);
  return { folder: build.folder, repeat, runs: refuseGit(resolve(folder, build.runs)), ...(build.tool === undefined ? {} : { tool: resolve(folder, build.tool) }), ...(build.frozen === undefined ? {} : { frozen: resolve(folder, build.frozen) }) };
}

/** The private half is in no git repository: not in this one, which is public, nor in another checkout of it. */
export function refuseGit(path: string): string {
  let at = path;
  while (!existsSync(at)) at = dirname(at);
  for (at = realpathSync.native(at); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) throw new Error(`${path} is inside a git repository: the private half stays outside`);
    if (at === dirname(at)) return path;
  }
}

/** Reads and checks `scoring.json`. */
export function readScoring(folderArgument: string): Scoring {
  const folder = refuseGit(existsSync(folderArgument) ? realpathSync.native(folderArgument) : resolve(folderArgument));
  const raw = readJson<Written>(join(folder, 'scoring.json'));
  known(raw, ['rubric', 'sites', 'repeats', 'builds', 'hide', 'lists', 'ledger', 'smallCheck', 'judged'], 'scoring.json');
  if (raw.rubric !== RUBRIC) throw new Error(`rubric ${raw.rubric} is not the rubric of these scripts (${RUBRIC})`);
  if (!Array.isArray(raw.sites) || raw.sites.length === 0) throw new Error('sites: at least one is needed');
  const sites = raw.sites.map((site, i) => siteOf(site, `sites[${i}]`));
  const ids = sites.map((site) => site.id);
  if (twice(ids) !== undefined) throw new Error(`sites: ${JSON.stringify(twice(ids))} stands twice`);
  const repeats = raw.repeats ?? [];
  for (const id of repeats) if (!ids.includes(id)) throw new Error(`repeats: ${JSON.stringify(id)} is no site of this scoring`);
  if (twice(repeats) !== undefined) throw new Error(`repeats: ${JSON.stringify(twice(repeats))} stands twice`);
  if (raw.hide !== undefined && !(Array.isArray(raw.hide) && raw.hide.every((word) => typeof word === 'string'))) throw new Error('hide: a list of words is needed');
  if (raw.smallCheck !== undefined && typeof raw.smallCheck !== 'boolean') throw new Error('smallCheck: true or false is needed');
  known(raw.builds ?? {}, ['before', 'after'], 'builds');
  if (raw.builds?.after === undefined) throw new Error('builds.after is needed');
  const after = buildOf(raw.builds.after, folder, 'builds.after');
  const before = raw.builds.before === undefined ? undefined : buildOf(raw.builds.before, folder, 'builds.before');
  if (before !== undefined && join(before.runs, before.folder) === join(after.runs, after.folder)) throw new Error('builds: before and after are the same folder');
  const alone = before === undefined ? -1 : sites.findIndex((site) => site.crawlOnly);
  if (alone >= 0) throw new Error(`sites[${alone}].crawlOnly: only an unseen site can be judged by its crawl alone`);
  const paths = Object.fromEntries((['lists', 'ledger', 'judged'] as const).flatMap((key) => (raw[key] === undefined ? [] : [[key, refuseGit(resolve(folder, raw[key]))]])));
  return { folder, rubric: raw.rubric, sites, repeats, builds: { ...(before === undefined ? {} : { before }), after }, hide: raw.hide ?? [], ...paths, ...(raw.smallCheck === undefined ? {} : { smallCheck: raw.smallCheck }) };
}

/** The site agents of a site: one a build, and one more a build on a repeat site. */
export const variantsOf = (scoring: Scoring, site: string): Variant[] => {
  const roles = (['before', 'after'] as const).filter((role) => scoring.builds[role] !== undefined);
  return roles.flatMap((role): Variant[] => (scoring.repeats.includes(site) ? [role, `${role}2`] : [role]));
};

/** The folder of one build on one site, or of its repeat. */
export function folderOf(scoring: Scoring, site: string, variant: Variant): string {
  const role = variant.replace('2', '') as Role;
  const build = scoring.builds[role];
  if (build === undefined) throw new Error(`this scoring has no build "${role}"`);
  return join(build.runs, site, variant.endsWith('2') ? build.repeat : build.folder);
}

/** The seal over the runs of a build. */
export const frozenFile = (scoring: Scoring, role: Role): string => join(scoring.folder, `frozen-${role}.sha256`);

/** The runs of one kind that have a report, oldest first (a run id starts with its time). */
export function runsOf(scoring: Scoring, site: string, variant: Variant, kind: RunKind): string[] {
  const base = join(folderOf(scoring, site, variant), '.smokejumper', 'runs', kind);
  if (!existsSync(base)) return [];
  return readdirSync(base).sort().map((name) => join(base, name)).filter((run) => existsSync(join(run, 'report.json')));
}
