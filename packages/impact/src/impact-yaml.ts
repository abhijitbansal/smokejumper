import { join } from 'node:path';
import { changedYamlSpecIds, readSpecFile } from '@smokejumper/spec';
import { GitError, runGit } from './git';
import { headSha, ignored, isInside, mergeBaseSha, sorted, type FileResult, type ImpactCtx } from './impact-context';
import type { ChangedFile } from './types';

/** A YAML spec file directly in the specs folder (the part of its path after the folder). */
export function isYamlSpecName(name: string): boolean {
  return !name.includes('/') && /\.ya?ml$/.test(name);
}

/**
 * What a changed YAML spec file selects: every spec loaded from it when it is new (or not in the merge base), else the
 * ids whose entries differ from the merge base. When the comparison cannot be made, every spec in the file, with a warning.
 */
async function selectYamlSpecs(ctx: ImpactCtx, change: ChangedFile, rel: string): Promise<FileResult> {
  const { opts, gitRoot } = ctx;
  const loadedIds = sorted(opts.specs.filter((s) => s.relFile === rel || s.file === join(ctx.projectRoot, rel)).map((s) => s.id));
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
    const sha = await mergeBaseSha(ctx);
    // A file committed on the branch and then edited arrives as modified, but the merge base does not have it.
    if ((await runGit(gitRoot, ['ls-tree', '--name-only', sha, '--', change.path])).trim() === '') return added();
    baseText = await runGit(gitRoot, ['show', `${sha}:${change.path}`]);
    if (!readsWorkingTree) headText = await runGit(gitRoot, ['show', `${await headSha(ctx)}:${change.path}`]);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    return failOpen(error.message);
  }
  if (headText === undefined) {
    // the bounded reader, as for every spec file (D424)
    const read = await readSpecFile(join(gitRoot, change.path)).catch(() => undefined);
    if (read === undefined) return failOpen('the file cannot be read');
    if ('refused' in read) return failOpen(`it ${read.refused}`);
    headText = read.text;
  }
  const changed = changedYamlSpecIds(baseText, headText);
  if (changed === null) return failOpen('it is not a valid specs file');
  return { select: changed.filter((id) => loadedIds.includes(id)), newRoutes: [] };
}

/** The selection of each changed YAML spec file, by git path; computed before the files are judged, because it needs git. */
export async function yamlSelectionsOf(ctx: ImpactCtx): Promise<Map<string, FileResult>> {
  const selections = new Map<string, FileResult>();
  for (const change of ctx.changes.files) {
    const rel = isInside(ctx, change.path) ? change.path.slice(ctx.prefix.length) : '';
    if (change.status === 'D' || ctx.specsDir === '' || !rel.startsWith(`${ctx.specsDir}/`) || !isYamlSpecName(rel.slice(ctx.specsDir.length + 1))) continue;
    selections.set(change.path, await selectYamlSpecs(ctx, change, rel));
  }
  return selections;
}
