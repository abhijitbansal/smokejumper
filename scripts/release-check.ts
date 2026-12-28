import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ReleaseFacts {
  tag: string;
  /** the version in packages/cli/package.json */
  version: string;
  /** whether `main` holds the commit of the tag */
  onMain: boolean;
  /** changesets that `changeset version` has not taken in */
  pending: readonly string[];
}

/** Why a tag must not be published; empty when it may be. A version on npm can never be replaced, so nothing is guessed. */
export function releaseProblems({ tag, version, onMain, pending }: ReleaseFacts): string[] {
  const problems: string[] = [];
  if (tag !== `v${version}`) problems.push(`the tag is ${tag}, and packages/cli/package.json says ${version}: the tag must be v${version}`);
  if (!onMain) problems.push('main does not hold the commit of this tag: tag the merge, not a branch');
  if (pending.length > 0) problems.push(`changesets that are not in the version yet: ${pending.join(', ')}`);
  return problems;
}

/** `git merge-base --is-ancestor` answers with its exit code: 0 yes, 1 no, anything else is a fault of the call. */
function isOnMain(): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'], { stdio: ['ignore', 'ignore', 'inherit'] });
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
}

function main(): void {
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const { version } = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')) as { version: string };
  const pending = readdirSync(join(root, '.changeset')).filter((file) => file.endsWith('.md') && file !== 'README.md');
  const tag = process.env.GITHUB_REF_NAME ?? '';
  const problems = releaseProblems({ tag, version, onMain: isOnMain(), pending });
  for (const problem of problems) process.stdout.write(`::error::${problem}\n`);
  if (problems.length === 0) process.stdout.write(`${tag} may be published\n`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
