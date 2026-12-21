import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FRAMEWORKS, type Spec } from '@smokejumper/spec';
import { astroAdapter, createNextjsAppAdapter, genericAdapter, viteAdapter } from './adapters';
import { collectChanges, GitError, runGit } from './git';
import {
  allRoutes,
  commitOf,
  createImpactCtx,
  isDirectory,
  shown,
  sorted,
  specsForRoute,
  type Escalation,
  type FileResult,
  type GitInfo,
  type ImpactCtx,
} from './impact-context';
import { evaluate } from './impact-evaluate';
import { yamlSelectionsOf } from './impact-yaml';
import type { FrameworkAdapter, ImpactResult } from './types';

export { BUILT_IN_GLOBAL, BUILT_IN_IGNORE } from './impact-globs';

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

/** The changes between `base` and `head`, or the git failure that stops the comparison. */
async function readGit(opts: ComputeImpactOptions, projectRoot: string, warnings: string[]): Promise<GitInfo | { gitError: GitError }> {
  try {
    const [toplevel = '', gitPrefix = ''] = (await runGit(projectRoot, ['rev-parse', '--show-toplevel', '--show-prefix'])).split('\n');
    // workingTree defaults inside collectChanges: on for HEAD, off for any other head.
    const changes = await collectChanges(toplevel, opts.base, {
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
      const [headSha, checkoutSha] = [await commitOf(projectRoot, opts.head), await commitOf(projectRoot, 'HEAD')];
      if (headSha !== checkoutSha) {
        warnings.push(
          `--head ${opts.head} is not the checked-out commit: the import graph and the specs are read from the checkout (${checkoutSha.slice(0, 7)}), not from ${opts.head}`,
        );
      }
    }
    return { prefix: gitPrefix, gitRoot: toplevel, changes };
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    return { gitError: error };
  }
}

/** What each file selected, escalated or ignored, gathered across the changed files. */
function collectResults(ctx: ImpactCtx, results: Map<string, FileResult>) {
  const selected = new Map<string, Set<string>>();
  const escalations: Escalation[] = [];
  const ignoredFiles: string[] = [];
  const newRoutes = new Set<string>();
  for (const change of ctx.changes.files) {
    const result = results.get(change.path) as FileResult;
    const file = shown(ctx, change.path);
    if (result.ignored) ignoredFiles.push(file);
    for (const id of result.select) {
      let reasons = selected.get(id);
      if (reasons === undefined) selected.set(id, (reasons = new Set()));
      reasons.add(file);
    }
    for (const route of result.newRoutes) newRoutes.add(route);
    if (result.escalation) escalations.push(result.escalation);
    // The tsconfig warning has the same text for every file; per-file warnings name their file and never repeat.
    if (result.warning && !ctx.warnings.includes(result.warning)) ctx.warnings.push(result.warning);
  }
  return { selected, escalations, ignoredFiles, newRoutes };
}

/**
 * A spec whose route no page file serves (an Astro base or default locale the config does not
 * spell out, a Next.js rewrite, a pages/ route) can never be selected through a page. Whenever a
 * change reached a page route, run it too (the fail-open choice) and say why. A spec with
 * `sources` globs has its own mapping and is left alone.
 */
function selectOrphanSpecs(ctx: ImpactCtx, results: Map<string, FileResult>, selected: Map<string, Set<string>>, escalations: Escalation[]): void {
  const routeReaching = ctx.changes.files.filter((c) => results.get(c.path)?.reachedRoute === true).map((c) => shown(ctx, c.path));
  if (!(ctx.mapsRoutes && routeReaching.length > 0 && escalations.length === 0)) return;
  const served = new Set(allRoutes(ctx).flatMap((route) => specsForRoute(ctx, route)));
  const orphans = ctx.opts.specs.filter((s) => !served.has(s.id) && s.frontmatter.sources.length === 0).sort((a, b) => a.id.localeCompare(b.id));
  for (const spec of orphans) {
    selected.set(spec.id, new Set([...(selected.get(spec.id) ?? []), ...routeReaching]));
    ctx.warnings.push(
      `spec ${spec.id} (route ${spec.frontmatter.route}) matches no page file; --changed selected it because a change reached a page route, and can otherwise select it only through sources or an escalation`,
    );
  }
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
  const allIds = sorted(opts.specs.map((s: Spec) => s.id));

  const git = await readGit(opts, projectRoot, warnings);
  if ('gitError' in git) {
    return {
      affected: allIds,
      reason: Object.fromEntries(allIds.map((id) => [id, []])),
      escalated: true,
      escalations: [{ file: '', rule: 'git-error', detail: git.gitError.message }],
      changedFiles: [],
      ignoredFiles: [],
      newRoutes: [],
      warnings,
    };
  }
  const ctx = createImpactCtx(opts, projectRoot, adapter, warnings, git);
  const yamls = await yamlSelectionsOf(ctx);

  // Rename sources go second so they can lean on their target's result.
  const results = new Map<string, FileResult>();
  const renameSources = new Set(ctx.changes.files.filter((f) => f.status === 'D' && ctx.changes.renames.has(f.path)));
  for (const change of ctx.changes.files) if (!renameSources.has(change)) results.set(change.path, evaluate(ctx, yamls, results, change));
  for (const change of renameSources) results.set(change.path, evaluate(ctx, yamls, results, change));

  const { selected, escalations, ignoredFiles, newRoutes } = collectResults(ctx, results);
  selectOrphanSpecs(ctx, results, selected, escalations);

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
    changedFiles: ctx.changes.files,
    ignoredFiles,
    newRoutes: sorted(newRoutes),
    warnings,
  };
}
