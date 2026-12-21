import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { changedYamlSpecIds, FRAMEWORKS, type Spec } from '@smokejumper/spec';
import picomatch from 'picomatch';
import { astroAdapter, createNextjsAppAdapter, genericAdapter, viteAdapter } from './adapters';
import { collectChanges, GitError, runGit, type ChangeSet } from './git';
import { createImportGraph, isCodeFile, listProjectFiles } from './graph';
import { type BasePath, readAstroBase, readNextBasePath } from './next-config';
import { createSpecMatcher, prefixBasePath } from './routes';
import type { ChangedFile, FrameworkAdapter, ImpactResult, ImportGraph } from './types';

/**
 * Content pages: Markdown and Astro files that are pages by where they live. They are never
 * ignored as docs, whatever the framework (an adapter that cannot map one escalates it).
 */
const CONTENT_PAGE_GLOBS: readonly string[] = ['app/**/page.{md,mdx}', 'src/app/**/page.{md,mdx}', 'src/pages/**/*.{md,mdx,astro}'];

/**
 * Changes to these never select a spec, unless the file is something a spec `sources` glob names,
 * a file a page imports (reached by the import graph) or a content page. Tested against
 * project-relative paths (repo-relative outside the project).
 */
const MARKDOWN_IGNORE = '**/*.md';

export const BUILT_IN_IGNORE: readonly string[] = [
  MARKDOWN_IGNORE,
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
  '.claude/**',
  '.cursor/**',
  '.agents/**',
  '.smokejumper/runs/**',
  // the route list the bootstrap skill writes for `plan --pack --routes-file`; it holds no code
  '.smokejumper/routes.txt',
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
  'astro.config.*',
  'vite.config.*',
  'svelte.config.*',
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
  /**
   * Where runs are written (the config's `runsDir`): project-relative, or absolute, or outside the
   * project as a `../` path. Everything under it is ignored, whatever the ignore globs say.
   */
  runsDir?: string;
  /** Added to BUILT_IN_IGNORE. */
  ignore?: string[];
  /** Added to BUILT_IN_GLOBAL. */
  global?: string[];
  /**
   * What the caller's command adds to the warning about git-lfs files that were not compared (`run --changed`: how to test
   * every spec); the warning names no flag of its own, because each command has other flags (D346 (11), round 5).
   */
  notComparedHint?: string;
}

type Escalation = ImpactResult['escalations'][number];

