import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseVersion } from './helpers/release-version';
import { loadSkill, root } from './skill-shared';

/**
 * The lockfile says which package manager the project uses, and the program may still not be on the machine. Then the skill
 * uses npm, which was checked by hand: in a project with a `pnpm-lock.yaml` or a `yarn.lock` it adds `package-lock.json`,
 * it rewrites `yarn.lock`, `--no-package-lock` leaves both alone, and a `workspace:` range fails with EUNSUPPORTEDPROTOCOL.
 */
const body = loadSkill().body;
const install = body.split('\n## Check the CLI is there\n')[1]?.split('\n## ')[0] ?? '';
const version = releaseVersion(root);
const lines = install.split('\n');
const lineWith = (words: string): string => lines.find((line) => line.includes(words)) ?? '';
const ASK = 'ask the user once whether to install it';

describe('the install offer of the skill when pnpm or yarn is not installed', () => {
  it('picks the package manager by the lockfile, then checks that the program is there, before it asks', () => {
    const at = ['`pnpm-lock.yaml`', '`pnpm --version`', ASK].map((words) => install.indexOf(words));
    expect(at.every((i) => i >= 0), `positions ${at}`).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(install.indexOf('`yarn --version`')).toBeGreaterThanOrEqual(0);
    expect(install.indexOf('`yarn --version`')).toBeLessThan(install.indexOf(ASK));
  });

  it('uses npm when the program is not there', () => {
    expect(lineWith('`pnpm --version`')).toMatch(/not there[^.]*use npm/i);
    expect(install).toContain(`\`npm i -D smokejumper@${version}\``);
  });

  it('says in the one question what npm writes beside the other lockfile, and how to avoid it', () => {
    const note = lineWith('in that same question');
    for (const words of ['`package-lock.json`', 'next to', 'rewrites', '`yarn.lock`', '`--no-package-lock`']) expect(note, words).toContain(words);
    // npm installs the whole project, not only the new package, and the flag above does not change that
    expect(note).toMatch(/other dependencies/i);
    // the note is part of the question, so it comes before anything is installed
    expect(install.indexOf('in that same question')).toBeLessThan(install.indexOf('Only after a yes'));
  });

  it('does not force an install npm refuses for workspace: ranges, and offers the own package manager through npx after a yes', () => {
    const refusal = lineWith('EUNSUPPORTEDPROTOCOL');
    expect(refusal).toContain('`workspace:`');
    expect(refusal).toMatch(/do not force it/i);
    expect(refusal).toMatch(/show the error/i);
    expect(refusal).toContain('`npx --yes pnpm@<version>`');
    expect(refusal).toMatch(/only after a yes to (this|that) offer/i);
  });

  it('looks for the two projects npm cannot serve before it asks, so that nobody says yes to a command that fails', () => {
    for (const sign of ['`.modules.yaml`', '`workspace:`']) {
      expect(install.indexOf(sign), sign).toBeGreaterThanOrEqual(0);
      expect(install.indexOf(sign), sign).toBeLessThan(install.indexOf(ASK));
    }
  });

  it('shows any other error of npm and stops', () => {
    expect(lineWith('any other error')).toMatch(/any other error[^.]*stop/i);
  });

  it('docs/review.md gives the same rule', () => {
    const line = readFileSync(join(root, 'docs', 'review.md'), 'utf8').split('\n').find((l) => l.includes('runs the CLI your project installed')) ?? '';
    for (const words of ['not installed', 'npm', '`package-lock.json`', '`yarn.lock`', '`--no-package-lock`', '`workspace:`', '`npx`']) {
      expect(line, words).toContain(words);
    }
  });
});
