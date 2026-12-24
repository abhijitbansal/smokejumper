import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { branchPaths } from '../scripts/test-changed.ts';
import { makeTempDir } from './helpers/tmp';

it('branchPaths names what a branch changed since it left origin/main: committed, staged, edited and new files, and nothing of main', async () => {
  const repo = await makeTempDir('sj-test-changed-');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' });
  const write = (...names: string[]) => names.forEach((name) => writeFileSync(join(repo, name), `${name}, again\n`));
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(repo, 'edited.ts'), '1\n');
  writeFileSync(join(repo, 'same.ts'), '1\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('switch', '-q', '-c', 'work');
  write('committed.ts');
  git('add', '-A');
  git('commit', '-q', '-m', 'work');
  git('switch', '-q', 'main');
  write('of-main.ts');
  git('add', '-A');
  git('commit', '-q', '-m', 'main goes on');
  git('update-ref', 'refs/remotes/origin/main', 'main');
  git('switch', '-q', 'work');
  write('staged.ts', 'edited.ts', 'ü new.ts', 'ignored.txt');
  git('add', 'staged.ts');

  expect(branchPaths(repo)).toEqual(['committed.ts', 'edited.ts', 'staged.ts', 'ü new.ts']);
});
