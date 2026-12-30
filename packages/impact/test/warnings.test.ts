import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { computeImpact } from '../src/index';
import { commitAll, git, initRepo, makeTempDir, removeTempDirs, scrubGitEnv, writeFile, writeFiles } from './helpers';

const SPECS_DIR = 'smokejumper/specs';
const CACHE_DIR = '.smokejumper/cache';

beforeAll(() => scrubGitEnv());
afterAll(() => removeTempDirs());

describe('computeImpact with a tsconfig that does not parse', () => {
  let repo: string;
  let spec: Spec;

  beforeAll(() => {
    repo = makeTempDir('sj-warnings-');
    writeFiles(repo, {
      'tsconfig.json': '{ "compilerOptions": { "paths": ',
      'package.json': '{"name":"app"}\n',
      'lib/a.ts': 'export const a = 1;\n',
      'lib/b.ts': 'export const b = 2;\n',
    });
    initRepo(repo);
    commitAll(repo, 'base');
    git(repo, 'tag', 'base');
    spec = parseSpec('---\nroute: /\npurpose: The home page.\nstatus: approved\n---\n', join(repo, SPECS_DIR, 'home.md'), repo).spec;
  });

  beforeEach(() => {
    git(repo, 'checkout', '-q', '-f', '-B', 'work', 'base');
    git(repo, 'clean', '-fdq');
  });

  const run = () =>
    computeImpact({ projectRoot: repo, base: 'base', framework: 'nextjs-app', specs: [spec], specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
  const tsconfigWarnings = (warnings: string[]) => warnings.filter((w) => w.startsWith('tsconfig unreadable'));

  const ignoreWarnings = async (ignore: string[]) =>
    (await computeImpact({ projectRoot: repo, base: 'base', framework: 'nextjs-app', specs: [spec], specsDir: SPECS_DIR, cacheDir: CACHE_DIR, ignore })).warnings.filter((w) => w.startsWith('impact.ignore'));

  it('says of an ignore entry that starts with "!(" that it ignores everything else', async () => {
    expect(await ignoreWarnings(['!(shop)/**'])).toEqual([
      'impact.ignore: "!(shop)/**" is a pattern for everything but what stands in the brackets, so it ignores nearly every file; to take back a folder named in brackets, write "!\\\\(shop)/**"',
    ]);
  });

  it('suggests a line that YAML reads as the folder with one backslash before its bracket', async () => {
    const [warning = ''] = await ignoreWarnings(['!(shop)/**']);
    const suggested = warning.slice(warning.indexOf('write ') + 'write '.length);
    const read = parseSpec(`---\nroute: /\npurpose: ${suggested}\nstatus: approved\n---\n`, join(repo, SPECS_DIR, 'yaml.md'), repo).spec;
    expect(read.frontmatter.purpose).toBe(String.raw`!\(shop)/**`);
  });

  it('says nothing of an entry that takes another one back (control)', async () => {
    expect(await ignoreWarnings(['lib/**', '!lib/a.ts', '!\\(shop)/**', 'app/!(shop)/**'])).toEqual([]);
  });

  it('escalates every changed file but names the unreadable tsconfig in one warning', async () => {
    writeFile(repo, 'lib/a.ts', 'export const a = 10;\n');
    writeFile(repo, 'lib/b.ts', 'export const b = 20;\n');
    const result = await run();
    expect(result.escalations.map((e) => [e.file, e.rule])).toEqual([
      ['lib/a.ts', 'tsconfig-unreadable'],
      ['lib/b.ts', 'tsconfig-unreadable'],
    ]);
    expect(tsconfigWarnings(result.warnings)).toHaveLength(1);
  });

  it('still warns once when a single file changed (control)', async () => {
    writeFile(repo, 'lib/a.ts', 'export const a = 10;\n');
    const result = await run();
    expect(result.escalations.map((e) => e.file)).toEqual(['lib/a.ts']);
    expect(tsconfigWarnings(result.warnings)).toHaveLength(1);
  });
});
