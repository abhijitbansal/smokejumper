import { execFileSync } from 'node:child_process';
import { realpathSync, renameSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildImportGraph, type ImportGraph } from '../src/index';
import {
  commitAll,
  copyTree,
  initRepo,
  makeTempDir,
  removeFile,
  removeTempDirs,
  scrubGitEnv,
  writeFile,
  writeFiles,
} from './helpers';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'next-app');

beforeAll(() => scrubGitEnv());
afterAll(() => removeTempDirs());

/** importersOf with project-relative input and output, for readable expectations. */
function importers(graph: ImportGraph, root: string, rel: string): string[] {
  return graph.importersOf(join(root, rel)).map((abs) => abs.slice(root.length + 1).split('\\').join('/'));
}

function fixtureCopy(): string {
  const dir = join(makeTempDir('sj-graph-'), 'app');
  copyTree(FIXTURE, dir);
  return dir;
}

describe('buildImportGraph on the next-app fixture', () => {
  let graph: ImportGraph;
  beforeAll(() => {
    graph = buildImportGraph(FIXTURE);
  });

  it('follows relative imports', () => {
    expect(importers(graph, FIXTURE, 'components/ProductCard.tsx')).toEqual([
      'app/(shop)/products/[id]/page.tsx', // '../../../../components/ProductCard'
      'app/(shop)/products/page.tsx', // '@/components/ProductCard'
      'components/ProductCard.test.tsx', // './ProductCard'
    ]);
  });

  it('resolves the @/ alias from tsconfig paths', () => {
    expect(importers(graph, FIXTURE, 'lib/format.ts')).toEqual([
      'app/(shop)/cart/page.tsx',
      'app/(shop)/products/[id]/page.tsx',
      'app/(shop)/products/page.tsx',
      'lib/index.ts',
    ]);
    expect(importers(graph, FIXTURE, 'components/Header.tsx')).toEqual(['app/layout.tsx']);
  });

  it('follows export * from, and a directory import of a barrel', () => {
    expect(importers(graph, FIXTURE, 'lib/index.ts')).toEqual(['app/page.tsx']); // '@/lib'
  });

  it('follows a dynamic import()', () => {
    expect(importers(graph, FIXTURE, 'components/Map.tsx')).toEqual(['app/about/page.tsx']);
  });

  it('follows CSS imports: a CSS module, global CSS, and CSS through the alias', () => {
    expect(importers(graph, FIXTURE, 'components/ProductCard.module.css')).toEqual(['components/ProductCard.tsx']);
    expect(importers(graph, FIXTURE, 'app/globals.css')).toEqual(['app/layout.tsx']);
    expect(importers(graph, FIXTURE, 'components/Header.module.css')).toEqual(['components/Header.tsx']);
  });

  it('follows a JSON import', () => {
    expect(importers(graph, FIXTURE, 'lib/products.json')).toEqual(['lib/catalog.ts']);
  });

  it('follows require() in a .js file, and a TS import of a .js file', () => {
    expect(importers(graph, FIXTURE, 'lib/tax.js')).toEqual(['lib/legacy.js']);
    expect(importers(graph, FIXTURE, 'lib/legacy.js')).toEqual(['app/(shop)/cart/page.tsx']);
  });

  it('lists code files only, as absolute paths', () => {
    const rel = graph.files.map((f) => f.slice(FIXTURE.length + 1));
    expect(rel).toContain('middleware.ts');
    expect(rel).toContain('lib/legacy.js');
    expect(rel).toContain('app/(shop)/products/[id]/page.tsx');
    expect(rel.filter((f) => !/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(f))).toEqual([]);
    expect(graph.files.every((f) => f.startsWith(FIXTURE))).toBe(true);
  });

  it('has() knows code files and imported assets, not external packages or unimported files', () => {
    expect(graph.has(join(FIXTURE, 'lib/format.ts'))).toBe(true);
    expect(graph.has(join(FIXTURE, 'components/ProductCard.module.css'))).toBe(true);
    expect(graph.has(join(FIXTURE, 'README.md'))).toBe(false);
    expect(graph.has(join(FIXTURE, 'node_modules/next/link.js'))).toBe(false);
    expect(graph.importersOf(join(FIXTURE, 'README.md'))).toEqual([]);
  });
});