interface FileResult {
  ignored?: true;
  select: string[];
  newRoutes: string[];
  escalation?: Escalation;
  warning?: string;
  /** The change reached a page route (as a page, or through a layout it covers), so route-based selection applied. */
  reachedRoute?: true;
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

/** True when `inner` is `outer` or a path below it (both absolute). */
function isWithin(outer: string, inner: string): boolean {
  const rel = relative(outer, inner);
  return rel === '' || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/** True when the project's package.json lists `name` in dependencies or devDependencies. Unreadable or invalid: false. */
function listsDependency(projectRoot: string, name: string): boolean {
  try {
    const pkg: unknown = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8').replace(/^﻿/, ''));
    return ['dependencies', 'devDependencies'].some((field) => {
      const deps = (pkg as Record<string, unknown> | null)?.[field];
      return typeof deps === 'object' && deps !== null && Object.hasOwn(deps, name);
    });
  } catch {
    return false;
  }
}

export function adapterFor(framework: string, projectRoot: string): { adapter: FrameworkAdapter; warnings: string[] } {
  if (!(FRAMEWORKS as readonly string[]).includes(framework)) {
    throw new Error(`unknown framework "${framework}"; accepted: ${FRAMEWORKS.join(', ')}`);
  }
  if (framework === 'nextjs-app') {
    const appDir = ['app', 'src/app'].find((dir) => isDirectory(join(projectRoot, dir)));
    return { adapter: createNextjsAppAdapter(appDir), warnings: [] };
  }
  if (framework === 'astro') return { adapter: astroAdapter, warnings: [] };
  // An Astro site run as generic or vite ignores src/content Markdown and maps no page (init wrote generic for it before D191).
  const astroWarning = listsDependency(projectRoot, 'astro')
    ? [`package.json lists astro but the framework is "${framework}": src/content Markdown and Astro pages are not mapped; set framework: 'astro' in the smokejumper config`]
    : [];
  if (framework === 'generic') return { adapter: genericAdapter, warnings: astroWarning };
  if (framework === 'vite') return { adapter: viteAdapter, warnings: astroWarning };
  return {
    adapter: genericAdapter,
    warnings: [`framework "${framework}" has no dedicated adapter in v0.1; using generic`, ...astroWarning],
  };
}

/** A YAML spec file directly in the specs folder (the part of its path after the folder). */
function isYamlSpecName(name: string): boolean {
  return !name.includes('/') && /\.ya?ml$/.test(name);
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/**
 * Maps the diff between `base` and `head` (plus the working tree when head is HEAD) to the specs
 * it affects. Escalates to every spec when unsure: a global file, a file that reaches no route or
 * an API route no spec's sources glob covers, a deleted file whose path maps to no route, a
 * tsconfig that cannot be read, or a git failure. Routes a change reaches that have no spec are reported in newRoutes. Throws only on
 * an unknown framework.
 */
export async function computeImpact(opts: ComputeImpactOptions): Promise<ImpactResult> {
  const projectRoot = resolve(opts.projectRoot);
  const { adapter, warnings } = adapterFor(opts.framework, projectRoot);
  const allIds = sorted(opts.specs.map((s) => s.id));

  let prefix: string;
  let gitRoot: string;
  let changes: ChangeSet;
  try {
    const [toplevel = '', gitPrefix = ''] = (await runGit(projectRoot, ['rev-parse', '--show-toplevel', '--show-prefix'])).split('\n');
    prefix = gitPrefix;
    gitRoot = toplevel;
    // workingTree defaults inside collectChanges: on for HEAD, off for any other head.
    changes = await collectChanges(toplevel, opts.base, {
      head: opts.head ?? 'HEAD',
      untrackedFrom: projectRoot,
      ...(opts.workingTree === undefined ? {} : { workingTree: opts.workingTree }),
    });
    // true of every command; the caller's own way to cover the files, if it has one, follows (D346 (6))
    const left = changes.notCompared.length;
    if (left > 0) {
      const one = left === 1;
      const hint = opts.notComparedHint === undefined ? '' : `; ${opts.notComparedHint}`;
      warnings.push(
        `${left} ${one ? 'file uses' : 'files use'} git-lfs (filter=lfs) and ${one ? 'was' : 'were'} not compared; only a staged or committed edit of such a file is compared${hint}`,
      );
    }
    // The graph and the specs come from the checkout, so a head that is another commit diffs one tree and reads another.
    if (opts.head !== undefined && opts.head !== 'HEAD') {
      const commitOf = async (ref: string) => (await runGit(projectRoot, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim();
      const [headSha, checkoutSha] = [await commitOf(opts.head), await commitOf('HEAD')];
      if (headSha !== checkoutSha) {
        warnings.push(
          `--head ${opts.head} is not the checked-out commit: the import graph and the specs are read from the checkout (${checkoutSha.slice(0, 7)}), not from ${opts.head}`,
        );
      }
    }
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
  let runsDir = '';
  if (opts.runsDir !== undefined) {
    const runsAbs = resolve(projectRoot, opts.runsDir);
    // A runsDir that holds the project root, the specs folder or the cache folder would ignore app and spec changes.
    const holdsMore = [projectRoot, resolve(projectRoot, opts.specsDir), resolve(projectRoot, opts.cacheDir)].some((dir) => isWithin(runsAbs, dir));
    if (holdsMore) {
      warnings.push(`runsDir "${opts.runsDir}" contains the project root, the specs folder or the cache folder, so it is not used to ignore runs`);
    } else {
      runsDir = projectDir(opts.runsDir, projectRoot);
    }
  }
  const ignoredBy = globMatcher([...BUILT_IN_IGNORE, ...(opts.ignore ?? [])]);
  // The ignore globs without the blanket Markdown one: a Markdown file under src/ is kept unless a test, docs or config glob also names it.
  const ignoredByOtherThanMarkdown = globMatcher([...BUILT_IN_IGNORE.filter((g) => g !== MARKDOWN_IGNORE), ...(opts.ignore ?? [])]);
  const globalBy = globMatcher([...BUILT_IN_GLOBAL, ...(opts.global ?? [])]);
  const specIds = new Set(allIds);
  const sources = opts.specs
    .filter((s) => s.frontmatter.sources.length > 0)
    .map((s) => ({ id: s.id, match: globMatcher(s.frontmatter.sources) }));
  const mapsRoutes = adapter.mapsRoutes ?? true;
  const contentPageBy = globMatcher([...CONTENT_PAGE_GLOBS, ...(adapter.contentGlobs ?? [])]);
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
  // Spec routes are what the browser sees; with a Next.js basePath or an Astro base the page routes lack that prefix.
  let configuredBase: BasePath | undefined;
  const basePathOf = (): BasePath =>
    (configuredBase ??=
      opts.framework === 'nextjs-app' ? readNextBasePath(projectRoot) : opts.framework === 'astro' ? readAstroBase(projectRoot) : { basePath: '' });
  /** A page route as the browser sees it. The basePath is known whenever a route is reported (an unknown one escalated first). */
  const browserRoute = (route: string): string => {
    const base = basePathOf();
    return prefixBasePath(route, 'basePath' in base ? base.basePath : '');
  };
  let routeList: string[] | undefined;
  /** Every page route, the pages deleted in this diff included: they still serve the specs written for them. */
  const allRoutes = (): string[] => {
    if (routeList === undefined) {
      const deleted = changes.files.flatMap((f) => (f.status === 'D' && isInside(f.path) ? [adapter.routeOfPage(shown(f.path))] : []));
      routeList = sorted([...pageList().map((p) => p.route), ...deleted.filter((r): r is string => r !== null)]);
    }
    return routeList;
  };
  const specsForRoute = (route: string): string[] => {
    if (specsFor === undefined) {
      const base = basePathOf();
      specsFor = createSpecMatcher(opts.specs, allRoutes(), 'basePath' in base ? base.basePath : '');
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

  /**
   * Walks importers upward from a changed file (itself included) and collects what the adapter
   * classifies: page routes (pages, and the pages a layout covers), API route files and metadata
   * files, or stops at the first root-layout or global entry.
   */
  function walkUp(rel: string) {
    const g = importGraph();
    const routes = new Set<string>();
    const apis: string[] = [];
    const metadata: string[] = [];
    const unroutable: string[] = [];
    const start = join(projectRoot, rel);
    const queue = [start];
    const seen = new Set(queue);
    for (let i = 0; i < queue.length; i++) {
      const abs = queue[i] as string;
      const r = relative(projectRoot, abs).split(sep).join('/');
      const inside = !r.startsWith('../');
      // A file a global config imports (tailwind.config.*, next.config.*) changes every page.
      const globalGlob = i > 0 && inside ? globalBy(r) : null;
      if (globalGlob !== null) {
        return { routes, apis, metadata, unroutable, global: `reaches ${r}, which matches the global pattern "${globalGlob}"` };
      }
      const entry = inside ? adapter.classify(r) : null;
      if (entry?.kind === 'page' && entry.route !== undefined) {
        routes.add(entry.route);
      } else if (entry?.kind === 'layout' && entry.coversDir !== undefined) {
        for (const page of pagesUnder(entry.coversDir)) routes.add(page.route);
      } else if (entry?.kind === 'root-layout' || entry?.kind === 'global') {
        return { routes, apis, metadata, unroutable, global: `reaches ${r} (${entry.kind}), which applies to every route` };
      } else if (entry?.kind === 'api') {
        apis.push(r);
      } else if (entry?.kind === 'metadata') {
        metadata.push(r);
      } else if (entry?.kind === 'unroutable') {
        unroutable.push(r);
      }
      for (const importer of g.importersOf(abs)) {
        if (!seen.has(importer)) {
          seen.add(importer);
          queue.push(importer);
        }
      }
    }
    return { routes, apis, metadata, unroutable, global: null };
  }

  const sourcesFor = (rel: string) => sources.filter((s) => s.match(rel) !== null).map((s) => s.id);

  /** True when a file that no ignore glob matches imports `rel`, directly or through ignored files. */
  function isImportedByNonIgnored(rel: string): boolean {
    const g = importGraph();
    const queue = [join(projectRoot, rel)];
    const seen = new Set(queue);
    for (let i = 0; i < queue.length; i++) {
      for (const importer of g.importersOf(queue[i] as string)) {
        if (seen.has(importer)) continue;
        seen.add(importer);
        const r = relative(projectRoot, importer).split(sep).join('/');
        if (r.startsWith('../') || ignoredBy(r) === null) return true;
        queue.push(importer);
      }
    }
    return false;
  }

  function unmappedDetail(rel: string, metadata: readonly string[]): string {
    if (adapter.classify(rel)?.kind === 'metadata') return "metadata file that no spec's sources glob matches";
    if (metadata.length > 0) return `reaches only metadata files (${metadata.join(', ')}), no page, and no spec's sources glob matches it`;
    return mapsRoutes ? "reaches no route and no spec's sources glob matches it" : "no spec's sources glob matches it";
  }

  /** An unreadable tsconfig leaves alias imports unresolved, so a walk could miss an importer: escalate. */
  function tsconfigEscalation(rel: string): FileResult | null {
    const configErrors = importGraph().configErrors;
    if (configErrors.length === 0) return null;
    const detail = `import graph unreliable: ${configErrors.join('; ')}`;
    return escalate(rel, 'tsconfig-unreadable', detail, `tsconfig unreadable (${configErrors.join('; ')}); running all specs`);
  }

  /**
   * A change that reaches a page route cannot be matched to specs when the Next.js basePath (or
   * the Astro base) is not a string literal, or its config cannot be read as one object literal:
   * the prefix of the spec routes is unknown, so escalate.
   */
  function basePathEscalation(rel: string): FileResult | null {
    const base = basePathOf();
    if (!('unknown' in base)) return null;
    const detail =
      base.why === 'value'
        ? `${base.unknown} sets ${base.option} to something other than a string literal, so spec routes cannot be matched to pages`
        : base.why === 'unreadable'
          ? `${base.unknown} cannot be read, so ${base.option} is unknown and spec routes cannot be matched to pages`
          : `${base.unknown} exports its config in a way that cannot be read as one object literal (a call, an import, a function or a spread), so ${base.option} is unknown and spec routes cannot be matched to pages`;
    return escalate(rel, 'basepath-unknown', detail, `${rel}: ${detail}; running all specs`);
  }

  /**
   * What happens to a file an ignore glob (built-in or config) matches: null when an explicit hint
   * keeps it in play (a spec's `sources` glob, a content page, or an import-graph walk from the file
   * that reaches a page, a global file, an API route or a metadata file), else the result for an ignored file. When the
   * tsconfig is unreadable an ignored code file escalates (it may be imported through an alias), and so does an ignored
   * non-code file that non-ignored code imports (the check cannot be trusted to see every importer).
   */
  function ignoreVerdict(change: ChangedFile, rel: string): FileResult | null {
    if (sourcesFor(rel).length > 0 || contentPageBy(rel) !== null) return null;
    // A deleted file has no graph node, but a Pages Router file (even Markdown) may have served any route: step 6 escalates it.
    if (change.status === 'D') return adapter.classify(rel)?.kind === 'unroutable' ? null : ignored();
    const unreadable = isCodeFile(rel) ? tsconfigEscalation(rel) : null;
    if (unreadable !== null) return unreadable;
    // An unreadable tsconfig does not hide relative imports, so a non-code file (Markdown, JSON) that
    // non-ignored code still imports escalates the same way an ignored code file does. An import
    // written through an alias the tsconfig cannot resolve stays invisible (D218).
    if (importGraph().configErrors.length > 0 && isImportedByNonIgnored(rel)) return tsconfigEscalation(rel);
    if (!mapsRoutes) {
      // No walk to a route here, but a file that app code imports is source, not a doc.
      return isImportedByNonIgnored(rel) ? null : ignored();
    }
    if (adapter.partialImportGraph === true) {
      // The graph misses the importers that are .astro files, so "nothing imports it" proves nothing:
      // keep what non-ignored code imports, and Markdown under src/ (data or copy a page may render),
      // for step 5 to escalate unless a sources glob matches it.
      if (isImportedByNonIgnored(rel)) return null;
      if (rel.startsWith('src/') && rel.endsWith('.md') && ignoredByOtherThanMarkdown(rel) === null) return null;
    }
    if (importGraph().configErrors.length === 0 && importGraph().has(join(projectRoot, rel))) {
      // Anything step 5 collects keeps the file: a page, a global file, an API route or a metadata
      // file (the unmapped rules then apply, as for the same file at a path no glob ignores).
      const walk = walkUp(rel);
      if (walk.routes.size > 0 || walk.global !== null || walk.apis.length > 0 || walk.metadata.length > 0 || walk.unroutable.length > 0) return null;
    }
    return ignored();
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

  // Refs go through rev-parse so git never reads one as an option.
  const commitOf = async (ref: string) => (await runGit(gitRoot, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim();
  const headSha = (): Promise<string> => commitOf(opts.head ?? 'HEAD');
  // Merge base of `base` and `head`, resolved once.
  let mergeBase: Promise<string> | undefined;
  const mergeBaseSha = (): Promise<string> =>
    (mergeBase ??= (async () => (await runGit(gitRoot, ['merge-base', await commitOf(opts.base), await headSha()])).trim())());

  /**
   * What a changed YAML spec file selects: every spec loaded from it when it is new (or not in the merge base), else the
   * ids whose entries differ from the merge base. When the comparison cannot be made, every spec in the file, with a warning.
   */
  async function selectYamlSpecs(change: ChangedFile, rel: string): Promise<FileResult> {
    const loadedIds = sorted(opts.specs.filter((s) => s.relFile === rel || s.file === join(projectRoot, rel)).map((s) => s.id));
    const everyLoaded: FileResult = { select: loadedIds, newRoutes: [] };
    const unloaded = (): FileResult => ({ ...ignored(), warning: `${rel}: changed spec file is not among the loaded specs (it may not parse), so it selects nothing` });
    const failOpen = (why: string): FileResult => ({ ...everyLoaded, warning: `${rel}: cannot compare with the base version (${why}); selecting every spec in it` });
    const added = (): FileResult => (loadedIds.length > 0 ? everyLoaded : unloaded());
    if (change.status === 'A') return added();

    // The change list leaves the working tree out when it is off (the default for a head other than HEAD): read the head version from git then.
    const readsWorkingTree = opts.workingTree ?? (opts.head === undefined || opts.head === 'HEAD');
    let baseText: string;
    let headText: string | undefined;
    try {
      const sha = await mergeBaseSha();
      // A file committed on the branch and then edited arrives as modified, but the merge base does not have it.
      if ((await runGit(gitRoot, ['ls-tree', '--name-only', sha, '--', change.path])).trim() === '') return added();
      baseText = await runGit(gitRoot, ['show', `${sha}:${change.path}`]);
      if (!readsWorkingTree) headText = await runGit(gitRoot, ['show', `${await headSha()}:${change.path}`]);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      return failOpen(error.message);
    }
    if (headText === undefined) {
      try {
        headText = readFileSync(join(gitRoot, change.path), 'utf8');
      } catch {
        return failOpen('the file cannot be read');
      }
    }
    const changed = changedYamlSpecIds(baseText, headText);
    if (changed === null) return failOpen('it is not a valid specs file');
    return { select: changed.filter((id) => loadedIds.includes(id)), newRoutes: [] };
  }

  const yamlSelections = new Map<string, FileResult>();
  for (const change of changes.files) {
    const rel = isInside(change.path) ? change.path.slice(prefix.length) : '';
    if (change.status === 'D' || specsDir === '' || !rel.startsWith(`${specsDir}/`) || !isYamlSpecName(rel.slice(specsDir.length + 1))) continue;
    yamlSelections.set(change.path, await selectYamlSpecs(change, rel));
  }

  function evaluate(change: ChangedFile): FileResult {
    const gitPath = change.path;
    // Runs a previous `run` or `crawl` left behind are not app changes, wherever runsDir points.
    if (runsDir !== '' && shown(gitPath).startsWith(`${runsDir}/`)) return ignored();
    if (!isInside(gitPath)) {
      const file = shown(gitPath);
      if (ignoredBy(gitPath) !== null) return ignored();
      return escalate(file, 'unmapped', 'outside the project root', `unmapped change: ${file} is outside the project root; running all specs`);
    }
    const rel = gitPath.slice(prefix.length);

    // 1. smokejumper's own files: a spec file selects its spec, a cache file its spec; nothing else here is app code.
    if (specsDir !== '' && rel.startsWith(`${specsDir}/`)) {
      const name = rel.slice(specsDir.length + 1);
      // A YAML spec file selects only the entries that changed; its selection was computed before the loop (it needs git).
      if (isYamlSpecName(name)) return change.status === 'D' ? ignored() : (yamlSelections.get(gitPath) ?? ignored());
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

    // 2. ignore globs, unless an explicit hint rescues the file; 3. global files.
    if (ignoredBy(rel) !== null) {
      const verdict = ignoreVerdict(change, rel);
      if (verdict !== null) return verdict;
    }
    const global = globalReason(rel);
    if (global !== null) return escalate(rel, 'global', global);

    // 4. sources globs.
    const select = new Set(sourcesFor(rel));
    let mapped = select.size > 0;

    if (change.status !== 'D') {
      // 5. walk the import graph up to routes.
      const newRoutes: string[] = [];
      let metadata: string[] = [];
      let reachedRoute = false;
      if (mapsRoutes) {
        const unreadable = tsconfigEscalation(rel);
        if (unreadable !== null) return unreadable;
        const walk = walkUp(rel);
        if (walk.global !== null) return escalate(rel, 'global', walk.global);
        // A Pages Router file may serve any route; the walk cannot tell which, so the selection could miss one.
        if (walk.unroutable.length > 0) {
          const files = walk.unroutable.join(', ');
          return unmapped(rel, `reaches ${files}, a Pages Router file that ${adapter.name} does not map to a route`);
        }
        // The graph misses some importers (.astro files): a walk from a non-page file cannot narrow the pages.
        if (adapter.partialImportGraph === true && adapter.classify(rel)?.kind !== 'page' && !mapped) {
          return unmapped(rel, "reaches no route the import graph can fully see (it does not read .astro files), and no spec's sources glob matches it");
        }
        if (walk.routes.size > 0) {
          const unknownBasePath = basePathEscalation(rel);
          if (unknownBasePath !== null) return unknownBasePath;
        }
        metadata = walk.metadata; // metadata reached alongside a page or API route is ignored
        // Every route reached, as a page or through a layout, selects its specs or is a new route.
        for (const route of walk.routes) {
          mapped = true;
          reachedRoute = true;
          const ids = specsForRoute(route);
          for (const id of ids) select.add(id);
          if (ids.length === 0) newRoutes.push(browserRoute(route));
        }
        // The graph cannot see which pages fetch an API route, so each API route the change reaches
        // must be covered by a sources glob, even when the change also reaches pages.
        if (walk.apis.includes(rel) && sourcesFor(rel).length === 0) {
          return unmapped(rel, "API route handler that no spec's sources glob matches");
        }
        const uncovered = walk.apis.filter((api) => api !== rel && sourcesFor(api).length === 0);
        if (uncovered.length > 0) {
          const routesText = uncovered.length === 1 ? `API route ${uncovered[0]}` : `API routes ${uncovered.join(', ')}`;
          return unmapped(rel, `reaches ${routesText}, which no spec's sources glob matches`);
        }
        for (const api of walk.apis) {
          mapped = true;
          for (const id of sourcesFor(api)) select.add(id);
        }
      }
      // 7. nothing selected it and it reached no route.
      if (!mapped) return unmapped(rel, unmappedDetail(rel, metadata));
      return { select: [...select], newRoutes, ...(reachedRoute ? { reachedRoute: true as const } : {}) };
    }

    // 6. a deleted file is classified by its path alone. A deleted page never adds a new route;
    // the surviving pages a deleted layout covered do, when they have no spec.
    const entry = adapter.classify(rel);
    const newRoutes: string[] = [];
    // A deleted Pages Router file may have served any route, so a sources glob cannot narrow it (D187).
    if (entry?.kind === 'unroutable') {
      return unmapped(rel, `deleted, and it is a Pages Router file that ${adapter.name} does not map to a route`);
    }
    if ((entry?.kind === 'page' && entry.route !== undefined) || (entry?.kind === 'layout' && entry.coversDir !== undefined)) {
      const unknownBasePath = basePathEscalation(rel);
      if (unknownBasePath !== null) return unknownBasePath;
    }
    let reachedRoute = false;
    if (entry?.kind === 'page' && entry.route !== undefined) {
      mapped = true;
      reachedRoute = true;
      for (const id of specsForRoute(entry.route)) select.add(id);
    } else if (entry?.kind === 'layout' && entry.coversDir !== undefined) {
      for (const page of pagesUnder(entry.coversDir)) {
        mapped = true;
        reachedRoute = true;
        const ids = specsForRoute(page.route);
        for (const id of ids) select.add(id);
        if (ids.length === 0) newRoutes.push(browserRoute(page.route));
      }
    }
    if (!mapped) {
      // A renamed file is judged by its new name, which was evaluated in the first pass.
      const target = renameTarget(gitPath);
      const moved = target === null ? undefined : results.get(target);
      if (moved !== undefined && moved.ignored !== true) return { select: moved.select, newRoutes: [], ...(moved.reachedRoute ? { reachedRoute: true as const } : {}) };
      return escalate(rel, 'deleted', 'deleted, and its path maps to no route');
    }
    return { select: [...select], newRoutes, ...(reachedRoute ? { reachedRoute: true as const } : {}) };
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
    // The tsconfig warning has the same text for every file; per-file warnings name their file and never repeat.
    if (result.warning && !warnings.includes(result.warning)) warnings.push(result.warning);
  }

  // A spec whose route no page file serves (an Astro base or default locale the config does not
  // spell out, a Next.js rewrite, a pages/ route) can never be selected through a page. Whenever a
  // change reached a page route, run it too (the fail-open choice) and say why. A spec with
  // `sources` globs has its own mapping and is left alone.
  const routeReaching = changes.files.filter((c) => results.get(c.path)?.reachedRoute === true).map((c) => shown(c.path));
  if (mapsRoutes && routeReaching.length > 0 && escalations.length === 0) {
    const served = new Set(allRoutes().flatMap((route) => specsForRoute(route)));
    const orphans = opts.specs.filter((s) => !served.has(s.id) && s.frontmatter.sources.length === 0).sort((a, b) => a.id.localeCompare(b.id));
    for (const spec of orphans) {
      selected.set(spec.id, new Set([...(selected.get(spec.id) ?? []), ...routeReaching]));
      warnings.push(
        `spec ${spec.id} (route ${spec.frontmatter.route}) matches no page file; --changed selected it because a change reached a page route, and can otherwise select it only through sources or an escalation`,
      );
    }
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
