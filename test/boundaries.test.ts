import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkBoundaries, collectWorkspace, scanImports } from './boundaries';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('package boundaries', () => {
  it('the real workspace respects the library graph', () => {
    const packages = collectWorkspace(root);
    const names = packages.map((p) => p.name);
    for (const n of ['spec', 'core', 'checks', 'ai', 'impact', 'report']) expect(names).toContain(`@smokejumper/${n}`);
    expect(names).toContain('smokejumper');
    expect(checkBoundaries(packages)).toEqual([]);
  });

  it('fails when checks imports ai', () => {
    const violations = checkBoundaries([
      { name: '@smokejumper/checks', deps: ['@smokejumper/core', '@smokejumper/ai'], imports: ['@smokejumper/ai'] },
      { name: '@smokejumper/ai', deps: [], imports: [] },
      { name: '@smokejumper/core', deps: [], imports: [] },
    ]);
    expect(violations.join('\n')).toContain('@smokejumper/checks must not import @smokejumper/ai');
    expect(violations.join('\n')).toContain('@smokejumper/checks must not depend on @smokejumper/ai');
  });

  it('fails on an import of a workspace package that is not declared', () => {
    const violations = checkBoundaries([
      { name: '@smokejumper/report', deps: [], imports: ['@smokejumper/core'] },
      { name: '@smokejumper/core', deps: [], imports: [] },
    ]);
    expect(violations).toEqual([
      '@smokejumper/report imports @smokejumper/core without declaring it as a dependency',
    ]);
  });

  it('fails on a package outside the allowed graph', () => {
    expect(checkBoundaries([{ name: '@smokejumper/mystery', deps: [], imports: [] }])).toHaveLength(1);
  });

  it.each(['buggy-shop', 'held-out-vite'])('allows the fixture %s to use only smokejumper', (fixture) => {
    expect(
      checkBoundaries([
        { name: fixture, deps: ['smokejumper'], imports: ['smokejumper'] },
        { name: 'smokejumper', deps: [], imports: [] },
      ]),
    ).toEqual([]);
    expect(
      checkBoundaries([
        { name: fixture, deps: ['smokejumper', '@smokejumper/core'], imports: ['@smokejumper/core'] },
        { name: 'smokejumper', deps: [], imports: [] },
        { name: '@smokejumper/core', deps: [], imports: [] },
      ]).length,
    ).toBeGreaterThan(0);
  });

  it('scanImports finds static, dynamic and subpath imports', () => {
    const src = `import a from '@smokejumper/core';\nexport { b } from "@smokejumper/spec";\nconst c = await import('@smokejumper/ai');\nimport { defineConfig } from 'smokejumper';`;
    expect(scanImports(src).sort()).toEqual(['@smokejumper/ai', '@smokejumper/core', '@smokejumper/spec', 'smokejumper']);
  });
});