describe('buildImportGraph resolution details', () => {
  it('captures import(), require() and template-literal specifiers', () => {
    const root = makeTempDir('sj-graph-js-');
    writeFiles(root, {
      'a.ts': "const x = await import('./x');\nconst y = require('./y');\nconst z = await import(`./z.mjs`);\nexport { x, y, z };\n",
      'x.ts': 'export const x = 1;\n',
      'y.js': 'module.exports = 2;\n',
      'z.mjs': 'export default 1;\n',
    });
    const graph = buildImportGraph(root);
    expect(importers(graph, root, 'x.ts')).toEqual(['a.ts']);
    expect(importers(graph, root, 'y.js')).toEqual(['a.ts']);
    expect(importers(graph, root, 'z.mjs')).toEqual(['a.ts']);
  });

  it('leaves external packages out, even when node_modules holds them', () => {
    const root = fixtureCopy();
    writeFiles(root, {
      'node_modules/next/package.json': '{ "name": "next", "version": "16.4.6", "main": "index.js" }\n',
      'node_modules/next/index.js': 'module.exports = {};\n',
      'node_modules/next/link.js': "module.exports = require('./index');\n",
      'node_modules/next/server.js': 'module.exports = {};\n',
    });
    const graph = buildImportGraph(root);
    expect(graph.files.some((f) => f.includes('node_modules'))).toBe(false);
    // TypeScript reports external modules by their real path (/private/var/... on macOS), so check both forms.
    const link = join(root, 'node_modules/next/link.js');
    for (const file of [link, realpathSync(link)]) {
      expect(graph.has(file)).toBe(false);
      expect(graph.importersOf(file)).toEqual([]);
    }
    expect(importers(graph, root, 'lib/format.ts')).toHaveLength(4);
  });

  it('walks the directory outside git, skipping node_modules, .next, dist and .git', () => {
    const root = fixtureCopy();
    expect(() => execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' })).toThrow();
    writeFiles(root, {
      'node_modules/pkg/index.ts': "import '../../lib/format';\n",
      '.next/server/page.js': "require('../../lib/format');\n",
      'dist/out.js': "import '../lib/format';\n",
      '.git/hooks/x.js': "import '../../lib/format';\n",
    });
    const graph = buildImportGraph(root);
    const rel = graph.files.map((f) => f.slice(root.length + 1));
    expect(rel.filter((f) => /^(node_modules|\.next|dist|\.git)\//.test(f))).toEqual([]);
    expect(importers(graph, root, 'lib/format.ts')).toEqual([
      'app/(shop)/cart/page.tsx',
      'app/(shop)/products/[id]/page.tsx',
      'app/(shop)/products/page.tsx',
      'lib/index.ts',
    ]);
  });

  it('lists tracked and untracked files in a git repo, and skips ignored ones', () => {
    const root = fixtureCopy();
    initRepo(root);
    writeFile(root, '.gitignore', 'node_modules/\ngenerated/\n');
    commitAll(root, 'base');
    writeFile(root, 'lib/untracked.ts', "import { formatPrice } from './format';\nexport const p = formatPrice(1);\n");
    writeFile(root, 'generated/ignored.ts', "import '../lib/format';\n");
    removeFile(root, 'lib/tax.js'); // deleted in the working tree, still in the index
    const graph = buildImportGraph(root);
    const rel = graph.files.map((f) => f.slice(root.length + 1));
    expect(rel).toContain('lib/untracked.ts');
    expect(rel).not.toContain('generated/ignored.ts');
    expect(rel).not.toContain('lib/tax.js');
    expect(importers(graph, root, 'lib/format.ts')).toContain('lib/untracked.ts');
    expect(importers(graph, root, 'lib/format.ts')).not.toContain('generated/ignored.ts');
  });

  it('only lists files under the project root when it is a subdirectory of the repo', () => {
    const repo = makeTempDir('sj-graph-mono-');
    copyTree(FIXTURE, join(repo, 'apps/web'));
    writeFile(repo, 'packages/ui/Button.tsx', "import '../../apps/web/lib/format';\n");
    initRepo(repo);
    commitAll(repo, 'base');
    const root = join(repo, 'apps/web');
    const graph = buildImportGraph(root);
    expect(graph.files.every((f) => f.startsWith(root + sep))).toBe(true);
    expect(importers(graph, root, 'lib/format.ts')).toHaveLength(4);
  });

  it('uses default options without a tsconfig: relative imports resolve, the alias does not', () => {
    const root = fixtureCopy();
    removeFile(root, 'tsconfig.json');
    const graph = buildImportGraph(root);
    expect(importers(graph, root, 'lib/format.ts')).toEqual(['lib/index.ts']);
    expect(importers(graph, root, 'components/ProductCard.tsx')).toEqual([
      'app/(shop)/products/[id]/page.tsx',
      'components/ProductCard.test.tsx',
    ]);
    expect(importers(graph, root, 'lib/tax.js')).toEqual(['lib/legacy.js']); // allowJs on by default
  });

  it('reads paths from jsconfig.json when there is no tsconfig.json', () => {
    const root = fixtureCopy();
    renameSync(join(root, 'tsconfig.json'), join(root, 'jsconfig.json'));
    const graph = buildImportGraph(root);
    expect(importers(graph, root, 'lib/format.ts')).toHaveLength(4);
  });

  it('resolves JS files even when the tsconfig turns allowJs off', () => {
    const root = makeTempDir('sj-graph-nojs-');
    writeFiles(root, {
      'tsconfig.json': '{ "compilerOptions": { "allowJs": false, "moduleResolution": "bundler" } }\n',
      'page.tsx': "import { a } from './util';\nexport default a;\n",
      'util.js': 'export const a = 1;\n',
    });
    expect(importers(buildImportGraph(root), root, 'util.js')).toEqual(['page.tsx']);
  });

  it('resolves asset specifiers through paths patterns, baseUrl-free, and ignores ?query suffixes', () => {
    const root = makeTempDir('sj-graph-assets-');
    writeFiles(root, {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          moduleResolution: 'bundler',
          paths: { '@styles/*': ['./src/styles/*'], '@/*': ['./src/*'], '@data': ['./src/data/main.json'] },
        },
      }),
      'src/styles/theme.scss': '$c: red;\n',
      'src/assets/logo.svg': '<svg/>\n',
      'src/data/main.json': '{}\n',
      'src/app/page.tsx': [
        "import '@styles/theme.scss';",
        "import logo from '../assets/logo.svg?url';",
        "import data from '@data';",
        "import missing from './missing.png';",
        "import ext from 'some-package/dist/style.css';",
        'export { logo, data, missing, ext };',
        '',
      ].join('\n'),
    });
    const graph = buildImportGraph(root);
    expect(importers(graph, root, 'src/styles/theme.scss')).toEqual(['src/app/page.tsx']);
    expect(importers(graph, root, 'src/assets/logo.svg')).toEqual(['src/app/page.tsx']);
    expect(importers(graph, root, 'src/data/main.json')).toEqual(['src/app/page.tsx']);
    expect(graph.has(join(root, 'src/app/missing.png'))).toBe(false);
  });

  it('does not crash on a tsconfig that is not valid JSON', () => {
    const root = makeTempDir('sj-graph-badcfg-');
    writeFiles(root, {
      'tsconfig.json': '{ "compilerOptions": { ',
      'a.ts': "import './b';\n",
      'b.ts': 'export {};\n',
    });
    expect(importers(buildImportGraph(root), root, 'b.ts')).toEqual(['a.ts']);
  });
});
