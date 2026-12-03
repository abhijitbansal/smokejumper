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
}
