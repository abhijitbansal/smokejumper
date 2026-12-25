import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserTestFiles, planFor } from './ci-plan.ts';

/**
 * The tests a change needs, on this computer: every unit test, and the browser tests that CI would pick for the branch as it
 * stands against the `origin/main` last fetched, with what is not committed yet. CI picks by the same rule and also runs the eval, which this names and does not run.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The paths that differ from where the branch left `origin/main`, the new files included; both names of a rename. */
export function branchPaths(cwd: string): string[] {
  const git = (...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const names = (text: string): string[] => text.split('\0').filter((name) => name !== '');
  const base = git('merge-base', 'origin/main', 'HEAD').trim();
  return [...new Set([...names(git('diff', '--name-only', '--no-renames', '-z', base)), ...names(git('ls-files', '--others', '--exclude-standard', '-z'))])].sort();
}

function vitest(args: string[]): boolean {
  return spawnSync(process.execPath, [join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...args], { cwd: root, stdio: 'inherit' }).status === 0;
}

function main(): void {
  const paths = branchPaths(root);
  if (paths.length === 0) {
    process.stdout.write('nothing differs from origin/main\n');
    return;
  }
  const plan = planFor(paths);
  const files = plan.code ? browserTestFiles(root, plan.packages) : [];
  process.stdout.write(`${plan.mode}: ${plan.reason}\nevery unit test and ${files.length} browser test files${plan.evaluate ? '; run the eval too' : ''}\n`);
  const unit = vitest(['--project', 'unit']);
  const browser = files.length === 0 || vitest(['--project', 'browser', ...files]);
  process.exitCode = unit && browser ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
