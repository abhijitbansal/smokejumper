import { statSync } from 'node:fs';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { runGit, type ChangeSet } from './git';
import { createImportGraph, listProjectFiles } from './graph';
import { BUILT_IN_GLOBAL, BUILT_IN_IGNORE, CONTENT_PAGE_GLOBS, globMatcher, MARKDOWN_IGNORE } from './impact-globs';
import type { ComputeImpactOptions } from './impact';
import { type BasePath, readAstroBase, readNextBasePath } from './next-config';
import { createSpecMatcher, prefixBasePath } from './routes';
import type { FrameworkAdapter, ImpactResult, ImportGraph } from './types';

export type Escalation = ImpactResult['escalations'][number];

export interface FileResult {
  ignored?: true;
  select: string[];
  newRoutes: string[];
  escalation?: Escalation;
  warning?: string;
  /** The change reached a page route (as a page, or through a layout it covers), so route-based selection applied. */
  reachedRoute?: true;
}

export const ignored = (): FileResult => ({ ignored: true, select: [], newRoutes: [] });
export const escalate = (file: string, rule: Escalation['rule'], detail: string, warning?: string): FileResult => ({
  select: [],
  newRoutes: [],
  escalation: { file, rule, detail },
  ...(warning === undefined ? {} : { warning }),
});
export const unmapped = (rel: string, detail: string) => escalate(rel, 'unmapped', detail, `unmapped change: ${rel} (${detail}); running all specs`);

export function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A project-relative posix directory without a trailing slash ('' for the project root). */
function projectDir(dir: string, root: string): string {
  const rel = isAbsolute(dir) ? relative(root, dir) : dir;
  const norm = posix.normalize(rel.split(sep).join('/')).replace(/\/+$/, '');
  return norm === '.' ? '' : norm;
}

