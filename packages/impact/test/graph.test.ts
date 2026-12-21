import { execFileSync } from 'node:child_process';
import { realpathSync, renameSync, symlinkSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createImportGraph } from '../src/graph';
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

  /** A workspace package inside the project, linked into node_modules the way a package manager does. */
  function workspaceRepo(root: string): void {
    writeFiles(root, {
      'packages/ui/package.json': '{ "name": "@acme/ui", "version": "1.0.0", "main": "src/index.ts" }\n',
      'packages/ui/src/index.ts': 'export const ui = 1;\n',
      'app/page.ts': "import { ui } from '@acme/ui';\nexport { ui };\n",
      'node_modules/@acme/.keep': '',
    });
    symlinkSync(join(root, 'packages/ui'), join(root, 'node_modules/@acme/ui'), 'junction');
  }

  it('follows a workspace package that node_modules links to a folder inside the project', () => {
    const root = realpathSync(makeTempDir('sj-graph-workspace-'));
    workspaceRepo(root);
    const graph = buildImportGraph(root);
    expect(graph.importersOf(join(root, 'packages/ui/src/index.ts'))).toEqual([join(root, 'app/page.ts')]);
    expect(graph.has(join(root, 'packages/ui/src/index.ts'))).toBe(true);
  });

  it('keys a linked workspace package under the project root as given, also when that root is itself a symlink', () => {
    const real = realpathSync(makeTempDir('sj-graph-workspace-real-'));
    workspaceRepo(real);
    const link = join(realpathSync(makeTempDir('sj-graph-workspace-link-')), 'project');
    symlinkSync(real, link, 'junction');
    const graph = buildImportGraph(link);
    expect(graph.importersOf(join(link, 'packages/ui/src/index.ts'))).toEqual([join(link, 'app/page.ts')]);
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

describe('buildImportGraph edges the walker used to lose (Task 3.1)', () => {
  // A case-sensitive file system resolves './header' to nothing, which is correct; there is nothing to test there.
  // This is the end-to-end guard on a real case-insensitive file system; the keying itself is pinned on every OS below.
  it.skipIf(ts.sys.useCaseSensitiveFileNames)('treats ./Header and ./header as one file on a case-insensitive file system', () => {
    const root = makeTempDir('sj-graph-case-');
    writeFiles(root, {
      'components/Header.tsx': 'export const Header = 1;\n',
      'a.tsx': "import { Header } from './components/Header';\nexport { Header };\n",
      'b.tsx': "import { Header } from './components/header';\nexport { Header };\n",
    });
    const graph = buildImportGraph(root);
    expect(importers(graph, root, 'components/Header.tsx')).toEqual(['a.tsx', 'b.tsx']);
    expect(graph.has(join(root, 'components/header.tsx'))).toBe(true);
  });

  // Runs on every file system: the keying is a graph option, so Linux CI pins it too.
  describe('case keying through the caseSensitive option', () => {
    function headerRepo(): { root: string; files: string[] } {
      const root = makeTempDir('sj-graph-casekey-');
      const files = {
        'components/Header.tsx': 'export const Header = 1;\n',
        'app/page.tsx': "import { Header } from '../components/Header';\nexport { Header };\n",
      };
      writeFiles(root, files);
      return { root, files: Object.keys(files) };
    }

    it('folds the case of every key and lookup when file names are case-insensitive', () => {
      const { root, files } = headerRepo();
      const graph = createImportGraph(root, files, { caseSensitive: false });
      expect(graph.importersOf(join(root, 'components/HEADER.tsx'))).toEqual([join(root, 'app/page.tsx')]);
      expect(graph.has(join(root, 'components/header.tsx'))).toBe(true);
    });

    it('keeps the case when file names are case-sensitive (control)', () => {
      const { root, files } = headerRepo();
      const graph = createImportGraph(root, files, { caseSensitive: true });
      expect(graph.importersOf(join(root, 'components/HEADER.tsx'))).toEqual([]);
      expect(graph.has(join(root, 'components/header.tsx'))).toBe(false);
      expect(graph.importersOf(join(root, 'components/Header.tsx'))).toEqual([join(root, 'app/page.tsx')]);
    });
  });

  it('follows export * as ns from', () => {
    const root = makeTempDir('sj-graph-nsexport-');
    writeFiles(root, {
      'math.ts': 'export const add = 1;\n',
      'single.ts': "export * as math from './math';\n",
      'spaced.ts': "export  *  as  other  from  \"./other\";\n",
      'other.ts': 'export const o = 1;\n',
      'wild.ts': "export * from './plain';\n",
      'plain.ts': 'export const p = 1;\n',
    });
    const graph = buildImportGraph(root);
    expect(importers(graph, root, 'math.ts')).toEqual(['single.ts']);
    expect(importers(graph, root, 'other.ts')).toEqual(['spaced.ts']);
    expect(importers(graph, root, 'plain.ts')).toEqual(['wild.ts']); // positive control: plain export * already worked
  });

  it('follows export * as ns from when the namespace is a $ name or a string name', () => {
    const root = makeTempDir('sj-graph-nsexport-names-');
    writeFiles(root, {
      'lib/api.ts': 'export const api = 1;\n',
      'lib/x.ts': 'export const x = 1;\n',
      'lib/dollar.ts': "export * as $api from './api';\n",
      'lib/quoted.ts': "export * as \"x\" from './x';\n",
      'lib/single.ts': "export * as 'y' from './y';\n",
      'lib/y.ts': 'export const y = 1;\n',
      'app/page.tsx': "import * as a from '../lib/dollar';\nimport * as b from '../lib/quoted';\nimport * as c from '../lib/single';\nexport { a, b, c };\n",
    });
    const graph = buildImportGraph(root);
    expect(importers(graph, root, 'lib/api.ts')).toEqual(['lib/dollar.ts']);
    expect(importers(graph, root, 'lib/x.ts')).toEqual(['lib/quoted.ts']);
    expect(importers(graph, root, 'lib/y.ts')).toEqual(['lib/single.ts']);
    // The barrels themselves stay reachable from the page.
    expect(importers(graph, root, 'lib/dollar.ts')).toEqual(['app/page.tsx']);
  });

  it('resolves an asset through a paths alias to a file whose name holds $& or $$, which are not patterns of a replacement', () => {
    const root = makeTempDir('sj-graph-dollar-star-');
    writeFiles(root, {
      'tsconfig.json': JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', paths: { '@assets/*': ['./src/assets/*'] } } }),
      'src/assets/a$&b.svg': '<svg/>\n',
      'src/assets/c$$d.svg': '<svg/>\n',
      'page.ts': "import '@assets/a$&b.svg';\nimport '@assets/c$$d.svg';\nexport {};\n",
    });
    const graph = buildImportGraph(root);
    expect(importers(graph, root, 'src/assets/a$&b.svg')).toEqual(['page.ts']);
    expect(importers(graph, root, 'src/assets/c$$d.svg')).toEqual(['page.ts']);
  });

  describe('tsconfig references', () => {
    it('resolves paths declared in a referenced tsconfig', () => {
      const root = makeTempDir('sj-graph-refs-');
      writeFiles(root, {
        'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }),
        'tsconfig.app.json': JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', paths: { '@/*': ['./src/*'] } } }),
        'src/components/C.tsx': 'export const C = 1;\n',
        'src/page.tsx': "import { C } from '@/components/C';\nexport { C };\n",
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'src/components/C.tsx')).toEqual(['src/page.tsx']);
      expect(graph.configErrors).toEqual([]);
    });

    it('keeps each referenced config its own paths base, follows a directory reference and nested references', () => {
      const root = makeTempDir('sj-graph-refs-nested-');
      writeFiles(root, {
        'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './packages/web' }, { path: './tsconfig.node.json' }] }),
        'tsconfig.node.json': JSON.stringify({ compilerOptions: { paths: { '~tools/*': ['./tools/*'] } } }),
        'tools/build.ts': 'export const build = 1;\n',
        'vite.config.ts': "import { build } from '~tools/build';\nexport { build };\n",
        'packages/web/tsconfig.json': JSON.stringify({ files: [], references: [{ path: './tsconfig.src.json' }] }),
        'packages/web/tsconfig.src.json': JSON.stringify({ compilerOptions: { paths: { '@web/*': ['./src/*'] } } }),
        'packages/web/src/Button.tsx': 'export const Button = 1;\n',
        'packages/web/src/page.tsx': "import { Button } from '@web/Button';\nexport { Button };\n",
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'packages/web/src/Button.tsx')).toEqual(['packages/web/src/page.tsx']);
      expect(importers(graph, root, 'tools/build.ts')).toEqual(['vite.config.ts']);
    });

    it('resolves an alias that two referenced configs both declare against the config that owns the importer', () => {
      const root = makeTempDir('sj-graph-refs-shared-alias-');
      const paths = { '@/*': ['./src/*'] };
      writeFiles(root, {
        'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './web' }, { path: './admin' }] }),
        'web/tsconfig.json': JSON.stringify({ compilerOptions: { paths } }),
        'admin/tsconfig.json': JSON.stringify({ compilerOptions: { paths } }),
        'web/src/Button.tsx': 'export const Button = 1;\n',
        'admin/src/Button.tsx': 'export const Button = 2;\n',
        'web/src/page.tsx': "import { Button } from '@/Button';\nexport { Button };\n",
        'admin/src/page.tsx': "import { Button } from '@/Button';\nexport { Button };\n",
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'web/src/Button.tsx')).toEqual(['web/src/page.tsx']);
      expect(importers(graph, root, 'admin/src/Button.tsx')).toEqual(['admin/src/page.tsx']);
      expect(graph.configErrors).toEqual([]);
    });

    it('tries two referenced configs of one directory in the order the references list them', () => {
      const root = makeTempDir('sj-graph-refs-siblings-');
      writeFiles(root, {
        'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }, { path: './tsconfig.node.json' }] }),
        'tsconfig.app.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
        'tsconfig.node.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./tools/*'] } } }),
        'src/util.ts': 'export const util = 1;\n',
        'tools/util.ts': 'export const util = 2;\n',
        'app/page.ts': "import { util } from '@/util';\nexport { util };\n",
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'src/util.ts')).toEqual(['app/page.ts']);
      expect(importers(graph, root, 'tools/util.ts')).toEqual([]);
    });

    it('lets a referenced config redefine an alias the root also declares, for the files under that config only', () => {
      const root = makeTempDir('sj-graph-refs-redefined-alias-');
      writeFiles(root, {
        'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } }, references: [{ path: './web' }] }),
        'web/tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./app/*'] } } }),
        'src/Shared.tsx': 'export const Shared = 1;\n',
        'web/app/Shared.tsx': 'export const Shared = 2;\n',
        'main.tsx': "import { Shared } from '@/Shared';\nexport { Shared };\n",
        'web/app/page.tsx': "import { Shared } from '@/Shared';\nexport { Shared };\n",
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'src/Shared.tsx')).toEqual(['main.tsx']);
      expect(importers(graph, root, 'web/app/Shared.tsx')).toEqual(['web/app/page.tsx']);
    });

    it('does not let the root config read an alias of a referenced config as an external package', () => {
      const root = makeTempDir('sj-graph-refs-external-');
      writeFiles(root, {
        'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './web' }] }),
        'web/tsconfig.json': JSON.stringify({ compilerOptions: { paths: { 'lib/*': ['./src/lib/*'] } } }),
        'node_modules/lib/x.js': 'module.exports = 1;\n',
        'web/src/lib/x.ts': 'export const x = 1;\n',
        'web/src/page.ts': "import { x } from 'lib/x';\nexport { x };\n",
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'web/src/lib/x.ts')).toEqual(['web/src/page.ts']);
    });

    it('stops on a reference cycle', () => {
      const root = makeTempDir('sj-graph-refs-cycle-');
      writeFiles(root, {
        'tsconfig.json': JSON.stringify({ references: [{ path: './b.json' }] }),
        'b.json': JSON.stringify({ references: [{ path: './tsconfig.json' }], compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
        'src/x.ts': 'export const x = 1;\n',
        'y.ts': "import { x } from '@/x';\nexport { x };\n",
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'src/x.ts')).toEqual(['y.ts']);
      expect(graph.configErrors).toEqual([]);
    });

    it('reports a tsconfig that is not valid JSON as unreadable, and still resolves relative imports', () => {
      const root = makeTempDir('sj-graph-unreadable-');
      writeFiles(root, { 'tsconfig.json': '{ "compilerOptions": { ', 'a.ts': "import './b';\n", 'b.ts': 'export {};\n' });
      const graph = buildImportGraph(root);
      expect(graph.configErrors).toHaveLength(1);
      expect(graph.configErrors[0]).toMatch(/^tsconfig\.json: /);
      expect(importers(graph, root, 'b.ts')).toEqual(['a.ts']);
    });

    it('reports a referenced tsconfig that is missing or unreadable, naming it', () => {
      const root = makeTempDir('sj-graph-refs-broken-');
      writeFiles(root, {
        'tsconfig.json': JSON.stringify({ references: [{ path: './gone.json' }, { path: './broken.json' }] }),
        'broken.json': '{ "compilerOptions": ',
      });
      const errors = buildImportGraph(root).configErrors;
      expect(errors).toHaveLength(2);
      expect(errors[0]).toMatch(/^gone\.json: .*not found/);
      expect(errors[1]).toMatch(/^broken\.json: /);
    });

    it('reports an extends target that does not exist', () => {
      const root = makeTempDir('sj-graph-extends-');
      writeFiles(root, { 'tsconfig.json': JSON.stringify({ extends: './base.json' }) });
      const errors = buildImportGraph(root).configErrors;
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^tsconfig\.json: /);
    });

    it('reports nothing for a valid tsconfig with comments and no inputs, and for no tsconfig at all', () => {
      const withComments = makeTempDir('sj-graph-cfg-ok-');
      writeFiles(withComments, { 'tsconfig.json': '// a comment\n{ "compilerOptions": { "strict": true, /* inline */ }, "include": ["nothing/**"] }\n' });
      expect(buildImportGraph(withComments).configErrors).toEqual([]);
      expect(buildImportGraph(makeTempDir('sj-graph-cfg-none-')).configErrors).toEqual([]);
    });
  });

  describe('CSS module imports', () => {
    it('follows composes ... from and @import in a .module.css file', () => {
      const root = makeTempDir('sj-graph-cssmod-');
      writeFiles(root, {
        'Button.module.css': [
          '@import "./reset.css";',
          "@import url('./fonts.css');",
          '.btn { composes: base from "./base.module.css"; color: red; }',
          ".wide { composes: a b from './shared.module.css'; }",
          '.glob { composes: reset from global; }',
          '',
        ].join('\n'),
        'reset.css': '* { margin: 0; }\n',
        'fonts.css': '',
        'base.module.css': '.base { padding: 0; }\n',
        'shared.module.css': '.a, .b { color: blue; }\n',
        'Button.tsx': "import s from './Button.module.css';\nexport default s;\n",
      });
      const graph = buildImportGraph(root);
      for (const target of ['reset.css', 'fonts.css', 'base.module.css', 'shared.module.css']) {
        expect(importers(graph, root, target)).toEqual(['Button.module.css']);
      }
      expect(importers(graph, root, 'Button.module.css')).toEqual(['Button.tsx']);
    });

    it('reads .module.scss, .module.sass and .module.less, resolving a Sass import to its partial', () => {
      const root = makeTempDir('sj-graph-cssmod-pre-');
      writeFiles(root, {
        'a.module.scss': "@import 'vars';\n.a { composes: x from './x.module.scss'; }\n",
        '_vars.scss': '$c: red;\n',
        'x.module.scss': '.x {}\n',
        'b.module.sass': "@import './mixins.sass'\n",
        'mixins.sass': '=m\n  color: red\n',
        'c.module.less': "@import './theme.less';\n",
        'theme.less': '@c: red;\n',
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, '_vars.scss')).toEqual(['a.module.scss']);
      expect(importers(graph, root, 'x.module.scss')).toEqual(['a.module.scss']);
      expect(importers(graph, root, 'mixins.sass')).toEqual(['b.module.sass']);
      expect(importers(graph, root, 'theme.less')).toEqual(['c.module.less']);
    });

    it('reads Sass @use and @forward, with their as, with, show and hide clauses', () => {
      const root = makeTempDir('sj-graph-cssmod-use-');
      writeFiles(root, {
        'shared.module.scss': '.pad { padding: 0; }\n',
        'plain.module.scss': "@use './shared.module.scss';\n",
        'fwd.module.scss': "@forward './shared.module.scss' show pad;\n",
        'alias.module.scss': "@use './shared.module.scss' as s;\n",
        'cfg.module.scss': "@use './shared.module.scss' with ($x: 1);\n",
        'hide.module.scss': '@forward "./shared.module.scss" hide secret;\n',
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'shared.module.scss')).toEqual([
        'alias.module.scss',
        'cfg.module.scss',
        'fwd.module.scss',
        'hide.module.scss',
        'plain.module.scss',
      ]);
    });

    it('resolves a Sass @use of a directory to its index partial', () => {
      const root = makeTempDir('sj-graph-cssmod-use-index-');
      writeFiles(root, {
        'a.module.scss': "@use './theme';\n@use './kit';\n",
        'theme/_index.scss': '$c: red;\n',
        'kit/index.scss': '$d: blue;\n',
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'theme/_index.scss')).toEqual(['a.module.scss']);
      expect(importers(graph, root, 'kit/index.scss')).toEqual(['a.module.scss']);
    });

    it('adds no edge for a built-in Sass module, a protocol-relative URL or a missing file in @use, and does not throw', () => {
      const root = makeTempDir('sj-graph-cssmod-use-builtin-');
      writeFiles(root, {
        // `//cdn.example.com/x.scss` would resolve to this file next to the importer if the URL filter did not drop it.
        'a.module.scss': "@use 'sass:math';\n@use '//cdn.example.com/x.scss';\n@use './missing';\n",
        'cdn.example.com/x.scss': '$x: 1;\n',
        // positive control: the same statement with a real target is followed
        'b.module.scss': "@use './real';\n",
        '_real.scss': '$r: 1;\n',
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'cdn.example.com/x.scss')).toEqual([]);
      expect(graph.has(join(root, 'missing.scss'))).toBe(false);
      expect(importers(graph, root, '_real.scss')).toEqual(['b.module.scss']);
    });

    it('does not read @use in a plain stylesheet (a changed plain stylesheet escalates as global)', () => {
      const root = makeTempDir('sj-graph-cssmod-use-plain-');
      writeFiles(root, {
        'plain.scss': "@use './shared.module.scss';\n",
        'shared.module.scss': '.pad {}\n',
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'shared.module.scss')).toEqual([]);
    });

    it('leaves a plain (non-module) stylesheet alone, and an import it cannot find', () => {
      const root = makeTempDir('sj-graph-cssmod-must-not-');
      writeFiles(root, {
        'plain.css': '@import "./reset.css";\n.a { composes: x from "./x.module.css"; }\n',
        'reset.css': '',
        'x.module.css': '.x {}\n',
        'm.module.css': '@import "./missing.css";\n@import "https://example.com/a.css";\n@import "pkg/style.css";\n',
        // positive control: the same text in a module file is followed
        'p.module.css': '@import "./reset.css";\n',
      });
      const graph = buildImportGraph(root);
      expect(importers(graph, root, 'reset.css')).toEqual(['p.module.css']);
      expect(importers(graph, root, 'x.module.css')).toEqual([]);
      expect(graph.has(join(root, 'missing.css'))).toBe(false);
    });
  });
});

