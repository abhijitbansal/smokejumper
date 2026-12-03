import { statSync } from 'node:fs';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { FRAMEWORKS, type Spec } from '@smokejumper/spec';
import picomatch from 'picomatch';
import { createNextjsAppAdapter, genericAdapter } from './adapters';
import { collectChanges, GitError, runGit, type ChangeSet } from './git';
import { createImportGraph, listProjectFiles } from './graph';
import { createSpecMatcher } from './routes';
import type { ChangedFile, FrameworkAdapter, ImpactResult, ImportGraph } from './types';

/** Changes to these never select a spec. Tested against project-relative paths (repo-relative outside the project). */
export const BUILT_IN_IGNORE: readonly string[] = [
  '**/*.md',
  'docs/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/__tests__/**',
  'test/**',
  'tests/**',
  'e2e/**',
  '.github/**',
  'LICENSE*',
  '.gitignore',
  '.vscode/**',
  '.smokejumper/runs/**',
];

/**
 * Changes to these run every spec. So does any .css/.scss/.sass/.less file that is not a CSS
 * module (`*.module.*`), and whatever the adapter classifies as root-layout or global.
 */
export const BUILT_IN_GLOBAL: readonly string[] = [
  'package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'tailwind.config.*',
  'postcss.config.*',
  'next.config.*',
  'middleware.*',
  'src/middleware.*',
  'instrumentation.*',
  '.env*',
  'tsconfig*.json',
  'smokejumper.config.*',
];

export interface ComputeImpactOptions {
  /** The app's root (where its config lives); may be a subdirectory of the git repository. */
  projectRoot: string;
  base: string;
  /** Default HEAD. */
  head?: string;
  /** Include staged, unstaged and untracked files. Default: true when head is HEAD, false for any other ref. */
  workingTree?: boolean;
  specs: Spec[];
  framework: string;
  /** Project-relative. */
  specsDir: string;
  /** Project-relative. */
  cacheDir: string;
  /** Added to BUILT_IN_IGNORE. */
  ignore?: string[];
  /** Added to BUILT_IN_GLOBAL. */
  global?: string[];
}

type Escalation = ImpactResult['escalations'][number];

interface FileResult {
  ignored?: true;
  select: string[];
  newRoutes: string[];
  escalation?: Escalation;
  warning?: string;
}

const STYLESHEET = /\.(?:css|scss|sass|less)$/i;

function isGlobalStylesheet(rel: string): boolean {
  return STYLESHEET.test(rel) && !posix.basename(rel).includes('.module.');
}

/**
 * Returns the first glob that matches a path, or null. Parentheses and brackets also match
 * literally, so route groups and dynamic segments can be written as they are on disk
 * (`app/(shop)/api/**`), where picomatch alone would read `(shop)` as a group.
 */
function globMatcher(globs: readonly string[]): (path: string) => string | null {
  const tests = globs.map((glob) => {
    const plain = picomatch(glob, { dot: true });
    const escaped = glob.replace(/[()[\]]/g, '\\$&');
    const literal = escaped === glob ? null : picomatch(escaped, { dot: true });
    return { glob, test: (path: string) => plain(path) || (literal !== null && literal(path)) };
  });
  return (path) => tests.find((t) => t.test(path))?.glob ?? null;
}