/** True when `inner` is `outer` or a path below it (both absolute). */
function isWithin(outer: string, inner: string): boolean {
  const rel = relative(outer, inner);
  return rel === '' || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/** Refs go through rev-parse so git never reads one as an option. */
export async function commitOf(cwd: string, ref: string): Promise<string> {
  return (await runGit(cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim();
}

/** Where git says the project is, and what changed. */
export interface GitInfo {
  prefix: string;
  gitRoot: string;
  changes: ChangeSet;
}

/** Everything the rules of `computeImpact` read: the options, the matchers, the changes, and what is built on first use. */
export interface ImpactCtx extends GitInfo {
  opts: ComputeImpactOptions;
  projectRoot: string;
  adapter: FrameworkAdapter;
  warnings: string[];
  specsDir: string;
  cacheDir: string;
  runsDir: string;
  ignoredBy: (path: string) => string | null;
  /** The ignore globs without the blanket Markdown one: a Markdown file under src/ is kept unless a test, docs or config glob also names it. */
  ignoredByOtherThanMarkdown: (path: string) => string | null;
  globalBy: (path: string) => string | null;
  contentPageBy: (path: string) => string | null;
  specIds: Set<string>;
  sources: Array<{ id: string; match: (path: string) => string | null }>;
  mapsRoutes: boolean;
  statusOf: Map<string, string>;
  // Built on first use: most diffs never need the file list or the import graph.
  projectFiles: string[] | undefined;
  graph: ImportGraph | undefined;
  pages: Array<{ rel: string; route: string }> | undefined;
  specsFor: ((route: string) => string[]) | undefined;
  configuredBase: BasePath | undefined;
  routeList: string[] | undefined;
  /** Merge base of `base` and `head`, resolved once. */
  mergeBase: Promise<string> | undefined;
}

/** The ignore directory of the runs: none when it would hold the project root, the specs folder or the cache folder. */
function runsDirOf(opts: ComputeImpactOptions, projectRoot: string, warnings: string[]): string {
  if (opts.runsDir === undefined) return '';
  const runsAbs = resolve(projectRoot, opts.runsDir);
  // A runsDir that holds the project root, the specs folder or the cache folder would ignore app and spec changes.
  const holdsMore = [projectRoot, resolve(projectRoot, opts.specsDir), resolve(projectRoot, opts.cacheDir)].some((dir) => isWithin(runsAbs, dir));
  if (holdsMore) {
    warnings.push(`runsDir "${opts.runsDir}" contains the project root, the specs folder or the cache folder, so it is not used to ignore runs`);
    return '';
  }
  return projectDir(opts.runsDir, projectRoot);
}

export function createImpactCtx(opts: ComputeImpactOptions, projectRoot: string, adapter: FrameworkAdapter, warnings: string[], git: GitInfo): ImpactCtx {
  const specsDir = projectDir(opts.specsDir, projectRoot);
  const cacheDir = projectDir(opts.cacheDir, projectRoot);
  const runsDir = runsDirOf(opts, projectRoot, warnings);
  // "!(a)/**" reads as an exception and is the opposite: every path that does not start with a
  for (const entry of (opts.ignore ?? []).filter((e) => e.startsWith('!('))) {
    // as YAML takes it: in double quotes a backslash is written twice
    const escaped = JSON.stringify(`!\\${entry.slice(1)}`);
    warnings.push(`impact.ignore: "${entry}" is a pattern for everything but what stands in the brackets, so it ignores nearly every file; to take back a folder named in brackets, write ${escaped}`);
  }
  return {
    ...git,
    opts,
    projectRoot,
    adapter,
    warnings,
    specsDir,
    cacheDir,
    runsDir,
    ignoredBy: globMatcher([...BUILT_IN_IGNORE, ...(opts.ignore ?? [])]),
    ignoredByOtherThanMarkdown: globMatcher([...BUILT_IN_IGNORE.filter((g) => g !== MARKDOWN_IGNORE), ...(opts.ignore ?? [])]),
    globalBy: globMatcher([...BUILT_IN_GLOBAL, ...(opts.global ?? [])]),
    contentPageBy: globMatcher([...CONTENT_PAGE_GLOBS, ...(adapter.contentGlobs ?? [])]),
    specIds: new Set(opts.specs.map((s) => s.id)),
    sources: opts.specs.filter((s) => s.frontmatter.sources.length > 0).map((s) => ({ id: s.id, match: globMatcher(s.frontmatter.sources) })),
    mapsRoutes: adapter.mapsRoutes ?? true,
    statusOf: new Map(git.changes.files.map((f) => [f.path, f.status])),
    projectFiles: undefined,
    graph: undefined,
    pages: undefined,
    specsFor: undefined,
    configuredBase: undefined,
    routeList: undefined,
    mergeBase: undefined,
  };
}

export const isInside = (ctx: ImpactCtx, gitPath: string): boolean => gitPath.startsWith(ctx.prefix);
/** Project-relative; files outside the project root become ../ paths. */
export const shown = (ctx: ImpactCtx, gitPath: string): string =>
  isInside(ctx, gitPath) ? gitPath.slice(ctx.prefix.length) : posix.relative(ctx.prefix.replace(/\/$/, ''), gitPath);

const files = (ctx: ImpactCtx): string[] => (ctx.projectFiles ??= listProjectFiles(ctx.projectRoot));
export const importGraph = (ctx: ImpactCtx): ImportGraph => (ctx.graph ??= createImportGraph(ctx.projectRoot, files(ctx)));
const pageList = (ctx: ImpactCtx): Array<{ rel: string; route: string }> =>
  (ctx.pages ??= files(ctx).flatMap((rel) => {
    const route = ctx.adapter.routeOfPage(rel);
    return route === null ? [] : [{ rel, route }];
  }));
export const pagesUnder = (ctx: ImpactCtx, dir: string): Array<{ rel: string; route: string }> => pageList(ctx).filter((p) => p.rel.startsWith(`${dir}/`));

// Spec routes are what the browser sees; with a Next.js basePath or an Astro base the page routes lack that prefix.
export const basePathOf = (ctx: ImpactCtx): BasePath =>
  (ctx.configuredBase ??=
    ctx.opts.framework === 'nextjs-app' ? readNextBasePath(ctx.projectRoot) : ctx.opts.framework === 'astro' ? readAstroBase(ctx.projectRoot) : { basePath: '' });

/** A page route as the browser sees it. The basePath is known whenever a route is reported (an unknown one escalated first). */
export function browserRoute(ctx: ImpactCtx, route: string): string {
  const base = basePathOf(ctx);
  return prefixBasePath(route, 'basePath' in base ? base.basePath : '');
}

/** Every page route, the pages deleted in this diff included: they still serve the specs written for them. */
export function allRoutes(ctx: ImpactCtx): string[] {
  if (ctx.routeList === undefined) {
    const deleted = ctx.changes.files.flatMap((f) => (f.status === 'D' && isInside(ctx, f.path) ? [ctx.adapter.routeOfPage(shown(ctx, f.path))] : []));
    ctx.routeList = sorted([...pageList(ctx).map((p) => p.route), ...deleted.filter((r): r is string => r !== null)]);
  }
  return ctx.routeList;
}

export function specsForRoute(ctx: ImpactCtx, route: string): string[] {
  if (ctx.specsFor === undefined) {
    const base = basePathOf(ctx);
    ctx.specsFor = createSpecMatcher(ctx.opts.specs, allRoutes(ctx), 'basePath' in base ? base.basePath : '');
  }
  return ctx.specsFor(route);
}

export const sourcesFor = (ctx: ImpactCtx, rel: string): string[] => ctx.sources.filter((s) => s.match(rel) !== null).map((s) => s.id);

export const headSha = (ctx: ImpactCtx): Promise<string> => commitOf(ctx.gitRoot, ctx.opts.head ?? 'HEAD');
export const mergeBaseSha = (ctx: ImpactCtx): Promise<string> =>
  (ctx.mergeBase ??= (async () => (await runGit(ctx.gitRoot, ['merge-base', await commitOf(ctx.gitRoot, ctx.opts.base), await headSha(ctx)])).trim())());