describe('buildImportGraph MDX imports', () => {
  /** A temp repo with the components an MDX page may import, and one MDX file holding `body`. */
  function mdxRepo(body: string): { root: string; graph: ImportGraph } {
    const root = makeTempDir('sj-graph-mdx-');
    writeFiles(root, {
      'components/Chart.tsx': 'export const Chart = 1;\n',
      'components/a.ts': 'export const a = 1;\n',
      'components/b.ts': 'export const b = 1;\n',
      'app/docs/page.mdx': body,
    });
    return { root, graph: buildImportGraph(root) };
  }

  it('reads an import written without spaces around the braces and from', () => {
    const { root, graph } = mdxRepo("import{Chart}from'../../components/Chart'\n\n# Docs\n");
    expect(importers(graph, root, 'components/Chart.tsx')).toEqual(['app/docs/page.mdx']);
  });

  it('reads every statement of a line separated by a semicolon', () => {
    const { root, graph } = mdxRepo("import A from '../../components/a'; import B from '../../components/b'\n\n# Docs\n");
    expect(importers(graph, root, 'components/a.ts')).toEqual(['app/docs/page.mdx']);
    expect(importers(graph, root, 'components/b.ts')).toEqual(['app/docs/page.mdx']);
  });

  it('reads export { ... } from, export * from and export * as ns from', () => {
    const named = mdxRepo("export { default as Chart } from '../../components/Chart'\n\n# Docs\n");
    expect(importers(named.graph, named.root, 'components/Chart.tsx')).toEqual(['app/docs/page.mdx']);
    const star = mdxRepo("export * from '../../components/a'\n\n# Docs\n");
    expect(importers(star.graph, star.root, 'components/a.ts')).toEqual(['app/docs/page.mdx']);
    const ns = mdxRepo("export * as b from '../../components/b'\n\n# Docs\n");
    expect(importers(ns.graph, ns.root, 'components/b.ts')).toEqual(['app/docs/page.mdx']);
    const multiLine = mdxRepo("export {\n  default as Chart,\n} from '../../components/Chart'\n\n# Docs\n");
    expect(importers(multiLine.graph, multiLine.root, 'components/Chart.tsx')).toEqual(['app/docs/page.mdx']);
  });

  it('reads none of these forms inside a fenced code block (control)', () => {
    const { root, graph } = mdxRepo(
      [
        '# Docs',
        '',
        '```js',
        "import{Chart}from'../../components/Chart'",
        "import A from '../../components/a'; import B from '../../components/b'",
        "export { default as Chart } from '../../components/Chart'",
        '```',
        '',
      ].join('\n'),
    );
    for (const target of ['components/Chart.tsx', 'components/a.ts', 'components/b.ts']) {
      expect(importers(graph, root, target)).toEqual([]);
    }
  });

  it('reads an import only where a statement starts, not in the middle of a sentence (control)', () => {
    const { root, graph } = mdxRepo(
      [
        "Write import A from '../../components/a' in your file.",
        "The importance from '../../components/b' matters.",
        "export const label = 'from'; const c = 1",
        "A line that ends with export { x } from '../../components/Chart' in prose.",
        '',
      ].join('\n'),
    );
    for (const target of ['components/Chart.tsx', 'components/a.ts', 'components/b.ts']) {
      expect(importers(graph, root, target)).toEqual([]);
    }
  });
});
