import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { computeImpact } from '../src/index';
import { commitAll, git, initRepo, makeTempDir, removeTempDirs, scrubGitEnv, writeFile, writeFiles } from './helpers';

const SPECS_DIR = 'smokejumper/specs';
const CACHE_DIR = '.smokejumper/cache';

/** One approved spec for `/` whose `sources` glob names every file under site/. */
const HOME_SPEC_TEXT = '---\nroute: /\npurpose: The home page.\nsources:\n  - "site/**"\nstatus: approved\n---\n';
const homeSpec = (root: string): Spec => parseSpec(HOME_SPEC_TEXT, join(root, SPECS_DIR, 'home.md'), root).spec;

/** The warning for a runsDir that would swallow the project, the specs folder or the cache folder. */
const unusableRunsDirWarning = (runsDir: string) =>
  `runsDir "${runsDir}" contains the project root, the specs folder or the cache folder, so it is not used to ignore runs`;

beforeAll(() => scrubGitEnv());
afterAll(() => removeTempDirs());

describe('computeImpact with a custom runsDir', () => {
  let repo: string;
  let spec: Spec;

  beforeAll(() => {
    repo = makeTempDir('sj-runsdir-');
    writeFiles(repo, { 'site/index.html': '<h1>home</h1>\n', 'package.json': '{"name":"site"}\n' });
    initRepo(repo);
    commitAll(repo, 'base');
    git(repo, 'tag', 'base');
    spec = homeSpec(repo);
  });

  // `qa-runs/` is not gitignored here: its untracked files are what a previous run left behind.
  beforeEach(() => {
    git(repo, 'checkout', '-q', '-f', '-B', 'work', 'base');
    git(repo, 'clean', '-fdq');
    writeFiles(repo, { 'qa-runs/20261205-100000-ab12/report.json': '{}\n', 'qa-runs/latest.txt': '20261205-100000-ab12\n' });
  });

  const options = { base: 'base', framework: 'generic', specsDir: SPECS_DIR, cacheDir: CACHE_DIR };

  it('ignores the files a previous run left in a custom runsDir', async () => {
    const result = await computeImpact({ ...options, projectRoot: repo, specs: [spec], runsDir: 'qa-runs' });
    expect(result.escalated).toBe(false);
    expect(result.escalations).toEqual([]);
    expect(result.affected).toEqual([]);
    expect(result.ignoredFiles).toEqual(['qa-runs/20261205-100000-ab12/report.json', 'qa-runs/latest.txt']);
    expect(result.warnings).toEqual([]);
  });

  it('still selects a spec for a real change made next to the runs (positive control)', async () => {
    writeFile(repo, 'site/index.html', '<h1>home v2</h1>\n');
    const result = await computeImpact({ ...options, projectRoot: repo, specs: [spec], runsDir: 'qa-runs' });
    expect(result).toMatchObject({ affected: ['home'], escalated: false, reason: { home: ['site/index.html'] } });
  });

  it('ignores an untracked .smokejumper/routes.txt, and still escalates on another untracked file next to it (control)', async () => {
    writeFiles(repo, { '.smokejumper/routes.txt': '/a\n' });
    const quiet = await computeImpact({ ...options, projectRoot: repo, specs: [spec], runsDir: 'qa-runs' });
    expect([quiet.escalated, quiet.ignoredFiles.includes('.smokejumper/routes.txt')]).toEqual([false, true]);
    writeFiles(repo, { '.smokejumper/other.txt': 'x\n' });
    expect((await computeImpact({ ...options, projectRoot: repo, specs: [spec], runsDir: 'qa-runs' })).escalated).toBe(true);
  });

  it('escalates on those files when no runsDir is given (control: the default dir is the only built-in ignore)', async () => {
    const result = await computeImpact({ ...options, projectRoot: repo, specs: [spec] });
    expect(result.escalated).toBe(true);
    expect(result.escalations.map((e) => [e.file, e.rule])).toEqual([
      ['qa-runs/20261205-100000-ab12/report.json', 'unmapped'],
      ['qa-runs/latest.txt', 'unmapped'],
    ]);
  });

  it('does not treat a sibling directory with the same prefix as the runsDir', async () => {
    writeFile(repo, 'qa-runs-old/report.json', '{}\n');
    const result = await computeImpact({ ...options, projectRoot: repo, specs: [spec], runsDir: 'qa-runs' });
    expect(result.escalations.map((e) => e.file)).toEqual(['qa-runs-old/report.json']);
  });

  it('takes an absolute runsDir inside the project the same way', async () => {
    const result = await computeImpact({ ...options, projectRoot: repo, specs: [spec], runsDir: join(repo, 'qa-runs') });
    expect(result.escalated).toBe(false);
    expect(result.affected).toEqual([]);
  });

  it('does not use a runsDir that is the project root: it warns and the run files escalate like any other file', async () => {
    const result = await computeImpact({ ...options, projectRoot: repo, specs: [spec], runsDir: '.' });
    expect(result.warnings).toContain(unusableRunsDirWarning('.'));
    expect(result.escalations.map((e) => [e.file, e.rule])).toEqual([
      ['qa-runs/20261205-100000-ab12/report.json', 'unmapped'],
      ['qa-runs/latest.txt', 'unmapped'],
    ]);
  });

  it('does not use a runsDir that holds the cache folder: a changed cache file still selects its spec', async () => {
    git(repo, 'clean', '-fdq'); // drop the previous run's files so only the cache file changed
    writeFile(repo, `${CACHE_DIR}/home.json`, '{}\n');
    const result = await computeImpact({ ...options, projectRoot: repo, specs: [spec], runsDir: '.smokejumper' });
    expect(result.warnings).toEqual([unusableRunsDirWarning('.smokejumper')]);
    expect(result).toMatchObject({ affected: ['home'], escalated: false, ignoredFiles: [], reason: { home: [`${CACHE_DIR}/home.json`] } });
  });
});

