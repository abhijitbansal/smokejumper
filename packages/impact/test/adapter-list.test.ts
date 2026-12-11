import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FRAMEWORKS, FRAMEWORKS_WITH_ADAPTER } from '@smokejumper/spec';
import { computeImpact } from '../src/index';
import { commitAll, initRepo, makeTempDir, removeTempDirs, scrubGitEnv, writeFiles } from './helpers';

/**
 * The spec package lists the frameworks that have an impact adapter (its config warning reads the
 * list); impact picks the adapter. Both warn "no dedicated adapter" for the same frameworks, so the
 * two cannot drift: removing an entry on either side fails a row below.
 */
describe('the adapter list in @smokejumper/spec matches the adapters impact has', () => {
  let repo: string;

  beforeAll(() => {
    scrubGitEnv();
    repo = makeTempDir('sj-adapter-list-');
    writeFiles(repo, { 'package.json': '{"name":"app"}\n', 'lib/a.ts': 'export const a = 1;\n' });
    initRepo(repo);
    commitAll(repo, 'base');
  });
  afterAll(() => removeTempDirs());

  const warningsFor = async (framework: string): Promise<string[]> =>
    (await computeImpact({ projectRoot: repo, base: 'HEAD', framework, specs: [], specsDir: 'smokejumper/specs', cacheDir: '.smokejumper/cache' })).warnings;

  it('lists exactly nextjs-app, generic, astro and vite', () => {
    expect([...FRAMEWORKS_WITH_ADAPTER].sort()).toEqual(['astro', 'generic', 'nextjs-app', 'vite']);
  });

  it.each(FRAMEWORKS.map((framework) => [framework, !FRAMEWORKS_WITH_ADAPTER.includes(framework)] as const))(
    'framework %s: impact warns "no dedicated adapter" is %s',
    async (framework, fallsBackToGeneric) => {
      const warnings = await warningsFor(framework);
      expect(warnings.some((w) => w.includes('has no dedicated adapter'))).toBe(fallsBackToGeneric);
    },
  );
});
