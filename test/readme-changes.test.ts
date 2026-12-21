import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_FILES } from '../scripts/npm-readme';
import { root } from './helpers/cli-docs';
import { changelogVersions, releaseBlocks, withoutChanges } from './helpers/readme-changes';

const SAMPLE = [
  '# tool',
  '',
  '## What changed',
  '',
  'All of it: [CHANGELOG](x).',
  '',
  '### 1.1.0',
  '',
  '- New: a thing.',
  '- Fixed: another.',
  '',
  '### 1.0.0',
  '',
  '- First release.',
  '',
  '## Docs',
  '',
  '### 9.9.9',
].join('\n');

describe('reading the releases of a README and of a CHANGELOG', () => {
  it('reads each version block of "What changed" in order, up to the next section', () => {
    expect(releaseBlocks(SAMPLE)).toEqual([
      { version: '1.1.0', lines: ['- New: a thing.', '- Fixed: another.'] },
      { version: '1.0.0', lines: ['- First release.'] },
    ]);
  });

  it('reads no block from a README with no "What changed" section', () => {
    expect(releaseBlocks('# tool\n\n### 1.0.0\n\n- x\n')).toEqual([]);
  });

  it('leaves the "What changed" section, and only it, out of the overview', () => {
    expect(withoutChanges(SAMPLE)).toEqual(['# tool', '', '## Docs', '', '### 9.9.9']);
  });

  it('reads the version headings of a CHANGELOG, not its other headings, also with CRLF line ends', () => {
    const changelog = '# tool\r\n\r\n## 1.1.0\r\n\r\n### Minor Changes\r\n\r\n- ## 3.0.0 in a line\r\n\r\n## 1.0.0\r\n';
    expect(changelogVersions(changelog)).toEqual(['1.1.0', '1.0.0']);
  });
});

/** The longest a release block may be: the owner asks for about 12 short lines for the newest one. */
const BLOCK_LINES = 12;

describe('what README.md says each release changed', () => {
  const read = (file: string): string => readFileSync(join(root, file), 'utf8');
  const blocks = releaseBlocks(read('README.md'));
  const version = (JSON.parse(read('packages/cli/package.json')) as { version: string }).version;

  it('puts the version of the package first', () => {
    expect(blocks[0]?.version).toBe(version);
  });

  it('has a block for every version of packages/cli/CHANGELOG.md, newest first', () => {
    const released = changelogVersions(read('packages/cli/CHANGELOG.md'));
    expect(released).toContain('0.1.0');
    expect(blocks.map((block) => block.version)).toEqual(released);
  });

  it(`keeps each block to at most ${BLOCK_LINES} lines of text, and none empty`, () => {
    const sizes = blocks.map((block) => [block.version, block.lines.length] as const);
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes.filter(([, lines]) => lines === 0 || lines > BLOCK_LINES)).toEqual([]);
  });

  it('links to the full CHANGELOG by an address that works on the npm page', () => {
    expect(read('README.md')).toContain(`(${REPO_FILES}packages/cli/CHANGELOG.md)`);
  });
});
