import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { root } from './helpers/cli-docs';

const run = promisify(execFile);

/**
 * No computer or user name in a tracked file (D339, D409). The id of a run and the name of a shareable report carry the short
 * name of the user who made them (of the computer, in 0.3), so a real one that is pasted into a doc, a plan or a test would
 * publish it. This test does not read a name of the computer it runs on (it would then be a different test on every computer):
 * it finds the shape of an id with a name part and of a shareable file name, and allows the made-up names below. A new made-up
 * name is added to the list in the same commit. What it cannot catch: a name written outside an id or a file name (in prose,
 * in a path).
 */
// made-up names used by docs, plans and tests; `reference` is the computer part of the pinned ids of the reference report;
// `pr-42` is the group name in the action's artifact name `smokejumper-<group>-<run id>` (test/action.test.ts), which has the shape of a shareable name
export const ALLOWED_COMPUTER_SLUGS = ['dev-macbook-pro', 'dev-mbp', 'build-box-7', 'runner-7', 'nightly', 'reference', 'pr-42', 'pat-tester'] as const;
const ID_WITH_COMPUTER = /\b\d{8}-\d{6}-([a-z0-9](?:[a-z0-9-]{0,18}[a-z0-9])?)-[0-9a-f]{4}\b/g;
const SHARE_NAME = /\bsmokejumper-([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)-\d{8}-\d{6}-/g;
const ONE_CHARACTER_REPEATED = /^([a-z0-9])\1*$/;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Every computer part found in `text` that is not allowed: a slug of the list, or one made only of one repeated character (test padding such as `aaaa`). */
export function foreignComputerNames(text: string): string[] {
  const found = new Set<string>();
  for (const pattern of [ID_WITH_COMPUTER, SHARE_NAME]) {
    for (const match of text.matchAll(pattern)) {
      const slug = match[1] as string;
      if ((ALLOWED_COMPUTER_SLUGS as readonly string[]).includes(slug) || ONE_CHARACTER_REPEATED.test(slug)) continue;
      found.add(slug);
    }
  }
  return [...found];
}

describe('foreignComputerNames', () => {
  it.each([
    ['run 20261219-221500-dev-macbook-pro-a1b2', []], // allowed
    ['run 20261219-221500-a1b2', []], // no computer part
    ['run 20261219-221500-aaaaaaaaaaaaaaaaaaaa-a1b2', []], // test padding
    ['smokejumper-pr-42-20261213-101500-a1b2', []], // the action's artifact name
    [['run 20261219-221500-', 'somebodys-laptop', '-a1b2'].join(''), ['somebodys-laptop']],
    [['smokejumper-', 'somebodys-laptop', '-20261219-221500-a1b2.html'].join(''), ['somebodys-laptop']],
    [['run 20261219-221500-', 'laptop-a', '-a1b2 and 20261219-221500-', 'laptop-a', '-c3d4'].join(''), ['laptop-a']], // once each
  ] as const)('foreignComputerNames(%j) is %j', (text, want) => expect(foreignComputerNames(text)).toEqual(want));
});

const isCheckout = existsSync(join(root, '.git'));

describe('tracked files', () => {
  // a packed tarball has no .git: there is nothing to list
  it.skipIf(!isCheckout)('no tracked file holds a run id or a shareable file name with a computer name outside the allowed made-up names', async () => {
    const { stdout } = await run('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    const names = stdout.split('\0').filter((name) => name !== '');
    expect(names.length).toBeGreaterThan(100);
    const hits: string[] = [];
    for (const name of names) {
      const file = join(root, name);
      const info = await stat(file).catch(() => null);
      // a path that is tracked and not on disk (a deleted file not yet committed), a folder (a submodule) or a large file
      if (info === null || !info.isFile() || info.size > MAX_FILE_BYTES) continue;
      const text = await readFile(file, 'utf8');
      // a binary file (a screenshot) is not text
      if (text.includes('\0')) continue;
      for (const slug of foreignComputerNames(text)) hits.push(`${name}: ${slug}`);
    }
    expect(hits, 'a computer name in a tracked file; remove it, or add a made-up one to ALLOWED_COMPUTER_SLUGS').toEqual([]);
  });
});
