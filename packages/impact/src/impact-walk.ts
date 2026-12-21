import { join, posix, relative, sep } from 'node:path';
import { isCodeFile } from './graph';
import {
  basePathOf,
  escalate,
  ignored,
  importGraph,
  pagesUnder,
  sourcesFor,
  type FileResult,
  type ImpactCtx,
} from './impact-context';
import type { ChangedFile } from './types';

const STYLESHEET = /\.(?:css|scss|sass|less)$/i;

function isGlobalStylesheet(rel: string): boolean {
  return STYLESHEET.test(rel) && !posix.basename(rel).includes('.module.');
}

/** Why a file runs every spec, or null. */
export function globalReason(ctx: ImpactCtx, rel: string): string | null {
  const glob = ctx.globalBy(rel);
  if (glob !== null) return `matches the global pattern "${glob}"`;
  if (isGlobalStylesheet(rel)) return 'global stylesheet (not a CSS module)';
  const kind = ctx.adapter.classify(rel)?.kind;
  if (kind === 'root-layout') return 'root-level app file that wraps every route';
  if (kind === 'global') return 'runs on every request';
  return null;
}

export interface Walk {
  routes: Set<string>;
  apis: string[];
  metadata: string[];
  unroutable: string[];
  global: string | null;
}

/**
 * Walks importers upward from a changed file (itself included) and collects what the adapter
 * classifies: page routes (pages, and the pages a layout covers), API route files and metadata
 * files, or stops at the first root-layout or global entry.
 */
export function walkUp(ctx: ImpactCtx, rel: string): Walk {
  const g = importGraph(ctx);
  const routes = new Set<string>();
  const apis: string[] = [];
  const metadata: string[] = [];
  const unroutable: string[] = [];
  const start = join(ctx.projectRoot, rel);
  const queue = [start];
  const seen = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const abs = queue[i] as string;
    const r = relative(ctx.projectRoot, abs).split(sep).join('/');
    const inside = !r.startsWith('../');
    // A file a global config imports (tailwind.config.*, next.config.*) changes every page.
    const globalGlob = i > 0 && inside ? ctx.globalBy(r) : null;
    if (globalGlob !== null) {
      return { routes, apis, metadata, unroutable, global: `reaches ${r}, which matches the global pattern "${globalGlob}"` };
    }
    const entry = inside ? ctx.adapter.classify(r) : null;
    if (entry?.kind === 'page' && entry.route !== undefined) {
      routes.add(entry.route);
    } else if (entry?.kind === 'layout' && entry.coversDir !== undefined) {
      for (const page of pagesUnder(ctx, entry.coversDir)) routes.add(page.route);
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

/** True when a file that no ignore glob matches imports `rel`, directly or through ignored files. */
function isImportedByNonIgnored(ctx: ImpactCtx, rel: string): boolean {
  const g = importGraph(ctx);
  const queue = [join(ctx.projectRoot, rel)];
  const seen = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    for (const importer of g.importersOf(queue[i] as string)) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      const r = relative(ctx.projectRoot, importer).split(sep).join('/');
      if (r.startsWith('../') || ctx.ignoredBy(r) === null) return true;
      queue.push(importer);
    }
  }
  return false;
}

export function unmappedDetail(ctx: ImpactCtx, rel: string, metadata: readonly string[]): string {
  if (ctx.adapter.classify(rel)?.kind === 'metadata') return "metadata file that no spec's sources glob matches";
  if (metadata.length > 0) return `reaches only metadata files (${metadata.join(', ')}), no page, and no spec's sources glob matches it`;
  return ctx.mapsRoutes ? "reaches no route and no spec's sources glob matches it" : "no spec's sources glob matches it";
}

/** An unreadable tsconfig leaves alias imports unresolved, so a walk could miss an importer: escalate. */
export function tsconfigEscalation(ctx: ImpactCtx, rel: string): FileResult | null {
  const configErrors = importGraph(ctx).configErrors;
  if (configErrors.length === 0) return null;
  const detail = `import graph unreliable: ${configErrors.join('; ')}`;
  return escalate(rel, 'tsconfig-unreadable', detail, `tsconfig unreadable (${configErrors.join('; ')}); running all specs`);
}

/**
 * A change that reaches a page route cannot be matched to specs when the Next.js basePath (or
 * the Astro base) is not a string literal, or its config cannot be read as one object literal:
 * the prefix of the spec routes is unknown, so escalate.
 */
export function basePathEscalation(ctx: ImpactCtx, rel: string): FileResult | null {
  const base = basePathOf(ctx);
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
export function ignoreVerdict(ctx: ImpactCtx, change: ChangedFile, rel: string): FileResult | null {
  if (sourcesFor(ctx, rel).length > 0 || ctx.contentPageBy(rel) !== null) return null;
  // A deleted file has no graph node, but a Pages Router file (even Markdown) may have served any route: step 6 escalates it.
  if (change.status === 'D') return ctx.adapter.classify(rel)?.kind === 'unroutable' ? null : ignored();
  const unreadable = isCodeFile(rel) ? tsconfigEscalation(ctx, rel) : null;
  if (unreadable !== null) return unreadable;
  // An unreadable tsconfig does not hide relative imports, so a non-code file (Markdown, JSON) that
  // non-ignored code still imports escalates the same way an ignored code file does. An import
  // written through an alias the tsconfig cannot resolve stays invisible (D218).
  if (importGraph(ctx).configErrors.length > 0 && isImportedByNonIgnored(ctx, rel)) return tsconfigEscalation(ctx, rel);
  if (!ctx.mapsRoutes) {
    // No walk to a route here, but a file that app code imports is source, not a doc.
    return isImportedByNonIgnored(ctx, rel) ? null : ignored();
  }
  if (ctx.adapter.partialImportGraph === true) {
    // The graph misses the importers that are .astro files, so "nothing imports it" proves nothing:
    // keep what non-ignored code imports, and Markdown under src/ (data or copy a page may render),
    // for step 5 to escalate unless a sources glob matches it.
    if (isImportedByNonIgnored(ctx, rel)) return null;
    if (rel.startsWith('src/') && rel.endsWith('.md') && ctx.ignoredByOtherThanMarkdown(rel) === null) return null;
  }
  if (importGraph(ctx).configErrors.length === 0 && importGraph(ctx).has(join(ctx.projectRoot, rel))) {
    // Anything step 5 collects keeps the file: a page, a global file, an API route or a metadata
    // file (the unmapped rules then apply, as for the same file at a path no glob ignores).
    const walk = walkUp(ctx, rel);
    if (walk.routes.size > 0 || walk.global !== null || walk.apis.length > 0 || walk.metadata.length > 0 || walk.unroutable.length > 0) return null;
  }
  return ignored();
}
