/** One changed file, repo-root-relative posix path. Renames become D old + A new. */
export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D';
}

/** Reverse import graph of a project. Every path in and out is absolute. */
export interface ImportGraph {
  /** Files that import `file` directly, sorted. */
  importersOf(file: string): string[];
  /** True for a scanned code file or a resolved import target. */
  has(file: string): boolean;
  /** The scanned code files. */
  files: string[];
  /**
   * One line per tsconfig or jsconfig that could not be read (`<project-relative file>: <why>`):
   * the root config, a config it extends or one of its `references`. Empty when all were read or
   * there is no config. The graph is still built (with default options for an unreadable root),
   * but its alias edges may be missing, so callers that must not miss an importer escalate.
   */
  configErrors: string[];
}

/** `unroutable`: a file that serves routes in a way the adapter cannot map (Pages Router files next to the App Router). */
export type EntryKind = 'page' | 'layout' | 'root-layout' | 'api' | 'metadata' | 'global' | 'unroutable';

/** What a framework adapter knows about one project-relative path. */
export interface EntryClassification {
  kind: EntryKind;
  /** page: its route pattern (`/products/[id]`); api and metadata: the route of their segment. */
  route?: string;
  /** layout: the project-relative directory whose pages it wraps (route groups kept, e.g. `app/(shop)`). */
  coversDir?: string;
}

export interface FrameworkAdapter {
  readonly name: string;
  /**
   * Whether pages are found by walking the import graph up from a changed file. Default true;
   * an adapter that only knows global files (generic, vite) sets false and leans on `sources`.
   */
  readonly mapsRoutes?: boolean;
  /**
   * True when the import graph misses importers of this framework's pages (Astro: `.astro` files
   * are not read). A walk from a file that is not itself a page then proves nothing about which
   * pages use it: such a file selects through `sources` globs or escalates as unmapped.
   */
  readonly partialImportGraph?: boolean;
  /**
   * Globs of content files that become pages through the framework without being imported (Astro
   * content collections). Added to the content-page globs, so an ignore glob such as `**\/*.md`
   * does not hide them; a `sources` glob is what narrows them, else they escalate as unmapped.
   */
  readonly contentGlobs?: readonly string[];
  /** Classifies a project-relative posix path; null when the path is no framework entry. */
  classify(relPath: string): EntryClassification | null;
  routeOfPage(relPath: string): string | null;
}

/** Same fields and types as core's ImpactSummary (D39); the CLI passes one where the other is expected. */
export interface ImpactResult {
  /** Spec ids, sorted. Every spec when escalated. */
  affected: string[];
  /** Spec id -> changed files (project-relative) that selected it; escalating files are listed under every spec. */
  reason: Record<string, string[]>;
  escalated: boolean;
  escalations: Array<{
    file: string;
    rule: 'global' | 'unmapped' | 'deleted' | 'git-error' | 'tsconfig-unreadable' | 'basepath-unknown';
    detail: string;
  }>;
  /** Repo-root-relative, as getChangedFiles returns them. */
  changedFiles: ChangedFile[];
  /** Project-relative (files outside the project root as ../ paths). */
  ignoredFiles: string[];
  /** Routes with no spec that a change reaches, as a page or through a layout's coverage (a deleted page adds none). */
  newRoutes: string[];
  warnings: string[];
}
