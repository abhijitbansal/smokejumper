import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { npmReadme, REPO_FILES } from '../scripts/npm-readme';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every link target of `markdown` outside code fences: inline `](target)` and reference `[label]: target`. */
function targets(markdown: string): string[] {
  const found: string[] = [];
  let isFenced = false;
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) isFenced = !isFenced;
    if (isFenced) continue;
    for (const match of line.matchAll(/\]\(([^)\s]+)\)/g)) found.push(match[1] ?? '');
    const reference = /^\[[^\]]+\]:\s+(\S+)/.exec(line);
    if (reference) found.push(reference[1] ?? '');
  }
  return found;
}

describe('the README as npm shows it', () => {
  it('points a link to a file of the repository at that file on GitHub', () => {
    expect(npmReadme('See [docs/cli.md](docs/cli.md#the-run-directory) and [LICENSE](LICENSE).')).toBe(
      `See [docs/cli.md](${REPO_FILES}docs/cli.md#the-run-directory) and [LICENSE](${REPO_FILES}LICENSE).`,
    );
  });

  it('points a reference definition to a file of the repository at that file on GitHub', () => {
    expect(npmReadme('[tour]: docs/launch/tour.mp4\n')).toBe(`[tour]: ${REPO_FILES}docs/launch/tour.mp4\n`);
  });

  it('leaves a web address, an anchor of the page and a mail address as they are', () => {
    const text = '[a](https://example.com/x) [b](#install) [c](mailto:someone@example.com)\n[d]: https://example.com/y\n';
    expect(npmReadme(text)).toBe(text);
  });

  it('leaves a code fence as it is', () => {
    const text = 'before\n```md\n[x](docs/a.md)\n[y]: docs/b.md\n```\nafter\n';
    expect(npmReadme(text)).toBe(text);
  });

  it('changes nothing but link targets', () => {
    const text = 'A line with (brackets) and [square] ones.\n\n| a | b |\n|---|---|\n| plain | 1 |\n\n![alt][report]\n';
    expect(npmReadme(text)).toBe(text);
  });

  it('leaves no link of the real README relative', async () => {
    const readme = await readFile(join(root, 'README.md'), 'utf8');
    const relative = targets(npmReadme(readme)).filter((target) => !/^(https:\/\/|#)/.test(target));
    expect(targets(readme).some((target) => target.startsWith('docs/'))).toBe(true);
    expect(relative).toEqual([]);
  });
});