function isDirectory(path: string): boolean {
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

function adapterFor(framework: string, projectRoot: string): { adapter: FrameworkAdapter; warnings: string[] } {
  if (!(FRAMEWORKS as readonly string[]).includes(framework)) {
    throw new Error(`unknown framework "${framework}"; accepted: ${FRAMEWORKS.join(', ')}`);
  }
  if (framework === 'nextjs-app') {
    const appDir = ['app', 'src/app'].find((dir) => isDirectory(join(projectRoot, dir)));
    return { adapter: createNextjsAppAdapter(appDir), warnings: [] };
  }
  if (framework === 'generic') return { adapter: genericAdapter, warnings: [] };
  return { adapter: genericAdapter, warnings: [`framework "${framework}" has no dedicated adapter in v0.1; using generic`] };
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/**
 * Maps the diff between `base` and `head` (plus the working tree, by default) to the specs it
 * affects. Escalates to every spec when unsure: a global file, a file that reaches no route, a
 * deleted file whose path maps to no route, or a git failure. Throws only on an unknown framework.
 */
export async function computeImpact(opts: ComputeImpactOptions): Promise<ImpactResult> {
  const projectRoot = resolve(opts.projectRoot);
  const { adapter, warnings } = adapterFor(opts.framework, projectRoot);
  const allIds = sorted(opts.specs.map((s) => s.id));

  let prefix: string;
  let changes: ChangeSet;
  try {
    const [toplevel = '', gitPrefix = ''] = (await runGit(projectRoot, ['rev-parse', '--show-toplevel', '--show-prefix'])).split('\n');
    prefix = gitPrefix;
    // workingTree defaults inside collectChanges: on for HEAD, off for any other head.
    changes = await collectChanges(toplevel, opts.base, {
      head: opts.head ?? 'HEAD',
      ...(opts.workingTree === undefined ? {} : { workingTree: opts.workingTree }),
    });
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    return {
      affected: allIds,
      reason: Object.fromEntries(allIds.map((id) => [id, []])),
      escalated: true,
      escalations: [{ file: '', rule: 'git-error', detail: error.message }],
      changedFiles: [],
      ignoredFiles: [],
      newRoutes: [],
      warnings,
    };
  }

  const isInside = (gitPath: string) => gitPath.startsWith(prefix);
  // Project-relative; files outside the project root become ../ paths.
  const shown = (gitPath: string) =>
    isInside(gitPath) ? gitPath.slice(prefix.length) : posix.relative(prefix.replace(/\/$/, ''), gitPath);

  const specsDir = projectDir(opts.specsDir, projectRoot);
  const cacheDir = projectDir(opts.cacheDir, projectRoot);
  const ignoredBy = globMatcher([...BUILT_IN_IGNORE, ...(opts.ignore ?? [])]);
  const globalBy = globMatcher([...BUILT_IN_GLOBAL, ...(opts.global ?? [])]);
  const specIds = new Set(allIds);
  const sources = opts.specs
    .filter((s) => s.frontmatter.sources.length > 0)
    .map((s) => ({ id: s.id, match: globMatcher(s.frontmatter.sources) }));
  const mapsRoutes = adapter !== genericAdapter;
  const statusOf = new Map(changes.files.map((f) => [f.path, f.status]));

  // Built on first use: most diffs never need the file list or the import graph.
  let projectFiles: string[] | undefined;
  let graph: ImportGraph | undefined;
  let pages: Array<{ rel: string; route: string }> | undefined;
  let specsFor: ((route: string) => string[]) | undefined;
  const files = () => (projectFiles ??= listProjectFiles(projectRoot));
  const importGraph = () => (graph ??= createImportGraph(projectRoot, files()));
  const pageList = () =>
    (pages ??= files().flatMap((rel) => {
      const route = adapter.routeOfPage(rel);
      return route === null ? [] : [{ rel, route }];
    }));
  const pagesUnder = (dir: string) => pageList().filter((p) => p.rel.startsWith(`${dir}/`));
  const specsForRoute = (route: string): string[] => {
    if (specsFor === undefined) {
      // Pages deleted in this diff still serve the specs written for them.
      const deleted = changes.files.flatMap((f) => (f.status === 'D' && isInside(f.path) ? [adapter.routeOfPage(shown(f.path))] : []));
      const routes = [...pageList().map((p) => p.route), ...deleted.filter((r): r is string => r !== null)];
      specsFor = createSpecMatcher(opts.specs, sorted(routes));
    }
    return specsFor(route);
  };

  const ignored = (): FileResult => ({ ignored: true, select: [], newRoutes: [] });
  const escalate = (file: string, rule: Escalation['rule'], detail: string, warning?: string): FileResult => ({
    select: [],
    newRoutes: [],
    escalation: { file, rule, detail },
    ...(warning === undefined ? {} : { warning }),
  });
  const unmapped = (rel: string, detail: string) => escalate(rel, 'unmapped', detail, `unmapped change: ${rel} (${detail}); running all specs`);

  function globalReason(rel: string): string | null {
    const glob = globalBy(rel);
    if (glob !== null) return `matches the global pattern "${glob}"`;
    if (isGlobalStylesheet(rel)) return 'global stylesheet (not a CSS module)';
    const kind = adapter.classify(rel)?.kind;
    if (kind === 'root-layout') return 'root-level app file that wraps every route';
    if (kind === 'global') return 'runs on every request';
    return null;
  }

  /** Walks importers upward from a changed file and collects what the adapter classifies. */
  function walkUp(rel: string) {
    const g = importGraph();
    const routes = new Set<string>();
    const pageRoutes = new Set<string>();
    const others: string[] = [];
    const start = join(projectRoot, rel);
    const queue = [start];
    const seen = new Set(queue);
    for (let i = 0; i < queue.length; i++) {
      const abs = queue[i] as string;
      const r = relative(projectRoot, abs).split(sep).join('/');
      const entry = r.startsWith('../') ? null : adapter.classify(r);
      if (entry?.kind === 'page' && entry.route !== undefined) {
        routes.add(entry.route);
        pageRoutes.add(entry.route);
      } else if (entry?.kind === 'layout' && entry.coversDir !== undefined) {
        for (const page of pagesUnder(entry.coversDir)) routes.add(page.route);
      } else if (entry?.kind === 'root-layout' || entry?.kind === 'global') {
        return { routes, pageRoutes, others, global: `reaches ${r} (${entry.kind}), which applies to every route` };
      } else if (entry !== null) {
        others.push(r);
      }
      for (const importer of g.importersOf(abs)) {
        if (!seen.has(importer)) {
          seen.add(importer);
          queue.push(importer);
        }
      }
    }
    return { routes, pageRoutes, others, global: null };
  }

  function unmappedDetail(rel: string, others: readonly string[]): string {
    const kind = adapter.classify(rel)?.kind;
    if (kind === 'api') return "API route handler that no spec's sources glob matches";
    if (kind === 'metadata') return "metadata file that no spec's sources glob matches";
    if (others.length > 0) return `reaches only API routes or metadata files (${others.join(', ')}), no page, and no spec's sources glob matches it`;
    return mapsRoutes ? "reaches no route and no spec's sources glob matches it" : "no spec's sources glob matches it";
  }

  /** The surviving target of a rename (following chains of renames), or null. */
  function renameTarget(gitPath: string): string | null {
    const seen = new Set([gitPath]);
    let next = changes.renames.get(gitPath);
    while (next !== undefined && !seen.has(next)) {
      if (statusOf.get(next) !== 'D') return next;
      seen.add(next);
      next = changes.renames.get(next);
    }
    return null;
  }

  const results = new Map<string, FileResult>();

  function evaluate(change: ChangedFile): FileResult {
    const gitPath = change.path;
    if (!isInside(gitPath)) {
      const file = shown(gitPath);
      if (ignoredBy(gitPath) !== null) return ignored();
      return escalate(file, 'unmapped', 'outside the project root', `unmapped change: ${file} is outside the project root; running all specs`);
    }
    const rel = gitPath.slice(prefix.length);

    // 1. smokejumper's own files: a spec file selects its spec, a cache file its spec; nothing else here is app code.
    if (specsDir !== '' && rel.startsWith(`${specsDir}/`)) {
      const name = rel.slice(specsDir.length + 1);
      if (name.includes('/') || !name.endsWith('.md') || change.status === 'D') return ignored();
      const id = name.slice(0, -'.md'.length);
      if (specIds.has(id)) return { select: [id], newRoutes: [] };
      return { ...ignored(), warning: `${rel}: changed spec file is not among the loaded specs (it may not parse), so it selects nothing` };
    }
    if (cacheDir !== '' && rel.startsWith(`${cacheDir}/`)) {
      const name = rel.slice(cacheDir.length + 1);
      const id = !name.includes('/') && name.endsWith('.json') ? name.slice(0, -'.json'.length) : null;
      return id !== null && specIds.has(id) ? { select: [id], newRoutes: [] } : ignored();
    }

    // 2. ignore globs; 3. global files.
    if (ignoredBy(rel) !== null) return ignored();
    const global = globalReason(rel);
    if (global !== null) return escalate(rel, 'global', global);

    // 4. sources globs.
    const select = new Set(sources.filter((s) => s.match(rel) !== null).map((s) => s.id));
    let mapped = select.size > 0;

    if (change.status !== 'D') {
      // 5. walk the import graph up to routes.
      const newRoutes: string[] = [];
      let others: string[] = [];
      if (mapsRoutes) {
        const walk = walkUp(rel);
        if (walk.global !== null) return escalate(rel, 'global', walk.global);
        others = walk.others;
        for (const route of walk.routes) {
          mapped = true;
          const ids = specsForRoute(route);
          for (const id of ids) select.add(id);
          if (ids.length === 0 && walk.pageRoutes.has(route)) newRoutes.push(route);
        }
      }
      // 7. nothing selected it and it reached no route.
      if (!mapped) return unmapped(rel, unmappedDetail(rel, others));
      return { select: [...select], newRoutes };
    }

    // 6. a deleted file is classified by its path alone.
    const entry = adapter.classify(rel);
    const routes =
      entry?.kind === 'page' && entry.route !== undefined
        ? [entry.route]
        : entry?.kind === 'layout' && entry.coversDir !== undefined
          ? pagesUnder(entry.coversDir).map((p) => p.route)
          : [];
    for (const route of routes) for (const id of specsForRoute(route)) select.add(id);
    if (routes.length > 0) mapped = true;
    if (!mapped) {
      // A renamed file is judged by its new name, which was evaluated in the first pass.
      const target = renameTarget(gitPath);
      const moved = target === null ? undefined : results.get(target);
      if (moved !== undefined && moved.ignored !== true) return { select: moved.select, newRoutes: [] };
      return escalate(rel, 'deleted', 'deleted, and its path maps to no route');
    }
    return { select: [...select], newRoutes: [] };
  }

  // Rename sources go second so they can lean on their target's result.
  const renameSources = new Set(changes.files.filter((f) => f.status === 'D' && changes.renames.has(f.path)));
  for (const change of changes.files) if (!renameSources.has(change)) results.set(change.path, evaluate(change));
  for (const change of renameSources) results.set(change.path, evaluate(change));

  const selected = new Map<string, Set<string>>();
  const escalations: Escalation[] = [];
  const ignoredFiles: string[] = [];
  const newRoutes = new Set<string>();
  for (const change of changes.files) {
    const result = results.get(change.path) as FileResult;
    const file = shown(change.path);
    if (result.ignored) ignoredFiles.push(file);
    for (const id of result.select) {
      let reasons = selected.get(id);
      if (reasons === undefined) selected.set(id, (reasons = new Set()));
      reasons.add(file);
    }
    for (const route of result.newRoutes) newRoutes.add(route);
    if (result.escalation) escalations.push(result.escalation);
    if (result.warning) warnings.push(result.warning);
  }

  const escalated = escalations.length > 0;
  const affected = escalated ? allIds : sorted(selected.keys());
  const escalatingFiles = escalations.map((e) => e.file).filter((f) => f !== '');
  const reason: Record<string, string[]> = {};
  for (const id of affected) reason[id] = sorted([...(selected.get(id) ?? []), ...escalatingFiles]);

  return {
    affected,
    reason,
    escalated,
    escalations,
    changedFiles: changes.files,
    ignoredFiles,
    newRoutes: sorted(newRoutes),
    warnings,
  };
}
