import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkBoundaries, collectWorkspace, scanImports } from './boundaries';
import { makeTempDir } from './helpers/tmp.ts';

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

  describe('a fixture that imports a library from a file the scan must read', () => {
    async function workspaceWith(importer: string): Promise<string> {
      const dir = await makeTempDir('sj-boundaries-');
      const files: Record<string, string> = {
        'packages/core/package.json': JSON.stringify({ name: '@smokejumper/core' }),
        'fixtures/held-out-vite/package.json': JSON.stringify({ name: 'held-out-vite', dependencies: { smokejumper: '1.0.0' } }),
        [`fixtures/held-out-vite/${importer}`]: "import x from '@smokejumper/core';\n",
      };
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), content);
      }
      return dir;
    }

    it.each(['src/App.jsx', 'src/lib/util.cjs', 'vite.config.js', 'vite.config.ts', 'next.config.ts'])('reports an import in %s as a violation', async (importer) => {
      const packages = collectWorkspace(await workspaceWith(importer));
      expect(packages.find((p) => p.name === 'held-out-vite')?.imports).toContain('@smokejumper/core');
      expect(checkBoundaries(packages)).toContain('held-out-vite must not import @smokejumper/core');
    });

    it('finds no violation in a fixture that imports nothing from the workspace (positive control)', async () => {
      const dir = await workspaceWith('src/App.jsx');
      writeFileSync(join(dir, 'fixtures/held-out-vite/src/App.jsx'), "import React from 'react';\n");
      expect(checkBoundaries(collectWorkspace(dir))).toEqual([]);
    });
  });

  it('scanImports finds static, dynamic and subpath imports', () => {
    const src = `import a from '@smokejumper/core';\nexport { b } from "@smokejumper/spec";\nconst c = await import('@smokejumper/ai');\nimport { defineConfig } from 'smokejumper';`;
    expect(scanImports(src).sort()).toEqual(['@smokejumper/ai', '@smokejumper/core', '@smokejumper/spec', 'smokejumper']);
  });
});