describe('computeImpact in a monorepo: runsDir outside the project and untracked files', () => {
  let mono: string;
  let web: string;
  let spec: Spec;

  beforeAll(() => {
    mono = makeTempDir('sj-runsdir-mono-');
    web = join(mono, 'apps/web');
    writeFiles(mono, {
      'apps/web/site/index.html': '<h1>home</h1>\n',
      'apps/web/package.json': '{"name":"web"}\n',
      'packages/ui/Button.tsx': 'export const Button = () => null;\n',
    });
    initRepo(mono);
    commitAll(mono, 'base');
    git(mono, 'tag', 'base');
    spec = homeSpec(web);
  });

  beforeEach(() => {
    git(mono, 'checkout', '-q', '-f', '-B', 'work', 'base');
    git(mono, 'clean', '-fdq');
  });

  const run = (extra: { runsDir?: string; workingTree?: boolean } = {}) =>
    computeImpact({ projectRoot: web, base: 'base', framework: 'generic', specs: [spec], specsDir: SPECS_DIR, cacheDir: CACHE_DIR, ...extra });

  it('ignores a committed change under a runsDir outside the project root', async () => {
    writeFile(mono, 'qa-runs/old/report.json', '{}\n');
    commitAll(mono, 'runs checked in');
    const result = await run({ runsDir: '../../qa-runs' });
    expect(result.escalated).toBe(false);
    expect(result.ignoredFiles).toEqual(['../../qa-runs/old/report.json']);
  });

  it('escalates that same committed change when the runsDir is not told (control)', async () => {
    writeFile(mono, 'qa-runs/old/report.json', '{}\n');
    commitAll(mono, 'runs checked in');
    const result = await run();
    expect(result.escalations).toEqual([{ file: '../../qa-runs/old/report.json', rule: 'unmapped', detail: 'outside the project root' }]);
  });

  it('does not list an untracked file outside the project root', async () => {
    writeFile(mono, 'packages/ui/Draft.tsx', 'export const Draft = () => null;\n');
    const result = await run();
    expect(result.changedFiles).toEqual([]);
    expect(result.escalated).toBe(false);
    expect(result.affected).toEqual([]);
  });

  it('lists an untracked file inside the project root with its repository-relative path', async () => {
    writeFile(mono, 'apps/web/site/new.html', '<h1>new</h1>\n');
    const result = await run();
    expect(result.changedFiles).toEqual([{ path: 'apps/web/site/new.html', status: 'A' }]);
    expect(result).toMatchObject({ affected: ['home'], escalated: false, reason: { home: ['site/new.html'] } });
  });

  it('still escalates a tracked change outside the project root (control)', async () => {
    writeFile(mono, 'packages/ui/Button.tsx', 'export const Button = () => 1;\n');
    const result = await run();
    expect(result.escalations).toEqual([{ file: '../../packages/ui/Button.tsx', rule: 'unmapped', detail: 'outside the project root' }]);
  });

  it('does not use a runsDir of ".." (it holds the project root): a committed change outside the project still escalates', async () => {
    writeFile(mono, 'packages/ui/Button.tsx', 'export const Button = () => 1;\n');
    commitAll(mono, 'change the shared package');
    const result = await run({ runsDir: '..' });
    expect(result.escalations).toEqual([{ file: '../../packages/ui/Button.tsx', rule: 'unmapped', detail: 'outside the project root' }]);
    expect(result.warnings.filter((w) => w.startsWith('runsDir'))).toEqual([unusableRunsDirWarning('..')]);
  });

  it('does not use a runsDir that holds the specs folder: a changed spec file still selects its spec', async () => {
    writeFile(web, `${SPECS_DIR}/home.md`, HOME_SPEC_TEXT);
    commitAll(mono, 'add the home spec');
    writeFile(web, `${SPECS_DIR}/home.md`, `${HOME_SPEC_TEXT}\nA changed line.\n`);
    const result = await run({ runsDir: 'smokejumper' });
    expect(result).toMatchObject({ affected: ['home'], escalated: false, ignoredFiles: [] });
    expect(result.warnings).toEqual([unusableRunsDirWarning('smokejumper')]);
  });
});
