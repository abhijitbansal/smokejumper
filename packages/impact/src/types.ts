/** One changed file, repo-root-relative posix path. Renames become D old + A new. */
export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D';
}
