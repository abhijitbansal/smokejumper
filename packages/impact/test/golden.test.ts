import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSpecs, parseSpec, type Spec } from '@smokejumper/spec';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeImpact, type ImpactResult } from '../src/index';
import {
  commitAll,
  copyTree,
  git,
  initRepo,
  makeTempDir,
  moveFile,
  removeFile,
  removeTempDirs,
  scrubGitEnv,
  writeFile,
} from './helpers';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'next-app');
const ALL = ['about', 'blog-slug', 'cart', 'index', 'products', 'products-id'];
const SPECS_DIR = 'smokejumper/specs';
const CACHE_DIR = '.smokejumper/cache';

type Rule = ImpactResult['escalations'][number]['rule'];

interface Expected {
  affected: string[];
  escalated: boolean;
  /** Every escalation carries this rule. */
  rule?: Rule;
  newRoutes?: string[];
  ignored?: string[];
  warning?: RegExp;
  /** No warning matches this. */
  noWarning?: RegExp;
  reason?: Record<string, string[]>;
  /** Some escalation has exactly this detail. */
  detail?: string;
}

interface GoldenCase {
  name: string;
  /** Committed on top of the base before the edit; the setup commit becomes the case's base. */
  setup?: (repo: string) => void;
  edit: (repo: string) => void;
  /** Commit the edit (default); false leaves it in the working tree. */
  commit?: boolean;
  base?: string;
  framework?: string;
  ignore?: string[];
  global?: string[];
  specs?: (base: Spec[], repo: string) => Spec[];
  expected: Expected;
}

function append(repo: string, rel: string, text = '\n// edited\n'): void {
  writeFile(repo, rel, readFileSync(join(repo, rel), 'utf8') + text);
}

function replaceIn(repo: string, rel: string, from: string, to: string): void {
  const text = readFileSync(join(repo, rel), 'utf8');
  if (!text.includes(from)) throw new Error(`${rel} does not contain ${from}`);
  writeFile(repo, rel, text.replace(from, to));
}

function extraSpec(repo: string, id: string, route: string, sources: string[] = [], url?: string): Spec {
  const file = join(repo, SPECS_DIR, `${id}.md`);
  const globs = sources.length > 0 ? `sources:\n${sources.map((g) => `  - "${g}"\n`).join('')}` : '';
  const visit = url === undefined ? '' : `url: ${url}\n`;
  return parseSpec(`---\nroute: ${route}\n${visit}purpose: Extra spec for a test.\n${globs}status: approved\n---\n`, file, repo).spec;
}

const without = (...ids: string[]) => (base: Spec[]) => base.filter((spec) => !ids.includes(spec.id));

const PAGE = "export default function Page() {\n  return <h1>Deals</h1>;\n}\n";
const CALLOUT = 'export default function Callout() {\n  return <aside>note</aside>;\n}\n';

const CASES: GoldenCase[] = [
  // The Task 5.3 list.
  {
    name: 'edit one page',
    edit: (r) => append(r, 'app/(shop)/cart/page.tsx'),
    expected: { affected: ['cart'], escalated: false, reason: { cart: ['app/(shop)/cart/page.tsx'] } },
  },
  {
    name: 'edit a component shared by two pages',
    edit: (r) => append(r, 'components/ProductCard.tsx'),
    expected: { affected: ['products', 'products-id'], escalated: false },
  },
  {
    name: 'edit a CSS module used by one component',
    edit: (r) => append(r, 'components/ProductCard.module.css', '\n.card { color: red; }\n'),
    expected: { affected: ['products', 'products-id'], escalated: false },
  },
  {
    name: 'edit global CSS',
    edit: (r) => append(r, 'app/globals.css', '\nh1 { color: red; }\n'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },
  {
    name: 'edit the root layout',
    edit: (r) => append(r, 'app/layout.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },
  {
    name: 'edit a nested group layout',
    edit: (r) => append(r, 'app/(shop)/layout.tsx'),
    expected: { affected: ['cart', 'products', 'products-id'], escalated: false },
  },
  {
    name: 'edit a util reached through the @/ alias',
    edit: (r) => append(r, 'lib/format.ts'),
    expected: {
      affected: ['cart', 'index', 'products', 'products-id'],
      escalated: false,
      reason: {
        cart: ['lib/format.ts'],
        index: ['lib/format.ts'],
        products: ['lib/format.ts'],
        'products-id': ['lib/format.ts'],
      },
    },
  },
  {
    name: 'edit a dynamically imported component',
    edit: (r) => append(r, 'components/Map.tsx'),
    expected: { affected: ['about'], escalated: false },
  },
  {
    name: 'add an unmapped util',
    edit: (r) => writeFile(r, 'lib/unused.ts', 'export const unused = 1;\n'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', warning: /lib\/unused\.ts/ },
  },
  {
    name: 'edit package.json',
    edit: (r) => replaceIn(r, 'package.json', '"version": "0.0.0"', '"version": "0.0.1"'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },
  {
    name: 'edit the lockfile',
    edit: (r) => append(r, 'pnpm-lock.yaml', '\nsettings:\n  autoInstallPeers: true\n'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },
  {
    name: 'edit .env.example',
    edit: (r) => append(r, '.env.example', 'NEXT_PUBLIC_FLAG=1\n'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },
  {
    name: 'edit middleware.ts',
    edit: (r) => append(r, 'middleware.ts'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },
  {
    name: 'install the Claude Code skill (found running the shipped skill end to end)',
    edit: (r) => writeFile(r, '.claude/skills/smokejumper', 'a symlink shows up as a bare file path\n'),
    expected: { affected: [], escalated: false, ignored: ['.claude/skills/smokejumper'] },
  },
  {
    name: 'a source folder that only looks like agent tooling still escalates (positive control)',
    edit: (r) => writeFile(r, 'lib/claude/helper.ts', 'export const helper = 1;\n'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', warning: /lib\/claude\/helper\.ts/ },
  },
  {
    name: 'edit a README',
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'] },
  },
  {
    name: 'edit a test file',
    edit: (r) => append(r, 'components/ProductCard.test.tsx'),
    expected: { affected: [], escalated: false, ignored: ['components/ProductCard.test.tsx'] },
  },
  {
    name: 'edit a spec file',
    edit: (r) => append(r, `${SPECS_DIR}/about.md`, '\nA note.\n'),
    expected: { affected: ['about'], escalated: false, reason: { about: [`${SPECS_DIR}/about.md`] } },
  },
  {
    name: 'edit a cache file',
    edit: (r) => replaceIn(r, `${CACHE_DIR}/cart.json`, '"entries": {}', '"entries": { "x": {} }'),
    expected: { affected: ['cart'], escalated: false, reason: { cart: [`${CACHE_DIR}/cart.json`] } },
  },
  {
    name: 'edit an API route covered by a sources glob',
    edit: (r) => append(r, 'app/api/cart/route.ts'),
    expected: { affected: ['cart'], escalated: false, reason: { cart: ['app/api/cart/route.ts'] } },
  },
  {
    name: 'edit an API route with no glob',
    edit: (r) => append(r, 'app/api/search/route.ts'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', warning: /app\/api\/search\/route\.ts/ },
  },
  {
    name: 'delete a page',
    edit: (r) => removeFile(r, 'app/about/page.tsx'),
    expected: { affected: ['about'], escalated: false, newRoutes: [] },
  },
  {
    name: 'rename a component and update its importer',
    edit: (r) => {
      moveFile(r, 'components/Map.tsx', 'components/WorldMap.tsx');
      replaceIn(r, 'app/about/page.tsx', "import('../../components/Map')", "import('../../components/WorldMap')");
    },
    expected: {
      affected: ['about'],
      escalated: false,
      reason: { about: ['app/about/page.tsx', 'components/Map.tsx', 'components/WorldMap.tsx'] },
    },
  },
  {
    name: 'add a new page with no spec',
    edit: (r) => writeFile(r, 'app/(shop)/deals/page.tsx', PAGE),
    expected: { affected: [], escalated: false, newRoutes: ['/deals'] },
  },
  {
    name: 'uncommitted working-tree edit',
    commit: false,
    edit: (r) => append(r, 'components/Map.tsx'),
    expected: { affected: ['about'], escalated: false },
  },
  {
    name: 'unknown base',
    base: 'no-such-base',
    edit: (r) => append(r, 'components/Map.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'git-error' },
  },

  // Further cases.
  {
    name: 'nothing changed',
    commit: false,
    edit: () => {},
    expected: { affected: [], escalated: false, newRoutes: [], ignored: [] },
  },
  {
    name: 'edit a component the root layout imports',
    edit: (r) => append(r, 'components/Header.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },
  {
    name: 'edit a CSS module imported through the alias by a root-layout component',
    edit: (r) => append(r, 'components/Header.module.css', '\n.header { color: red; }\n'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },
  {
    name: 'edit the barrel',
    edit: (r) => append(r, 'lib/index.ts'),
    expected: { affected: ['index'], escalated: false },
  },
  {
    name: 'edit a file reached only through require()',
    edit: (r) => append(r, 'lib/tax.js'),
    expected: { affected: ['cart'], escalated: false },
  },
  {
    name: 'edit a JSON file a util imports, reaching pages and an uncovered API route',
    edit: (r) => writeFile(r, 'lib/products.json', '[{ "id": "1", "name": "Lamp", "price": 25 }]\n'),
    expected: {
      affected: ALL,
      escalated: true,
      rule: 'unmapped',
      detail: "reaches API route app/api/search/route.ts, which no spec's sources glob matches",
      warning: /lib\/products\.json.*app\/api\/search\/route\.ts/,
    },
  },
  {
    name: 'edit a page and a doc together',
    edit: (r) => {
      append(r, 'app/blog/[...slug]/page.tsx');
      append(r, 'README.md', '\nMore.\n');
    },
    expected: { affected: ['blog-slug'], escalated: false, ignored: ['README.md'] },
  },
  {
    name: 'a component whose file name has spaces and non-ASCII characters',
    edit: (r) => {
      writeFile(r, 'components/Wide Map ü.tsx', 'export default function WideMap() {\n  return null;\n}\n');
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport WideMap from '../../components/Wide Map ü';");
    },
    expected: { affected: ['about'], escalated: false, reason: { about: ['app/about/page.tsx', 'components/Wide Map ü.tsx'] } },
  },
  {
    name: 'delete a spec file',
    edit: (r) => removeFile(r, `${SPECS_DIR}/about.md`),
    expected: { affected: [], escalated: false, ignored: [`${SPECS_DIR}/about.md`] },
  },
  {
    name: 'edit a spec file that no longer parses',
    edit: (r) => writeFile(r, `${SPECS_DIR}/about.md`, '---\nroute: about\n---\n'),
    expected: { affected: ['about'], escalated: false },
  },
  {
    name: 'add a spec file that is not among the loaded specs',
    edit: (r) => writeFile(r, `${SPECS_DIR}/broken.md`, '---\nroute: /broken\n---\n'),
    expected: { affected: [], escalated: false, ignored: [`${SPECS_DIR}/broken.md`], warning: /smokejumper\/specs\/broken\.md/ },
  },
  {
    name: 'delete a component without a rename',
    edit: (r) => {
      removeFile(r, 'components/Map.tsx');
      replaceIn(r, 'app/about/page.tsx', "const Map = dynamic(() => import('../../components/Map'), { ssr: false });", 'const Map = () => null;');
    },
    expected: { affected: ALL, escalated: true, rule: 'deleted' },
  },
  {
    name: 'delete a nested layout',
    edit: (r) => removeFile(r, 'app/(shop)/layout.tsx'),
    expected: { affected: ['cart', 'products', 'products-id'], escalated: false },
  },
  {
    name: 'move a page to a new route',
    edit: (r) => moveFile(r, 'app/about/page.tsx', 'app/company/page.tsx'),
    expected: { affected: ['about'], escalated: false, newRoutes: ['/company'] },
  },
  {
    name: 'untracked new page with no spec',
    commit: false,
    edit: (r) => writeFile(r, 'app/(shop)/deals/page.tsx', PAGE),
    expected: { affected: [], escalated: false, newRoutes: ['/deals'] },
  },
  {
    name: 'a spec for a concrete URL under a dynamic page',
    specs: (base, r) => [...base, extraSpec(r, 'blog-hello', '/blog/hello')],
    edit: (r) => append(r, 'app/blog/[...slug]/page.tsx'),
    expected: { affected: ['blog-hello', 'blog-slug'], escalated: false, newRoutes: [] },
  },
  {
    name: 'edit a page that has no spec: its route is a new route',
    specs: (base) => base.filter((spec) => spec.id !== 'products'),
    edit: (r) => append(r, 'app/(shop)/products/page.tsx'),
    expected: { affected: [], escalated: false, newRoutes: ['/products'] },
  },
  {
    name: 'edit a layout over pages without specs: their routes are new routes',
    specs: without('cart', 'products', 'products-id'),
    edit: (r) => append(r, 'app/(shop)/layout.tsx'),
    expected: { affected: [], escalated: false, newRoutes: ['/cart', '/products', '/products/[id]'] },
  },
  {
    name: 'edit a layout over pages, one without a spec',
    specs: without('cart'),
    edit: (r) => append(r, 'app/(shop)/layout.tsx'),
    expected: { affected: ['products', 'products-id'], escalated: false, newRoutes: ['/cart'] },
  },
  {
    name: 'edit a component a nested layout imports, over a page without a spec',
    specs: without('cart'),
    setup: (r) => {
      writeFile(r, 'components/ShopNav.tsx', 'export default function ShopNav() {\n  return <nav aria-label="Shop" />;\n}\n');
      replaceIn(r, 'app/(shop)/layout.tsx', "import type { ReactNode } from 'react';", "import type { ReactNode } from 'react';\nimport ShopNav from '@/components/ShopNav';");
    },
    edit: (r) => append(r, 'components/ShopNav.tsx'),
    expected: { affected: ['products', 'products-id'], escalated: false, newRoutes: ['/cart'] },
  },
  {
    name: 'delete a layout over a page without a spec',
    specs: without('cart'),
    edit: (r) => removeFile(r, 'app/(shop)/layout.tsx'),
    expected: { affected: ['products', 'products-id'], escalated: false, newRoutes: ['/cart'] },
  },
  {
    name: 'delete a page that has no spec: no escalation, no new route',
    specs: without('about'),
    edit: (r) => removeFile(r, 'app/about/page.tsx'),
    expected: { affected: [], escalated: false, newRoutes: [], ignored: [] },
  },
  {
    name: 'edit a lib used by pages and by an uncovered API route',
    edit: (r) => append(r, 'lib/catalog.ts'),
    expected: {
      affected: ALL,
      escalated: true,
      rule: 'unmapped',
      detail: "reaches API route app/api/search/route.ts, which no spec's sources glob matches",
      warning: /lib\/catalog\.ts.*app\/api\/search\/route\.ts/,
    },
  },
  {
    name: 'edit the same lib with its API route covered by a sources glob',
    specs: (base, r) => [...base, extraSpec(r, 'search', '/search', ['app/api/search/**'])],
    edit: (r) => append(r, 'lib/catalog.ts'),
    expected: {
      affected: ['products', 'products-id', 'search'],
      escalated: false,
      reason: { products: ['lib/catalog.ts'], 'products-id': ['lib/catalog.ts'], search: ['lib/catalog.ts'] },
    },
  },
  {
    name: 'add a lib that only a covered API route imports',
    edit: (r) => {
      writeFile(r, 'lib/cart-store.ts', 'export const items: string[] = [];\n');
      writeFile(r, 'app/api/cart/route.ts', "import { items } from '@/lib/cart-store';\n\nexport async function GET() {\n  return Response.json({ items });\n}\n");
    },
    expected: { affected: ['cart'], escalated: false, reason: { cart: ['app/api/cart/route.ts', 'lib/cart-store.ts'] } },
  },
  {
    name: 'a metadata file reached alongside pages is ignored',
    setup: (r) => writeFile(r, 'app/(shop)/products/opengraph-image.tsx', "import { formatPrice } from '@/lib/format';\n\nexport default function Image() {\n  return formatPrice(1);\n}\n"),
    edit: (r) => append(r, 'lib/format.ts'),
    expected: { affected: ['cart', 'index', 'products', 'products-id'], escalated: false },
  },
  {
    name: 'a lib reached only through a metadata file escalates',
    setup: (r) => {
      writeFile(r, 'lib/og.ts', "export const title = 'Fixture Shop';\n");
      writeFile(r, 'app/opengraph-image.tsx', "import { title } from '@/lib/og';\n\nexport default function Image() {\n  return title;\n}\n");
    },
    edit: (r) => append(r, 'lib/og.ts'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', warning: /lib\/og\.ts/ },
  },
  {
    name: 'config ignore globs are added to the built-in list',
    ignore: ['lib/**'],
    edit: (r) => writeFile(r, 'lib/unused.ts', 'export const unused = 1;\n'),
    expected: { affected: [], escalated: false, ignored: ['lib/unused.ts'] },
  },
  {
    name: 'a file a page imports is selected even when a config ignore glob matches it',
    ignore: ['lib/**'],
    edit: (r) => append(r, 'lib/format.ts'),
    expected: { affected: ['cart', 'index', 'products', 'products-id'], escalated: false, ignored: [] },
  },
  {
    name: 'a config ignore glob still ignores a file that reaches no route (control)',
    ignore: ['components/**'],
    edit: (r) => writeFile(r, 'components/Orphan.tsx', 'export default function Orphan() {\n  return null;\n}\n'),
    expected: { affected: [], escalated: false, ignored: ['components/Orphan.tsx'] },
  },

  // Content pages and explicit hints beat the ignore lists (Task 3.2).
  {
    name: 'a Markdown page under the app directory is selected, not ignored as a doc',
    specs: (base, r) => [...base, extraSpec(r, 'docs', '/docs')],
    setup: (r) => writeFile(r, 'app/docs/page.md', '# Docs\n'),
    edit: (r) => append(r, 'app/docs/page.md', '\nMore words.\n'),
    expected: { affected: ['docs'], escalated: false, newRoutes: [], ignored: [], reason: { docs: ['app/docs/page.md'] } },
  },
  {
    name: 'a Markdown page with no spec is a new route, not ignored',
    setup: (r) => writeFile(r, 'app/docs/page.md', '# Docs\n'),
    edit: (r) => append(r, 'app/docs/page.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, newRoutes: ['/docs'], ignored: [] },
  },
  {
    name: 'deleting a Markdown page selects the specs of its route',
    specs: (base, r) => [...base, extraSpec(r, 'docs', '/docs')],
    setup: (r) => writeFile(r, 'app/docs/page.md', '# Docs\n'),
    edit: (r) => removeFile(r, 'app/docs/page.md'),
    expected: { affected: ['docs'], escalated: false, ignored: [] },
  },
  {
    name: 'a component under __tests__ that a page imports selects that page',
    setup: (r) => {
      writeFile(r, 'components/__tests__/Fixture.tsx', 'export const fixture = 1;\n');
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport { fixture } from '../../components/__tests__/Fixture';\n\nexport const used = fixture;");
    },
    edit: (r) => append(r, 'components/__tests__/Fixture.tsx'),
    expected: { affected: ['about'], escalated: false, ignored: [], reason: { about: ['components/__tests__/Fixture.tsx'] } },
  },
  // A deleted file takes no walk (D147, D192): the graph has no node for it, so it stays ignored even though a page imports it.
  {
    name: 'deleting a component under __tests__ that a page imports is still ignored (the documented limit)',
    setup: (r) => {
      writeFile(r, 'components/__tests__/Fixture.tsx', 'export const fixture = 1;\n');
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport { fixture } from '../../components/__tests__/Fixture';\n\nexport const used = fixture;");
    },
    edit: (r) => removeFile(r, 'components/__tests__/Fixture.tsx'),
    expected: { affected: [], escalated: false, ignored: ['components/__tests__/Fixture.tsx'] },
  },
  {
    name: 'a Markdown file a page imports selects that page',
    setup: (r) => {
      writeFile(r, 'content/terms.md', '# Terms\n');
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport terms from '../../content/terms.md';\n\nexport const text = terms;");
    },
    edit: (r) => append(r, 'content/terms.md', '\nMore terms.\n'),
    expected: { affected: ['about'], escalated: false, ignored: [] },
  },
  {
    name: 'a test file nothing imports is still ignored (control)',
    setup: (r) => writeFile(r, 'components/__tests__/Lonely.test.tsx', 'export const lonely = 1;\n'),
    edit: (r) => append(r, 'components/__tests__/Lonely.test.tsx'),
    expected: { affected: [], escalated: false, ignored: ['components/__tests__/Lonely.test.tsx'] },
  },
  {
    name: 'a README edit still selects nothing next to the content-page rules (control)',
    setup: (r) => writeFile(r, 'app/docs/page.md', '# Docs\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'] },
  },
  {
    name: 'deleting a README selects nothing (control)',
    edit: (r) => removeFile(r, 'README.md'),
    expected: { affected: [], escalated: false, ignored: ['README.md'] },
  },
  {
    name: 'a tsconfig that does not parse still lets a README edit be ignored (control)',
    setup: (r) => writeFile(r, 'tsconfig.json', '{ "compilerOptions": { "paths": '),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'] },
  },
  {
    name: 'a tsconfig that does not parse escalates an ignored code file, which a page might import through an alias',
    setup: (r) => writeFile(r, 'tsconfig.json', '{ "compilerOptions": { "paths": '),
    edit: (r) => append(r, 'components/ProductCard.test.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'tsconfig-unreadable', warning: /tsconfig\.json/ },
  },
  // P16 item 2: a non-code file a page imports is no longer ignored when the tsconfig cannot be read.
  {
    name: 'a tsconfig that does not parse escalates an ignored Markdown file that a page imports',
    setup: (r) => {
      writeFile(r, 'tsconfig.json', '{ "compilerOptions": { "paths": ');
      writeFile(r, 'content/terms.md', '# Terms\n');
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport terms from '../../content/terms.md?raw';\n\nexport const text = terms;");
    },
    edit: (r) => append(r, 'content/terms.md', '\nMore terms.\n'),
    expected: { affected: ALL, escalated: true, rule: 'tsconfig-unreadable', ignored: [], warning: /tsconfig\.json/ },
  },
  {
    name: 'a tsconfig that does not parse still ignores a Markdown file that only a test file imports (control)',
    setup: (r) => {
      writeFile(r, 'tsconfig.json', '{ "compilerOptions": { "paths": ');
      writeFile(r, 'content/terms.md', '# Terms\n');
      writeFile(r, 'components/Foo.test.tsx', "import terms from '../content/terms.md?raw';\n\nexport const text = terms;\n");
    },
    edit: (r) => append(r, 'content/terms.md', '\nMore terms.\n'),
    expected: { affected: [], escalated: false, ignored: ['content/terms.md'] },
  },
  {
    name: 'a file imported by tailwind.config.ts escalates as global even though pages import it too',
    setup: (r) => writeFile(r, 'tailwind.config.ts', "import { formatPrice } from './lib/format';\n\nexport default { content: [], safelist: [String(formatPrice)] };\n"),
    edit: (r) => append(r, 'lib/format.ts'),
    expected: { affected: ALL, escalated: true, rule: 'global', detail: 'reaches tailwind.config.ts, which matches the global pattern "tailwind.config.*"' },
  },
  {
    name: 'an ignored helper that only tailwind.config.ts imports escalates as global, not ignored',
    setup: (r) => {
      writeFile(r, 'tests/theme.ts', "export const accent = 'red';\n");
      writeFile(r, 'tailwind.config.ts', "import { accent } from './tests/theme';\n\nexport default { content: [], theme: { extend: { colors: { accent } } } };\n");
    },
    edit: (r) => append(r, 'tests/theme.ts'),
    expected: { affected: ALL, escalated: true, rule: 'global', ignored: [], detail: 'reaches tailwind.config.ts, which matches the global pattern "tailwind.config.*"' },
  },
  {
    name: 'a file imported by next.config.mjs escalates as global',
    setup: (r) => {
      writeFile(r, 'lib/env.ts', "export const basePath = '';\n");
      writeFile(r, 'next.config.mjs', "import { basePath } from './lib/env';\n\nexport default { basePath };\n");
    },
    edit: (r) => append(r, 'lib/env.ts'),
    expected: { affected: ALL, escalated: true, rule: 'global', detail: 'reaches next.config.mjs, which matches the global pattern "next.config.*"' },
  },
  {
    name: 'a file imported by a file that impact.global names escalates as global',
    global: ['lib/tokens.ts'],
    setup: (r) => {
      writeFile(r, 'lib/theme.ts', "export const accent = 'red';\n");
      writeFile(r, 'lib/tokens.ts', "import { accent } from './theme';\n\nexport const tokens = { accent };\n");
    },
    edit: (r) => append(r, 'lib/theme.ts'),
    expected: { affected: ALL, escalated: true, rule: 'global', detail: 'reaches lib/tokens.ts, which matches the global pattern "lib/tokens.ts"' },
  },
  {
    name: 'config global globs are added to the built-in list',
    global: ['lib/format.ts'],
    edit: (r) => append(r, 'lib/format.ts'),
    expected: { affected: ALL, escalated: true, rule: 'global' },
  },

  // Graph edges the walker used to lose (Task 3.1).
  {
    name: 'edit a file only an export * as namespace re-export reaches',
    setup: (r) => {
      writeFile(r, 'lib/mathx.ts', 'export const double = (n: number) => n * 2;\n');
      writeFile(r, 'lib/ns.ts', "export * as mathx from './mathx';\n");
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport { mathx } from '@/lib/ns';\n\nexport const twice = mathx.double(2);");
    },
    edit: (r) => append(r, 'lib/mathx.ts'),
    expected: { affected: ['about'], escalated: false, reason: { about: ['lib/mathx.ts'] } },
  },
  {
    name: 'edit a component reached through an alias declared in a referenced tsconfig',
    setup: (r) => {
      writeFile(r, 'tsconfig.app.json', readFileSync(join(r, 'tsconfig.json'), 'utf8'));
      writeFile(r, 'tsconfig.json', '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }\n');
    },
    edit: (r) => append(r, 'components/ProductCard.tsx'),
    expected: { affected: ['products', 'products-id'], escalated: false },
  },
  {
    name: 'a tsconfig that does not parse escalates instead of resolving with defaults',
    setup: (r) => writeFile(r, 'tsconfig.json', '{ "compilerOptions": { "paths": '),
    edit: (r) => append(r, 'components/Map.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'tsconfig-unreadable', warning: /tsconfig\.json/ },
  },
  {
    name: 'edit a CSS module that another CSS module composes from',
    setup: (r) => {
      writeFile(r, 'components/shared.module.css', '.pad {\n  padding: 1rem;\n}\n');
      writeFile(r, 'components/ProductCard.module.css', ".card {\n  composes: pad from './shared.module.css';\n  border: 1px solid #ddd;\n}\n");
    },
    edit: (r) => append(r, 'components/shared.module.css', '\n.pad { margin: 0; }\n'),
    expected: { affected: ['products', 'products-id'], escalated: false },
  },
  {
    name: 'edit a Sass module that a page imports and another CSS module pulls in with @use: both pages are selected',
    setup: (r) => {
      writeFile(r, 'components/shared.module.scss', '.pad {\n  padding: 1rem;\n}\n');
      writeFile(r, 'components/ProductCard.module.css', "@use './shared.module.scss';\n.card {\n  border: 1px solid #ddd;\n}\n");
      replaceIn(
        r,
        'app/about/page.tsx',
        "import dynamic from 'next/dynamic';",
        "import dynamic from 'next/dynamic';\nimport pad from '../../components/shared.module.scss';\n\nexport const padding = pad;",
      );
    },
    edit: (r) => append(r, 'components/shared.module.scss', '\n.pad { margin: 0; }\n'),
    expected: { affected: ['about', 'products', 'products-id'], escalated: false },
  },

  {
    name: 'a sources glob beats the built-in Markdown ignore',
    specs: (base, r) => [...base, extraSpec(r, 'shop', '/shop', ['content/**'])],
    setup: (r) => writeFile(r, 'content/shop.md', '# Shop\n'),
    edit: (r) => append(r, 'content/shop.md', '\nMore words.\n'),
    expected: { affected: ['shop'], escalated: false, ignored: [], reason: { shop: ['content/shop.md'] } },
  },
  {
    name: 'generic: a sources glob beats the built-in Markdown ignore',
    framework: 'generic',
    specs: (base, r) => [...base, extraSpec(r, 'shop', '/shop', ['content/**'])],
    setup: (r) => writeFile(r, 'content/shop.md', '# Shop\n'),
    edit: (r) => append(r, 'content/shop.md', '\nMore words.\n'),
    expected: { affected: ['shop'], escalated: false, ignored: [], reason: { shop: ['content/shop.md'] } },
  },
  {
    name: 'generic: a Markdown file no sources glob matches is still ignored (control)',
    framework: 'generic',
    specs: (base, r) => [...base, extraSpec(r, 'shop', '/shop', ['content/**'])],
    setup: (r) => writeFile(r, 'content/shop.md', '# Shop\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'] },
  },
  {
    name: 'generic: a sources glob beats a config ignore glob',
    framework: 'generic',
    ignore: ['content/**'],
    specs: (base, r) => [...base, extraSpec(r, 'shop', '/shop', ['content/**'])],
    setup: (r) => writeFile(r, 'content/shop.md', '# Shop\n'),
    edit: (r) => append(r, 'content/shop.md', '\nMore words.\n'),
    expected: { affected: ['shop'], escalated: false, ignored: [] },
  },
  {
    name: 'generic: a Markdown file that a page imports with ?raw escalates as unmapped, not ignored',
    framework: 'generic',
    setup: (r) => {
      writeFile(r, 'content/terms.md', '# Terms\n');
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport terms from '../../content/terms.md?raw';\n\nexport const text = terms;");
    },
    edit: (r) => append(r, 'content/terms.md', '\nMore terms.\n'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', ignored: [], warning: /content\/terms\.md/ },
  },
  {
    name: 'generic: a tsconfig that does not parse escalates a Markdown file that a page imports with ?raw',
    framework: 'generic',
    setup: (r) => {
      writeFile(r, 'tsconfig.json', '{ "compilerOptions": { "paths": ');
      writeFile(r, 'content/terms.md', '# Terms\n');
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport terms from '../../content/terms.md?raw';\n\nexport const text = terms;");
    },
    edit: (r) => append(r, 'content/terms.md', '\nMore terms.\n'),
    expected: { affected: ALL, escalated: true, rule: 'tsconfig-unreadable', ignored: [], warning: /tsconfig\.json/ },
  },
  {
    name: 'generic: a Markdown page under src/pages escalates as unmapped, never ignored',
    framework: 'generic',
    setup: (r) => writeFile(r, 'src/pages/about.md', '# About\n'),
    edit: (r) => append(r, 'src/pages/about.md', '\nMore words.\n'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', ignored: [], warning: /src\/pages\/about\.md/ },
  },
  {
    name: 'generic: a Markdown page under app/ named page escalates as unmapped, never ignored',
    framework: 'generic',
    setup: (r) => writeFile(r, 'app/docs/page.md', '# Docs\n'),
    edit: (r) => append(r, 'app/docs/page.md', '\nMore words.\n'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', ignored: [], warning: /app\/docs\/page\.md/ },
  },

  // MDX files are importers (Task 3.3).
  {
    name: 'an MDX page and a TSX page that share a component are both selected',
    specs: (base, r) => [...base, extraSpec(r, 'docs', '/docs')],
    setup: (r) => {
      writeFile(r, 'components/Callout.tsx', CALLOUT);
      writeFile(r, 'app/docs/page.mdx', "import Callout from '../../components/Callout';\n\n# Docs\n\n<Callout />\n");
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport Callout from '../../components/Callout';\n\nexport const callout = Callout;");
    },
    edit: (r) => append(r, 'components/Callout.tsx'),
    expected: { affected: ['about', 'docs'], escalated: false, newRoutes: [], ignored: [], reason: { about: ['components/Callout.tsx'], docs: ['components/Callout.tsx'] } },
  },
  {
    name: 'a component only an MDX page imports selects that page alone',
    specs: (base, r) => [...base, extraSpec(r, 'docs', '/docs')],
    setup: (r) => {
      writeFile(r, 'components/Callout.tsx', CALLOUT);
      writeFile(r, 'app/docs/page.mdx', "import Callout from '../../components/Callout';\n\n# Docs\n\n<Callout />\n");
    },
    edit: (r) => append(r, 'components/Callout.tsx'),
    expected: { affected: ['docs'], escalated: false, newRoutes: [], ignored: [] },
  },
  {
    name: 'an MDX import through the @/ alias, with no extension and over several lines, is followed',
    specs: (base, r) => [...base, extraSpec(r, 'docs', '/docs')],
    setup: (r) => {
      writeFile(r, 'components/Callout.tsx', 'export const Callout = () => null;\nexport const Warning = () => null;\n');
      writeFile(r, 'app/docs/page.mdx', "import {\n  Callout,\n  Warning,\n} from '@/components/Callout';\n\n# Docs\n\n<Callout />\n<Warning />\n");
    },
    edit: (r) => append(r, 'components/Callout.tsx'),
    expected: { affected: ['docs'], escalated: false, newRoutes: [], ignored: [] },
  },
  {
    name: 'a side-effect import in an MDX page is followed',
    specs: (base, r) => [...base, extraSpec(r, 'docs', '/docs')],
    setup: (r) => {
      writeFile(r, 'components/docs.module.css', '.docs {\n  color: black;\n}\n');
      writeFile(r, 'app/docs/page.mdx', "import '../../components/docs.module.css';\n\n# Docs\n");
    },
    edit: (r) => append(r, 'components/docs.module.css', '\n.docs { margin: 0; }\n'),
    expected: { affected: ['docs'], escalated: false, newRoutes: [], ignored: [] },
  },
  {
    name: 'a lib that only an MDX component imports reaches the TSX page that imports the component',
    setup: (r) => {
      writeFile(r, 'lib/note-util.ts', 'export const noteLabel = "Note";\n');
      writeFile(r, 'components/Note.mdx', "import { noteLabel } from '@/lib/note-util';\n\n**{noteLabel}**\n");
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport Note from '../../components/Note.mdx';\n\nexport const note = Note;");
    },
    edit: (r) => append(r, 'lib/note-util.ts'),
    expected: { affected: ['about'], escalated: false, ignored: [] },
  },
  {
    name: 'an import written inside a fenced code block of an MDX page is not an import (control)',
    setup: (r) => {
      writeFile(r, 'lib/fenced.ts', 'export const fenced = 1;\n');
      writeFile(r, 'app/docs/page.mdx', "# Docs\n\n```js\nimport { fenced } from '../../lib/fenced';\n```\n");
    },
    edit: (r) => append(r, 'lib/fenced.ts'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', warning: /lib\/fenced\.ts/ },
  },

  // A project that mixes the App Router and the Pages Router: the walk cannot map a pages/ file (final review B3).
  {
    name: 'a component imported by an app page and by a pages/ file escalates as unmapped',
    specs: (base, r) => [...base, extraSpec(r, 'legacy', '/legacy')],
    setup: (r) => {
      writeFile(r, 'components/C.tsx', CALLOUT);
      writeFile(r, 'pages/legacy.tsx', "import C from '../components/C';\n\nexport default function Legacy() {\n  return C();\n}\n");
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport C from '../../components/C';\n\nexport const c = C;");
    },
    edit: (r) => append(r, 'components/C.tsx'),
    expected: {
      affected: [...ALL, 'legacy'].sort(),
      escalated: true,
      rule: 'unmapped',
      detail: 'reaches pages/legacy.tsx, a Pages Router file that nextjs-app does not map to a route',
      warning: /components\/C\.tsx.*pages\/legacy\.tsx/,
    },
  },
  {
    name: 'a component imported by an app page and by a src/pages file escalates as unmapped',
    specs: (base, r) => [...base, extraSpec(r, 'legacy', '/legacy')],
    setup: (r) => {
      writeFile(r, 'components/C.tsx', CALLOUT);
      writeFile(r, 'src/pages/legacy.tsx', "import C from '../../components/C';\n\nexport default function Legacy() {\n  return C();\n}\n");
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport C from '../../components/C';\n\nexport const c = C;");
    },
    edit: (r) => append(r, 'components/C.tsx'),
    expected: {
      affected: [...ALL, 'legacy'].sort(),
      escalated: true,
      rule: 'unmapped',
      detail: 'reaches src/pages/legacy.tsx, a Pages Router file that nextjs-app does not map to a route',
    },
  },
  {
    name: 'a pages/ file that a sources glob matches still escalates as unmapped: sources do not narrow a Pages Router file (D187)',
    specs: (base, r) => [...base, extraSpec(r, 'legacy', '/legacy', ['pages/**'])],
    setup: (r) => writeFile(r, 'pages/legacy.tsx', "export default function Legacy() {\n  return null;\n}\n"),
    edit: (r) => append(r, 'pages/legacy.tsx'),
    expected: {
      affected: [...ALL, 'legacy'].sort(),
      escalated: true,
      rule: 'unmapped',
      detail: 'reaches pages/legacy.tsx, a Pages Router file that nextjs-app does not map to a route',
      warning: /pages\/legacy\.tsx/,
    },
  },
  {
    name: 'deleting a pages/ file that a sources glob matches escalates as unmapped: sources do not narrow a deleted Pages Router file either (D187)',
    specs: (base, r) => [...base, extraSpec(r, 'legacy', '/legacy', ['pages/**'])],
    setup: (r) => writeFile(r, 'pages/legacy.tsx', "export default function Legacy() {\n  return null;\n}\n"),
    edit: (r) => removeFile(r, 'pages/legacy.tsx'),
    expected: {
      affected: [...ALL, 'legacy'].sort(),
      escalated: true,
      rule: 'unmapped',
      detail: 'deleted, and it is a Pages Router file that nextjs-app does not map to a route',
      warning: /pages\/legacy\.tsx/,
    },
  },
  {
    name: 'deleting pages/_app.tsx without a matching sources glob escalates as unmapped, not deleted',
    setup: (r) => writeFile(r, 'pages/_app.tsx', "export default function App() {\n  return null;\n}\n"),
    edit: (r) => removeFile(r, 'pages/_app.tsx'),
    expected: {
      escalated: true,
      affected: ALL,
      rule: 'unmapped',
      detail: 'deleted, and it is a Pages Router file that nextjs-app does not map to a route',
    },
  },
  {
    name: 'deleting a Markdown file under pages/ is not ignored like other Markdown: it escalates as unmapped',
    setup: (r) => writeFile(r, 'pages/notes.md', '# Notes\n'),
    edit: (r) => removeFile(r, 'pages/notes.md'),
    expected: {
      escalated: true,
      affected: ALL,
      rule: 'unmapped',
      detail: 'deleted, and it is a Pages Router file that nextjs-app does not map to a route',
      ignored: [],
    },
  },
  {
    name: 'deleting a Markdown file outside pages/ stays ignored (control)',
    setup: (r) => writeFile(r, 'notes/notes.md', '# Notes\n'),
    edit: (r) => removeFile(r, 'notes/notes.md'),
    expected: { affected: [], escalated: false, ignored: ['notes/notes.md'] },
  },
  {
    name: 'a mock only a pages/ file imports is not ignored: it escalates as unmapped',
    setup: (r) => {
      writeFile(r, 'tests/mocks/legacy.ts', 'export const legacy = 1;\n');
      writeFile(r, 'pages/legacy.tsx', "import { legacy } from '../tests/mocks/legacy';\n\nexport default function Legacy() {\n  return legacy;\n}\n");
    },
    edit: (r) => append(r, 'tests/mocks/legacy.ts'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', ignored: [] },
  },
  {
    name: 'a folder named pages inside the app directory or the components is not a Pages Router folder (control)',
    setup: (r) => {
      writeFile(r, 'components/pages/Tabs.tsx', CALLOUT);
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport Tabs from '../../components/pages/Tabs';\n\nexport const tabs = Tabs;");
    },
    edit: (r) => append(r, 'components/pages/Tabs.tsx'),
    expected: { affected: ['about'], escalated: false },
  },

  // The ignore rescue covers everything step 5 collects, not only pages (final review B9).
  {
    name: 'an ignored mock that only an uncovered API route imports escalates as unmapped, not ignored',
    setup: (r) => {
      writeFile(r, 'tests/mocks/products.ts', 'export const products = [1, 2];\n');
      writeFile(r, 'app/api/products/route.ts', "import { products } from '../../../tests/mocks/products';\n\nexport async function GET() {\n  return Response.json(products);\n}\n");
    },
    edit: (r) => append(r, 'tests/mocks/products.ts'),
    expected: {
      affected: ALL,
      escalated: true,
      rule: 'unmapped',
      ignored: [],
      detail: "reaches API route app/api/products/route.ts, which no spec's sources glob matches",
      warning: /tests\/mocks\/products\.ts/,
    },
  },
  {
    name: 'an ignored JSON file that only an uncovered API route imports escalates as unmapped, not ignored',
    setup: (r) => {
      writeFile(r, 'docs/openapi.json', '{ "openapi": "3.1.0" }\n');
      writeFile(r, 'app/api/products/route.ts', "import spec from '../../../docs/openapi.json';\n\nexport async function GET() {\n  return Response.json(spec);\n}\n");
    },
    edit: (r) => append(r, 'docs/openapi.json', '\n'),
    expected: {
      affected: ALL,
      escalated: true,
      rule: 'unmapped',
      ignored: [],
      detail: "reaches API route app/api/products/route.ts, which no spec's sources glob matches",
    },
  },
  {
    name: 'an ignored mock that only an API route covered by a sources glob imports selects that spec',
    specs: (base, r) => [...base, extraSpec(r, 'products-api', '/api/products', ['app/api/products/**'])],
    setup: (r) => {
      writeFile(r, 'tests/mocks/products.ts', 'export const products = [1, 2];\n');
      writeFile(r, 'app/api/products/route.ts', "import { products } from '../../../tests/mocks/products';\n\nexport async function GET() {\n  return Response.json(products);\n}\n");
    },
    edit: (r) => append(r, 'tests/mocks/products.ts'),
    expected: { affected: ['products-api'], escalated: false, ignored: [], reason: { 'products-api': ['tests/mocks/products.ts'] } },
  },
  {
    name: 'an ignored file that only a metadata file imports escalates as unmapped, not ignored',
    setup: (r) => {
      writeFile(r, 'tests/mocks/title.ts', "export const title = 'Mock';\n");
      writeFile(r, 'app/opengraph-image.tsx', "import { title } from '../tests/mocks/title';\n\nexport default function Image() {\n  return title;\n}\n");
    },
    edit: (r) => append(r, 'tests/mocks/title.ts'),
    expected: {
      affected: ALL,
      escalated: true,
      rule: 'unmapped',
      ignored: [],
      detail: "reaches only metadata files (app/opengraph-image.tsx), no page, and no spec's sources glob matches it",
    },
  },
  {
    name: 'an ignored test helper that only a test file imports is still ignored (control)',
    setup: (r) => {
      writeFile(r, 'tests/helpers.ts', 'export const helper = 1;\n');
      writeFile(r, 'tests/a.test.ts', "import { helper } from './helpers';\n\nexport const used = helper;\n");
    },
    edit: (r) => append(r, 'tests/helpers.ts'),
    expected: { affected: [], escalated: false, ignored: ['tests/helpers.ts'] },
  },

  // mdx-components is injected by Next into every MDX page, so nothing imports it (final review B4).
  {
    name: 'a component imported by mdx-components.tsx and by one TSX page escalates as global, because every MDX page renders it',
    specs: (base, r) => [...base, extraSpec(r, 'docs', '/docs')],
    setup: (r) => {
      writeFile(r, 'components/Callout.tsx', CALLOUT);
      writeFile(r, 'mdx-components.tsx', "import Callout from './components/Callout';\n\nexport function useMDXComponents() {\n  return { Callout };\n}\n");
      writeFile(r, 'app/docs/page.mdx', '# Docs\n\n<Callout />\n');
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport Callout from '../../components/Callout';\n\nexport const callout = Callout;");
    },
    edit: (r) => append(r, 'components/Callout.tsx'),
    expected: {
      affected: [...ALL, 'docs'].sort(),
      escalated: true,
      rule: 'global',
      detail: 'reaches mdx-components.tsx (global), which applies to every route',
    },
  },
  {
    name: 'editing src/mdx-components.ts escalates as global',
    setup: (r) => writeFile(r, 'src/mdx-components.ts', 'export function useMDXComponents() {\n  return {};\n}\n'),
    edit: (r) => append(r, 'src/mdx-components.ts'),
    expected: { affected: ALL, escalated: true, rule: 'global', detail: 'runs on every request' },
  },
  {
    name: 'a file named mdx-components.tsx outside the project root and src/ is an ordinary file (control)',
    setup: (r) => writeFile(r, 'lib/mdx-components.tsx', 'export const mdx = 1;\n'),
    edit: (r) => append(r, 'lib/mdx-components.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', warning: /lib\/mdx-components\.tsx/ },
  },

  // Next.js basePath (Task 3.3): spec routes are what the browser sees, page routes are what the files say.
  {
    name: 'basePath: a spec written for /docs/about is selected by an edit to the about page',
    setup: (r) => writeFile(r, 'next.config.mjs', "export default { basePath: '/docs' };\n"),
    specs: (base, r) => [...base.filter((s) => s.id !== 'about'), extraSpec(r, 'docs-about', '/docs/about')],
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: ['docs-about'], escalated: false, newRoutes: [], reason: { 'docs-about': ['app/about/page.tsx'] } },
  },
  // D228: an approved draft of a basePath route keeps the browser route and carries `url` relative to the baseURL path
  {
    name: 'basePath: a draft spec with route /docs/about and a url relative to the baseURL path is selected by an edit to the about page',
    setup: (r) => writeFile(r, 'next.config.mjs', "export default { basePath: '/docs' };\n"),
    specs: (base, r) => [...base.filter((s) => s.id !== 'about'), extraSpec(r, 'docs-about', '/docs/about', [], '/about')],
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: ['docs-about'], escalated: false, newRoutes: [], reason: { 'docs-about': ['app/about/page.tsx'] } },
  },
  {
    name: 'basePath: a spec written for the bare basePath is selected by an edit to the home page',
    setup: (r) => writeFile(r, 'next.config.js', "module.exports = { basePath: '/docs/' };\n"),
    specs: (base, r) => [...base.filter((s) => s.id !== 'index'), extraSpec(r, 'docs-home', '/docs')],
    edit: (r) => append(r, 'app/page.tsx'),
    expected: { affected: ['docs-home'], escalated: false, newRoutes: [] },
  },
  {
    name: 'basePath: a shared component reaches the prefixed specs of every page that imports it',
    setup: (r) => writeFile(r, 'next.config.ts', 'export default { basePath: "/docs" };\n'),
    specs: (base, r) => [
      ...base.filter((s) => s.id !== 'products' && s.id !== 'products-id'),
      extraSpec(r, 'docs-products', '/docs/products'),
      extraSpec(r, 'docs-product', '/docs/products/[id]', [], '/docs/products/7'),
    ],
    edit: (r) => append(r, 'components/ProductCard.tsx'),
    expected: { affected: ['docs-product', 'docs-products'], escalated: false, newRoutes: [] },
  },
  {
    name: 'basePath: a spec whose route is not under the basePath still matches the page by its own route, so it over-selects and never misses (control)',
    setup: (r) => writeFile(r, 'next.config.mjs', "export default { basePath: '/docs' };\n"),
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: ['about'], escalated: false, newRoutes: [] },
  },
  {
    name: 'basePath: a page nobody wrote a prefixed spec for is a new route, reported as the browser route',
    setup: (r) => writeFile(r, 'next.config.mjs', "export default { basePath: '/docs' };\n"),
    specs: (base) => base.filter((s) => s.id !== 'about'),
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: [], escalated: false, newRoutes: ['/docs/about'] },
  },
  {
    name: 'basePath: a home page nobody wrote a spec for is a new route at the bare basePath',
    setup: (r) => writeFile(r, 'next.config.js', "module.exports = { basePath: '/docs/' };\n"),
    specs: (base) => base.filter((s) => s.id !== 'index'),
    edit: (r) => append(r, 'app/page.tsx'),
    expected: { affected: [], escalated: false, newRoutes: ['/docs'] },
  },
  // A page whose own route starts with the basePath string: app/docs/page.tsx under basePath /docs is served at /docs/docs.
  {
    name: 'basePath: a page whose own route starts with the basePath is selected by the spec for the doubled browser route',
    setup: (r) => {
      writeFile(r, 'next.config.mjs', "export default { basePath: '/docs' };\n");
      writeFile(r, 'app/docs/page.tsx', PAGE);
    },
    specs: (base, r) => [...base, extraSpec(r, 'docs-docs', '/docs/docs')],
    edit: (r) => append(r, 'app/docs/page.tsx'),
    expected: { affected: ['docs-docs'], escalated: false, newRoutes: [] },
  },
  {
    name: 'basePath: a page whose own route starts with the basePath and has no spec is a new route at the doubled browser route',
    setup: (r) => {
      writeFile(r, 'next.config.mjs', "export default { basePath: '/docs' };\n");
      writeFile(r, 'app/docs/page.tsx', PAGE);
    },
    edit: (r) => append(r, 'app/docs/page.tsx'),
    expected: { affected: [], escalated: false, newRoutes: ['/docs/docs'] },
  },
  {
    name: 'basePath: a component shared by an MDX page and a TSX page reaches the prefixed specs of both',
    setup: (r) => {
      writeFile(r, 'next.config.mjs', "export default { basePath: '/docs' };\n");
      writeFile(r, 'components/Callout.tsx', CALLOUT);
      writeFile(r, 'app/guide/page.mdx', "import Callout from '../../components/Callout';\n\n# Guide\n\n<Callout />\n");
      replaceIn(r, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport Callout from '../../components/Callout';\n\nexport const callout = Callout;");
    },
    specs: (base, r) => [...base.filter((s) => s.id !== 'about'), extraSpec(r, 'docs-about', '/docs/about'), extraSpec(r, 'docs-guide', '/docs/guide')],
    edit: (r) => append(r, 'components/Callout.tsx'),
    expected: { affected: ['docs-about', 'docs-guide'], escalated: false, newRoutes: [] },
  },
  {
    name: 'basePath: a deleted layout reports the surviving pages without a spec as browser routes',
    setup: (r) => writeFile(r, 'next.config.mjs', "export default { basePath: '/docs' };\n"),
    specs: without('cart', 'products', 'products-id'),
    edit: (r) => removeFile(r, 'app/(shop)/layout.tsx'),
    expected: { affected: [], escalated: false, newRoutes: ['/docs/cart', '/docs/products', '/docs/products/[id]'] },
  },
  {
    name: 'a commented-out basePath is not the basePath: a spec for /docs matches the page app/docs/page.tsx (control)',
    setup: (r) => {
      writeFile(r, 'next.config.mjs', "export default {\n  // basePath: '/docs',\n  reactStrictMode: true,\n};\n");
      writeFile(r, 'app/docs/page.tsx', 'export default function Docs() {\n  return null;\n}\n');
    },
    specs: (base, r) => [...base, extraSpec(r, 'docs-page', '/docs')],
    edit: (r) => append(r, 'app/docs/page.tsx'),
    expected: { affected: ['docs-page'], escalated: false, newRoutes: [] },
  },
  {
    name: 'a next.config without a basePath leaves matching as it was (control)',
    setup: (r) => writeFile(r, 'next.config.mjs', 'export default { reactStrictMode: true };\n'),
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: ['about'], escalated: false, newRoutes: [] },
  },
  {
    name: 'a basePath that is not a string literal escalates a change that reaches a page',
    setup: (r) => writeFile(r, 'next.config.mjs', 'export default { basePath: process.env.BASE_PATH };\n'),
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: {
      affected: ALL,
      escalated: true,
      rule: 'basepath-unknown',
      detail: 'next.config.mjs sets basePath to something other than a string literal, so spec routes cannot be matched to pages',
      warning: /app\/about\/page\.tsx.*basePath/,
    },
  },
  {
    name: 'a next.config that cannot be read escalates a change that reaches a page, naming the file',
    // A directory named like the config fails the read with EISDIR; git tracks no empty directory, so the diff is only the page.
    edit: (r) => {
      mkdirSync(join(r, 'next.config.js'));
      append(r, 'app/about/page.tsx');
    },
    expected: {
      affected: ALL,
      escalated: true,
      rule: 'basepath-unknown',
      detail: 'next.config.js cannot be read, so basePath is unknown and spec routes cannot be matched to pages',
    },
  },
  {
    name: 'a shorthand basePath property escalates a change to a shared component',
    setup: (r) => writeFile(r, 'next.config.mjs', "const basePath = '/docs';\n\nexport default { basePath };\n"),
    edit: (r) => append(r, 'components/ProductCard.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'basepath-unknown' },
  },
  {
    name: 'a non-literal basePath escalates the deletion of a page',
    setup: (r) => writeFile(r, 'next.config.mjs', 'export default { basePath: process.env.BASE_PATH };\n'),
    edit: (r) => removeFile(r, 'app/about/page.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'basepath-unknown' },
  },
  {
    name: 'a non-literal basePath does not escalate a change that reaches no route and names a sources glob',
    setup: (r) => writeFile(r, 'next.config.mjs', 'export default { basePath: process.env.BASE_PATH };\n'),
    edit: (r) => append(r, 'app/api/cart/route.ts'),
    expected: { affected: ['cart'], escalated: false },
  },
  {
    name: 'a non-literal basePath does not escalate a README edit (control)',
    setup: (r) => writeFile(r, 'next.config.mjs', 'export default { basePath: process.env.BASE_PATH };\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'] },
  },

  // A spec whose route no page file serves (a rewrite, a locale prefix, a pages/ route) is selected when a page changes (final review B6).
  {
    name: 'a spec for a route no page serves is selected, with a warning, when a change reaches a page (a Next.js rewrite)',
    specs: (base, r) => [...base, extraSpec(r, 'old-about', '/old-about')],
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: {
      affected: ['about', 'old-about'],
      escalated: false,
      newRoutes: [],
      reason: { about: ['app/about/page.tsx'], 'old-about': ['app/about/page.tsx'] },
      warning: /^spec old-about \(route \/old-about\) matches no page file; --changed selected it because a change reached a page route/,
    },
  },
  {
    name: 'a spec for a route no page serves is also selected when the change reaches the page through a layout',
    specs: (base, r) => [...base, extraSpec(r, 'old-shop', '/old-shop')],
    edit: (r) => append(r, 'app/(shop)/layout.tsx'),
    expected: { affected: ['cart', 'old-shop', 'products', 'products-id'], escalated: false, warning: /spec old-shop \(route \/old-shop\)/ },
  },
  {
    name: 'a spec for a route no page serves is selected when a page is deleted',
    specs: (base, r) => [...base, extraSpec(r, 'old-about', '/old-about')],
    edit: (r) => removeFile(r, 'app/about/page.tsx'),
    expected: { affected: ['about', 'old-about'], escalated: false, warning: /spec old-about \(route \/old-about\)/ },
  },
  {
    name: 'a spec for a route no page serves is not selected by a change that reaches no page (control)',
    specs: (base, r) => [...base, extraSpec(r, 'old-about', '/old-about')],
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'], noWarning: /old-about/ },
  },
  {
    name: 'a spec with sources globs for a route no page serves keeps its own mapping and is not selected by a page change (control)',
    specs: (base, r) => [...base, extraSpec(r, 'health', '/health', ['app/api/health/**'])],
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: ['about'], escalated: false, noWarning: /health/ },
  },
  {
    name: 'a spec for a concrete URL that a dynamic page serves is not an orphan (control)',
    specs: (base, r) => [...base, extraSpec(r, 'blog-hello', '/blog/hello')],
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: ['about'], escalated: false, noWarning: /matches no page file/ },
  },

  // A config whose export is not an object literal can set basePath anywhere (final review B8).
  ...[
    ['a config re-exported from another file', 'next.config.js', "module.exports = require('../../next.base.config');\n"],
    ['a config that spreads a shared one', 'next.config.mjs', "import shared from '../shared.mjs';\n\nexport default { ...shared };\n"],
    ['a config built by a call', 'next.config.mjs', "import createConfig from '../create.mjs';\n\nexport default createConfig();\n"],
  ].map(([what, file, text]): GoldenCase => ({
    name: `basePath: ${what} escalates a change that reaches a page, instead of reading as no basePath`,
    setup: (r) => writeFile(r, file as string, text as string),
    specs: (base, r) => [...base.filter((s) => s.id !== 'about'), extraSpec(r, 'docs-about', '/docs/about')],
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: {
      affected: [...ALL.filter((id) => id !== 'about'), 'docs-about'].sort(),
      escalated: true,
      rule: 'basepath-unknown',
      detail: `${file} exports its config in a way that cannot be read as one object literal (a call, an import, a function or a spread), so basePath is unknown and spec routes cannot be matched to pages`,
      warning: /app\/about\/page\.tsx.*basePath is unknown/,
    },
  })),
  {
    name: 'basePath: the create-next-app config shape (a bound, typed, empty object) still reads as no basePath (control)',
    setup: (r) => writeFile(r, 'next.config.ts', "import type { NextConfig } from 'next';\n\nconst nextConfig: NextConfig = {};\n\nexport default nextConfig;\n"),
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: ['about'], escalated: false, newRoutes: [] },
  },
  {
    name: 'basePath: a config with an array spread in an option still reads as no basePath (control)',
    setup: (r) => writeFile(r, 'next.config.mjs', "const extra = ['mdx'];\n\nexport default { pageExtensions: ['tsx', ...extra] };\n"),
    edit: (r) => append(r, 'app/about/page.tsx'),
    expected: { affected: ['about'], escalated: false, newRoutes: [] },
  },
  {
    name: 'basePath: a config that spreads a shared one does not escalate a change that reaches no page and names a sources glob',
    setup: (r) => writeFile(r, 'next.config.mjs', "import shared from '../shared.mjs';\n\nexport default { ...shared };\n"),
    edit: (r) => append(r, 'app/api/cart/route.ts'),
    expected: { affected: ['cart'], escalated: false },
  },

  // An Astro site configured as generic (what init wrote before final review B2) is told so.
  {
    name: 'generic: a package.json that lists astro adds a warning naming the framework to set',
    framework: 'generic',
    setup: (r) => writeFile(r, 'package.json', '{ "name": "site", "devDependencies": { "astro": "5.14.0" } }\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: {
      affected: [],
      escalated: false,
      ignored: ['README.md'],
      warning: /^package\.json lists astro but the framework is "generic": src\/content Markdown and Astro pages are not mapped; set framework: 'astro' in the smokejumper config$/,
    },
  },
  {
    name: 'vite: a package.json that lists astro adds a warning naming the framework to set',
    framework: 'vite',
    setup: (r) => writeFile(r, 'package.json', '{ "name": "site", "devDependencies": { "astro": "5.14.0" } }\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'], warning: /^package\.json lists astro but the framework is "vite": / },
  },
  {
    name: 'remix: a package.json that lists astro adds the astro warning next to the no-adapter warning',
    framework: 'remix',
    setup: (r) => writeFile(r, 'package.json', '{ "name": "site", "devDependencies": { "astro": "5.14.0" } }\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'], warning: /^package\.json lists astro but the framework is "remix": / },
  },
  {
    name: 'remix: the no-adapter warning stays when a package.json lists astro',
    framework: 'remix',
    setup: (r) => writeFile(r, 'package.json', '{ "name": "site", "devDependencies": { "astro": "5.14.0" } }\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'], warning: /^framework "remix" has no dedicated adapter in v0\.1; using generic$/ },
  },
  {
    name: 'astro: a package.json that lists astro adds no framework warning (control)',
    framework: 'astro',
    setup: (r) => writeFile(r, 'package.json', '{ "name": "site", "devDependencies": { "astro": "5.14.0" } }\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'], noWarning: /astro/ },
  },
  {
    name: 'generic: a package.json that does not list astro adds no framework warning (control)',
    framework: 'generic',
    setup: (r) => writeFile(r, 'package.json', '{ "name": "site", "dependencies": { "astro-icon": "1.1.5" } }\n'),
    edit: (r) => append(r, 'README.md', '\nMore words.\n'),
    expected: { affected: [], escalated: false, ignored: ['README.md'], noWarning: /astro/ },
  },

  // The generic adapter: spec files, sources globs and global globs only.
  {
    name: 'generic: a file matched by a sources glob selects that spec',
    framework: 'generic',
    edit: (r) => append(r, 'app/api/cart/route.ts'),
    expected: { affected: ['cart'], escalated: false },
  },
  {
    name: 'generic: an unmatched source file escalates',
    framework: 'generic',
    edit: (r) => append(r, 'components/Map.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'unmapped', warning: /components\/Map\.tsx/ },
  },
  {
    name: 'generic: a deleted unmatched file escalates',
    framework: 'generic',
    edit: (r) => removeFile(r, 'app/about/page.tsx'),
    expected: { affected: ALL, escalated: true, rule: 'deleted' },
  },
  {
    name: 'generic: remix runs the generic adapter with a warning',
    framework: 'remix',
    edit: (r) => append(r, 'app/api/cart/route.ts'),
    expected: { affected: ['cart'], escalated: false, warning: /framework "remix" has no dedicated adapter in v0\.1; using generic/ },
  },
];

let repo: string;
let specs: Spec[];
const rows: string[] = [];

beforeAll(async () => {
  scrubGitEnv();
  repo = join(makeTempDir('sj-golden-'), 'next-app');
  copyTree(FIXTURE, repo);
  initRepo(repo);
  commitAll(repo, 'base');
  git(repo, 'tag', 'base');
  const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
  expect(loaded.errors).toEqual([]);
  specs = loaded.specs;
  expect(specs.map((s) => s.id).sort()).toEqual(ALL);
});

afterAll(() => {
  removeTempDirs();
  // SJ_GOLDEN_TABLE=<file> writes the case table (case, expected, result) as Markdown rows.
  const out = process.env.SJ_GOLDEN_TABLE;
  if (out) writeFileSync(out, rows.join('\n') + '\n');
});

function summary(r: Pick<ImpactResult, 'affected' | 'escalated' | 'escalations' | 'newRoutes'>): string {
  const rules = [...new Set(r.escalations.map((e) => e.rule))].join('+');
  const affected = r.escalated ? `all (${r.affected.length})` : `[${r.affected.join(', ')}]`;
  return `${affected}${r.escalated ? `, escalated ${rules}` : ''}${r.newRoutes.length ? `, newRoutes [${r.newRoutes.join(', ')}]` : ''}`;
}

function check(name: string, result: ImpactResult, expected: Expected): void {
  rows.push(
    `| ${name} | ${summary({ affected: expected.affected, escalated: expected.escalated, escalations: expected.rule ? [{ file: '', rule: expected.rule, detail: '' }] : [], newRoutes: expected.newRoutes ?? [] })} | ${summary(result)} |`,
  );
  expect(result.affected).toEqual(expected.affected);
  expect(result.escalated).toBe(expected.escalated);
  if (expected.escalated) {
    expect(result.escalations.length).toBeGreaterThan(0);
    if (expected.rule) expect(result.escalations.map((e) => e.rule)).toEqual(result.escalations.map(() => expected.rule));
  } else {
    expect(result.escalations).toEqual([]);
  }
  if (expected.newRoutes) expect(result.newRoutes).toEqual(expected.newRoutes);
  if (expected.ignored) expect(result.ignoredFiles).toEqual(expected.ignored);
  if (expected.warning) expect(result.warnings.some((w) => expected.warning!.test(w))).toBe(true);
  if (expected.noWarning) expect(result.warnings.filter((w) => expected.noWarning!.test(w))).toEqual([]);
  if (expected.reason) expect(result.reason).toEqual(expected.reason);
  if (expected.detail) expect(result.escalations.map((e) => e.detail)).toContain(expected.detail);
}

describe('computeImpact golden cases on the next-app fixture', () => {
  let n = 0;
  for (const c of CASES) {
    it(c.name, async () => {
      git(repo, 'checkout', '-q', '-f', '-B', `case-${++n}`, 'base');
      git(repo, 'clean', '-fdq');
      let base = c.base ?? 'base';
      if (c.setup) {
        c.setup(repo);
        commitAll(repo, `setup: ${c.name}`);
        base = git(repo, 'rev-parse', 'HEAD').trim();
      }
      c.edit(repo);
      if (c.commit !== false) commitAll(repo, c.name);
      const result = await computeImpact({
        projectRoot: repo,
        base,
        framework: c.framework ?? 'nextjs-app',
        specs: c.specs ? c.specs(specs, repo) : specs,
        specsDir: SPECS_DIR,
        cacheDir: CACHE_DIR,
        ...(c.ignore ? { ignore: c.ignore } : {}),
        ...(c.global ? { global: c.global } : {}),
      });
      check(c.name, result, c.expected);
    });
  }

  it('excludes the working tree with workingTree: false', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'wt-off', 'base');
    git(repo, 'clean', '-fdq');
    append(repo, 'components/Map.tsx');
    writeFile(repo, 'lib/unused.ts', 'export const unused = 1;\n');
    const result = await computeImpact({ projectRoot: repo, base: 'base', workingTree: false, framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    check('workingTree: false ignores uncommitted edits', result, { affected: [], escalated: false });
    expect(result.changedFiles).toEqual([]);
  });

  it('skips the working tree by default when head is a ref other than HEAD; an explicit workingTree wins', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'head-ref', 'base');
    git(repo, 'clean', '-fdq');
    append(repo, 'components/Map.tsx');
    commitAll(repo, 'head ref');
    writeFile(repo, 'lib/unused.ts', 'export const unused = 1;\n'); // untracked: escalates when included
    const opts = { projectRoot: repo, base: 'base', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR };
    const byRef = await computeImpact({ ...opts, head: 'head-ref' });
    check('head: a branch name (working tree skipped by default)', byRef, { affected: ['about'], escalated: false });
    expect(byRef.changedFiles).toEqual([{ path: 'components/Map.tsx', status: 'M' }]);
    const explicit = await computeImpact({ ...opts, head: 'head-ref', workingTree: true });
    check('head: a branch name, workingTree: true', explicit, { affected: ALL, escalated: true, rule: 'unmapped', warning: /lib\/unused\.ts/ });
    const byHead = await computeImpact({ ...opts, head: 'HEAD' });
    check("head: 'HEAD' (working tree included by default)", byHead, { affected: ALL, escalated: true, rule: 'unmapped' });
  });

  // A case-sensitive file system resolves './badge' to nothing, which is correct; there is nothing to select.
  it.skipIf(ts.sys.useCaseSensitiveFileNames)('selects the importers of both ./Badge and ./badge on a case-insensitive file system', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'case-variants', 'base');
    git(repo, 'clean', '-fdq');
    writeFile(repo, 'components/Badge.tsx', 'export default function Badge() {\n  return <span>new</span>;\n}\n');
    replaceIn(repo, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport Badge from '../../components/Badge';\n\nexport const badge = Badge;");
    replaceIn(repo, 'app/(shop)/cart/page.tsx', 'export default', "import Badge from '../../../components/badge';\n\nexport const badge = Badge;\n\nexport default");
    commitAll(repo, 'case variants setup');
    const base = git(repo, 'rev-parse', 'HEAD').trim();
    append(repo, 'components/Badge.tsx');
    commitAll(repo, 'edit Badge');
    const result = await computeImpact({ projectRoot: repo, base, framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    check('edit Badge.tsx, imported as ./Badge and ./badge', result, { affected: ['about', 'cart'], escalated: false });
  });

  it('reports the shape of an escalation: every spec, the escalating file under each, the detail', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'shape', 'base');
    git(repo, 'clean', '-fdq');
    append(repo, 'components/Map.tsx');
    append(repo, 'app/globals.css', '\nh2 { color: red; }\n');
    commitAll(repo, 'shape');
    const result = await computeImpact({ projectRoot: repo, base: 'base', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.changedFiles).toEqual([
      { path: 'app/globals.css', status: 'M' },
      { path: 'components/Map.tsx', status: 'M' },
    ]);
    expect(result.escalations).toEqual([{ file: 'app/globals.css', rule: 'global', detail: expect.stringMatching(/stylesheet/) }]);
    expect(result.affected).toEqual(ALL);
    expect(result.reason).toEqual({
      about: ['app/globals.css', 'components/Map.tsx'],
      'blog-slug': ['app/globals.css'],
      cart: ['app/globals.css'],
      index: ['app/globals.css'],
      products: ['app/globals.css'],
      'products-id': ['app/globals.css'],
    });
  });

  it('turns a git failure into a git-error escalation naming the base', async () => {
    const result = await computeImpact({ projectRoot: repo, base: 'no-such-base', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.escalations).toEqual([{ file: '', rule: 'git-error', detail: expect.stringContaining('no-such-base') }]);
    expect(result.affected).toEqual(ALL);
    expect(result.changedFiles).toEqual([]);
  });

  it('fails open as git-error when the project root is not in a git repository', async () => {
    const plain = join(makeTempDir('sj-golden-nogit-'), 'app');
    copyTree(FIXTURE, plain);
    const result = await computeImpact({ projectRoot: plain, base: 'main', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.escalated).toBe(true);
    expect(result.affected).toEqual(ALL);
    expect(result.escalations.map((e) => e.rule)).toEqual(['git-error']);
  });

  it('fails open as git-error in a shallow clone whose history does not reach the base', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'shallow-src', 'base');
    git(repo, 'clean', '-fdq');
    append(repo, 'components/Map.tsx');
    commitAll(repo, 'shallow source');
    const clone = join(makeTempDir('sj-golden-shallow-'), 'clone');
    git(repo, 'clone', '-q', '--depth', '1', '--branch', 'shallow-src', `file://${repo}`, clone);
    expect(git(clone, 'rev-parse', '--is-shallow-repository').trim()).toBe('true');
    const base = git(repo, 'rev-parse', 'base').trim();
    const result = await computeImpact({ projectRoot: clone, base, framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.escalated).toBe(true);
    expect(result.affected).toEqual(ALL);
    expect(result.escalations).toEqual([{ file: '', rule: 'git-error', detail: expect.stringContaining(base) }]);
  });

  it('throws on an unknown framework, listing the accepted ones', async () => {
    await expect(
      computeImpact({ projectRoot: repo, base: 'base', framework: 'nextjs', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR }),
    ).rejects.toThrow(/unknown framework "nextjs".*nextjs-app, nextjs-pages, remix, react-router, generic, astro, vite/);
  });
});

describe('computeImpact in a monorepo (project root below the git root)', () => {
  let mono: string;
  let web: string;
  let webSpecs: Spec[];

  beforeAll(async () => {
    mono = makeTempDir('sj-golden-mono-');
    web = join(mono, 'apps/web');
    copyTree(FIXTURE, web);
    writeFile(mono, 'README.md', '# Monorepo\n');
    writeFile(mono, 'packages/ui/Button.tsx', 'export const Button = () => null;\n');
    initRepo(mono);
    commitAll(mono, 'base');
    git(mono, 'tag', 'base');
    webSpecs = (await loadSpecs(join(web, SPECS_DIR), web)).specs;
  });

  const run = () => computeImpact({ projectRoot: web, base: 'base', framework: 'nextjs-app', specs: webSpecs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });

  it('ignores an ignored file outside the project root and maps the rest with project-relative paths', async () => {
    git(mono, 'checkout', '-q', '-f', '-B', 'mono-1', 'base');
    append(mono, 'README.md', '\nMore.\n');
    append(mono, 'apps/web/components/Map.tsx');
    commitAll(mono, 'mono 1');
    const result = await run();
    check('monorepo: root README.md + apps/web/components/Map.tsx', result, {
      affected: ['about'],
      escalated: false,
      ignored: ['../../README.md'],
      reason: { about: ['components/Map.tsx'] },
    });
    expect(result.changedFiles).toEqual([
      { path: 'README.md', status: 'M' },
      { path: 'apps/web/components/Map.tsx', status: 'M' },
    ]);
  });

  it('escalates a changed file outside the project root as unmapped', async () => {
    git(mono, 'checkout', '-q', '-f', '-B', 'mono-2', 'base');
    append(mono, 'packages/ui/Button.tsx');
    append(mono, 'apps/web/components/Map.tsx');
    commitAll(mono, 'mono 2');
    const result = await run();
    check('monorepo: packages/ui/Button.tsx (outside) + Map.tsx', result, {
      affected: ALL,
      escalated: true,
      rule: 'unmapped',
      warning: /\.\.\/\.\.\/packages\/ui\/Button\.tsx/,
    });
    expect(result.escalations).toEqual([{ file: '../../packages/ui/Button.tsx', rule: 'unmapped', detail: 'outside the project root' }]);
    expect(result.reason.about).toEqual(['../../packages/ui/Button.tsx', 'components/Map.tsx']);
  });
});

interface SiteCase {
  name: string;
  /** Committed on top of the base before the edit; the setup commit becomes the case's base. */
  setup?: (repo: string) => void;
  edit: (repo: string) => void;
  /** The `impact.ignore` globs of the config. */
  ignore?: string[];
  expected: Expected;
}

const SITE_FILES_ASTRO: Record<string, string> = {
  'package.json': '{ "name": "site", "version": "0.0.0" }\n',
  'astro.config.mjs': 'export default {};\n',
  'README.md': '# Site\n',
  'src/pages/index.astro': '---\n---\n<h1>Home</h1>\n',
  'src/pages/about.md': '# About\n',
  'src/pages/blog/[slug].astro': '---\n---\n<h1>Post</h1>\n',
  'src/pages/docs/intro.mdx': '# Intro\n',
  'src/components/Card.astro': '<div>card</div>\n',
  'src/content/blog/post.md': '# Post\n',
  'src/content/docs/guide.md': '# Guide\n',
  'src/content/docs/api.mdx': '# API\n',
};

const SITE_FILES_VITE: Record<string, string> = {
  'package.json': '{ "name": "app", "version": "0.0.0" }\n',
  'vite.config.ts': 'export default {};\n',
  'README.md': '# App\n',
  'index.html': '<div id="root"></div>\n',
  'src/main.tsx': "import App from './App';\n\nexport const app = App;\n",
  'src/App.tsx': 'export default function App() {\n  return null;\n}\n',
  'src/lib/format.ts': 'export const format = (n: number) => String(n);\n',
  'src/content/note.md': '# Note\n',
};

/** Runs each case on a fresh branch of a small temp repo built from `files`, with one spec per `routes` entry. */
function describeSite(
  framework: string,
  files: Record<string, string>,
  routes: Record<string, { route: string; sources?: string[]; url?: string }>,
  cases: SiteCase[],
  label = framework,
): void {
  describe(`computeImpact with framework ${label}`, () => {
    let site: string;
    let siteSpecs: Spec[];

    beforeAll(() => {
      scrubGitEnv();
      site = makeTempDir(`sj-golden-${framework}-`);
      for (const [rel, content] of Object.entries(files)) writeFile(site, rel, content);
      initRepo(site);
      commitAll(site, 'base');
      git(site, 'tag', 'base');
      siteSpecs = Object.entries(routes).map(([id, { route, sources, url }]) => extraSpec(site, id, route, sources, url));
    });

    const run = (base = 'base', ignore?: string[]) =>
      computeImpact({ projectRoot: site, base, framework, specs: siteSpecs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR, ...(ignore ? { ignore } : {}) });
    let n = 0;

    for (const c of cases) {
      it(c.name, async () => {
        git(site, 'checkout', '-q', '-f', '-B', `site-${++n}`, 'base');
        git(site, 'clean', '-fdq');
        let base = 'base';
        if (c.setup) {
          c.setup(site);
          commitAll(site, `setup: ${c.name}`);
          base = git(site, 'rev-parse', 'HEAD').trim();
        }
        c.edit(site);
        commitAll(site, c.name);
        check(`${framework}: ${c.name}`, await run(base, c.ignore), c.expected);
      });
    }

    it('adds no "no dedicated adapter" warning', async () => {
      git(site, 'checkout', '-q', '-f', '-B', 'site-warn', 'base');
      git(site, 'clean', '-fdq');
      append(site, 'README.md');
      commitAll(site, 'readme');
      const result = await run();
      expect(result.warnings).toEqual([]);
    });
  });
}

const ASTRO_IDS = ['about', 'blog-post', 'home', 'intro'];

describeSite(
  'astro',
  SITE_FILES_ASTRO,
  {
    home: { route: '/' },
    about: { route: '/about' },
    'blog-post': { route: '/blog/[slug]', url: '/blog/hello' },
    intro: { route: '/docs/intro', sources: ['src/content/docs/**'] },
  },
  [
    {
      name: 'edit a Markdown page selects the spec of its route',
      edit: (r) => append(r, 'src/pages/about.md', '\nMore words.\n'),
      expected: { affected: ['about'], escalated: false, ignored: [], newRoutes: [], reason: { about: ['src/pages/about.md'] } },
    },
    {
      name: 'edit an MDX page selects the spec of its route',
      edit: (r) => append(r, 'src/pages/docs/intro.mdx', '\nMore words.\n'),
      expected: { affected: ['intro'], escalated: false, ignored: [] },
    },
    {
      name: 'edit the index page selects the spec of /',
      edit: (r) => append(r, 'src/pages/index.astro', '\n<p>new</p>\n'),
      expected: { affected: ['home'], escalated: false },
    },
    {
      name: 'edit a dynamic page selects the spec written for its pattern',
      edit: (r) => append(r, 'src/pages/blog/[slug].astro', '\n<p>new</p>\n'),
      expected: { affected: ['blog-post'], escalated: false },
    },
    {
      name: 'a new Markdown page with no spec is a new route',
      edit: (r) => writeFile(r, 'src/pages/pricing.md', '# Pricing\n'),
      expected: { affected: [], escalated: false, newRoutes: ['/pricing'], ignored: [] },
    },
    {
      name: 'deleting a Markdown page selects the spec of its route',
      edit: (r) => removeFile(r, 'src/pages/about.md'),
      expected: { affected: ['about'], escalated: false, ignored: [] },
    },
    {
      name: 'a README edit selects nothing (control)',
      edit: (r) => append(r, 'README.md', '\nMore words.\n'),
      expected: { affected: [], escalated: false, ignored: ['README.md'] },
    },
    {
      name: 'a component the graph cannot link to a page falls open to every spec',
      edit: (r) => append(r, 'src/components/Card.astro', '\n<p>new</p>\n'),
      expected: { affected: ASTRO_IDS, escalated: true, rule: 'unmapped', warning: /src\/components\/Card\.astro/ },
    },
    {
      name: 'a content collection entry no sources glob names escalates as unmapped, not ignored',
      edit: (r) => append(r, 'src/content/blog/post.md', '\nMore words.\n'),
      expected: { affected: ASTRO_IDS, escalated: true, ignored: [], rule: 'unmapped', warning: /src\/content\/blog\/post\.md/ },
    },
    {
      name: 'a content collection entry a sources glob names selects that spec only',
      edit: (r) => append(r, 'src/content/docs/guide.md', '\nMore words.\n'),
      expected: { affected: ['intro'], escalated: false, ignored: [], reason: { intro: ['src/content/docs/guide.md'] } },
    },
    {
      name: 'an MDX content collection entry a sources glob names selects that spec only',
      edit: (r) => append(r, 'src/content/docs/api.mdx', '\nMore words.\n'),
      expected: { affected: ['intro'], escalated: false, ignored: [] },
    },
    // The graph does not read .astro files, so a walk cannot narrow a non-page change (final review B1).
    {
      name: 'a component that one MDX page and one .astro page import escalates as unmapped, never selecting only the MDX page',
      setup: (r) => {
        writeFile(r, 'src/pages/docs/intro.mdx', "import Card from '../../components/Card.astro';\n\n# Intro\n\n<Card />\n");
        writeFile(r, 'src/pages/index.astro', "---\nimport Card from '../components/Card.astro';\n---\n<h1>Home</h1>\n<Card />\n");
      },
      edit: (r) => append(r, 'src/components/Card.astro', '\n<p>new</p>\n'),
      expected: {
        affected: ASTRO_IDS,
        escalated: true,
        rule: 'unmapped',
        ignored: [],
        detail: "reaches no route the import graph can fully see (it does not read .astro files), and no spec's sources glob matches it",
        warning: /src\/components\/Card\.astro/,
      },
    },
    {
      name: 'a util that an MDX page and a .astro component import escalates as unmapped',
      setup: (r) => {
        writeFile(r, 'src/lib/format.ts', 'export const format = (n: number) => String(n);\n');
        writeFile(r, 'src/pages/docs/intro.mdx', "import { format } from '../../lib/format';\n\n# Intro {format(1)}\n");
        writeFile(r, 'src/components/Card.astro', "---\nimport { format } from '../lib/format';\n---\n<div>{format(2)}</div>\n");
      },
      edit: (r) => append(r, 'src/lib/format.ts'),
      expected: { affected: ASTRO_IDS, escalated: true, rule: 'unmapped', ignored: [], warning: /src\/lib\/format\.ts/ },
    },
    {
      name: 'editing a page still selects its own spec and the page that imports it (control: a page is mapped)',
      setup: (r) => {
        writeFile(r, 'src/pages/docs/intro.mdx', "import Home from '../index.astro';\n\n# Intro\n");
      },
      edit: (r) => append(r, 'src/pages/index.astro', '\n<p>new</p>\n'),
      expected: { affected: ['home', 'intro'], escalated: false, ignored: [] },
    },
    // Ignore globs do not hide what .astro files import (the graph is blind to them): final review B1, ignored-file gap.
    {
      name: 'a Markdown file under src that only a .astro page imports escalates as unmapped, not ignored',
      setup: (r) => {
        writeFile(r, 'src/data/faq.md', '# FAQ\n');
        writeFile(r, 'src/pages/faq.astro', "---\nimport Faq from '../data/faq.md';\n---\n<Faq />\n");
      },
      edit: (r) => append(r, 'src/data/faq.md', '\nMore words.\n'),
      expected: { affected: ASTRO_IDS, escalated: true, rule: 'unmapped', ignored: [], warning: /src\/data\/faq\.md/ },
    },
    {
      name: 'a test mock that a util imports, which only a .astro component imports, escalates as unmapped, not ignored',
      setup: (r) => {
        writeFile(r, 'tests/mocks/data.ts', 'export const rows = [1, 2];\n');
        writeFile(r, 'src/lib/util.ts', "import { rows } from '../../tests/mocks/data';\n\nexport const count = rows.length;\n");
        writeFile(r, 'src/components/Card.astro', "---\nimport { count } from '../lib/util';\n---\n<div>{count}</div>\n");
      },
      edit: (r) => append(r, 'tests/mocks/data.ts'),
      expected: { affected: ASTRO_IDS, escalated: true, rule: 'unmapped', ignored: [], warning: /tests\/mocks\/data\.ts/ },
    },
    // P16 item 2: with a tsconfig that cannot be read the importer check is skipped, so the file must escalate through the existing rule.
    {
      name: 'a tsconfig that does not parse escalates a Markdown file outside src that a code file imports',
      setup: (r) => {
        writeFile(r, 'tsconfig.json', '{ "compilerOptions": { "paths": ');
        writeFile(r, 'docs/terms.md', '# Terms\n');
        writeFile(r, 'src/lib/terms.ts', "import terms from '../../docs/terms.md?raw';\n\nexport default terms;\n");
      },
      edit: (r) => append(r, 'docs/terms.md', '\nMore words.\n'),
      expected: { affected: ASTRO_IDS, escalated: true, rule: 'tsconfig-unreadable', ignored: [], warning: /tsconfig\.json/ },
    },
    {
      name: 'a test mock that only a test file imports stays ignored (control)',
      setup: (r) => {
        writeFile(r, 'tests/mocks/only.ts', 'export const rows = [1, 2];\n');
        writeFile(r, 'src/lib/util.test.ts', "import { rows } from '../../tests/mocks/only';\n\nexport const count = rows.length;\n");
      },
      edit: (r) => append(r, 'tests/mocks/only.ts'),
      expected: { affected: [], escalated: false, ignored: ['tests/mocks/only.ts'] },
    },
    {
      name: 'a Markdown file in a test folder under src stays ignored (control)',
      setup: (r) => writeFile(r, 'src/__tests__/notes.md', '# Notes\n'),
      edit: (r) => append(r, 'src/__tests__/notes.md', '\nMore words.\n'),
      expected: { affected: [], escalated: false, ignored: ['src/__tests__/notes.md'] },
    },
    {
      name: 'a Markdown file under src that the impact.ignore of the config names stays ignored',
      ignore: ['src/notes/**'],
      setup: (r) => writeFile(r, 'src/notes/todo.md', '# Todo\n'),
      edit: (r) => append(r, 'src/notes/todo.md', '\nMore words.\n'),
      expected: { affected: [], escalated: false, ignored: ['src/notes/todo.md'] },
    },
    {
      name: 'the same Markdown file under src escalates as unmapped when the config names no ignore for it (control)',
      setup: (r) => writeFile(r, 'src/notes/todo.md', '# Todo\n'),
      edit: (r) => append(r, 'src/notes/todo.md', '\nMore words.\n'),
      expected: { affected: ASTRO_IDS, escalated: true, rule: 'unmapped', ignored: [], warning: /src\/notes\/todo\.md/ },
    },
    {
      name: 'a Markdown file outside src stays ignored (control)',
      setup: (r) => writeFile(r, 'notes/todo.md', '# Todo\n'),
      edit: (r) => append(r, 'notes/todo.md', '\nMore words.\n'),
      expected: { affected: [], escalated: false, ignored: ['notes/todo.md'] },
    },
    // astro.config.* is a global file (final review B5): a plugin it imports rewrites every Markdown page.
    {
      name: 'a plugin that astro.config.mjs and one MDX page import escalates as global',
      setup: (r) => {
        writeFile(r, 'src/plugins/remark-toc.mjs', 'export default function remarkToc() {\n  return (tree) => tree;\n}\n');
        writeFile(r, 'astro.config.mjs', "import remarkToc from './src/plugins/remark-toc.mjs';\n\nexport default { markdown: { remarkPlugins: [remarkToc] } };\n");
        writeFile(r, 'src/pages/docs/intro.mdx', "import note from '../../plugins/remark-toc.mjs';\n\n# Intro\n");
      },
      edit: (r) => append(r, 'src/plugins/remark-toc.mjs'),
      expected: {
        affected: ASTRO_IDS,
        escalated: true,
        rule: 'global',
        detail: 'reaches astro.config.mjs, which matches the global pattern "astro.config.*"',
      },
    },
    {
      name: 'editing astro.config.mjs escalates as global',
      edit: (r) => append(r, 'astro.config.mjs', '// edited\n'),
      expected: { affected: ASTRO_IDS, escalated: true, rule: 'global', detail: 'matches the global pattern "astro.config.*"' },
    },
  ],
);

// A Markdown file under src that a .astro page may render is kept, and a spec's sources glob narrows it to that spec (D192).
describeSite(
  'astro',
  SITE_FILES_ASTRO,
  {
    home: { route: '/' },
    faq: { route: '/faq', sources: ['src/data/**'] },
  },
  [
    {
      name: 'a Markdown file under src that a sources glob names selects that spec only',
      setup: (r) => writeFile(r, 'src/data/faq.md', '# FAQ\n'),
      edit: (r) => append(r, 'src/data/faq.md', '\nMore words.\n'),
      expected: { affected: ['faq'], escalated: false, ignored: [], reason: { faq: ['src/data/faq.md'] } },
    },
  ],
  'astro with a sources glob on Markdown under src',
);

// Astro's base option (final review B7): the GitHub Pages setup, where plan writes /repo/about.
const SITE_FILES_ASTRO_BASE = (config: string): Record<string, string> => ({
  'package.json': '{ "name": "site", "version": "0.0.0" }\n',
  'astro.config.mjs': config,
  'README.md': '# Site\n',
  'src/pages/index.astro': '---\n---\n<h1>Home</h1>\n',
  'src/pages/about.astro': '---\n---\n<h1>About</h1>\n',
});
const ASTRO_BASE_SPECS = { home: { route: '/repo' }, about: { route: '/repo/about' } };

describeSite(
  'astro',
  SITE_FILES_ASTRO_BASE("export default { base: '/repo' };\n"),
  ASTRO_BASE_SPECS,
  [
    {
      name: 'a page is matched to the spec written for its route under the base',
      edit: (r) => append(r, 'src/pages/about.astro', '\n<p>new</p>\n'),
      expected: { affected: ['about'], escalated: false, newRoutes: [], reason: { about: ['src/pages/about.astro'] } },
    },
    {
      name: 'the index page is matched to the spec of the bare base',
      edit: (r) => append(r, 'src/pages/index.astro', '\n<p>new</p>\n'),
      expected: { affected: ['home'], escalated: false, newRoutes: [] },
    },
    {
      name: 'a new page with no spec is reported as a new route under the base',
      edit: (r) => writeFile(r, 'src/pages/pricing.astro', '---\n---\n<h1>Pricing</h1>\n'),
      expected: { affected: [], escalated: false, newRoutes: ['/repo/pricing'] },
    },
  ],
  'astro with base /repo',
);

describeSite(
  'astro',
  SITE_FILES_ASTRO_BASE('export default { base: process.env.BASE };\n'),
  ASTRO_BASE_SPECS,
  [
    {
      name: 'a base that is not a string literal escalates a change that reaches a page',
      edit: (r) => append(r, 'src/pages/about.astro', '\n<p>new</p>\n'),
      expected: {
        affected: ['about', 'home'],
        escalated: true,
        rule: 'basepath-unknown',
        detail: 'astro.config.mjs sets base to something other than a string literal, so spec routes cannot be matched to pages',
        warning: /src\/pages\/about\.astro.*base/,
      },
    },
    {
      name: 'a base that is not a string literal does not escalate a README edit (control)',
      edit: (r) => append(r, 'README.md', '\nMore words.\n'),
      expected: { affected: [], escalated: false, ignored: ['README.md'] },
    },
  ],
  'astro with a base that is not a literal',
);

describeSite(
  'astro',
  SITE_FILES_ASTRO_BASE('export default {};\n'),
  { home: { route: '/' }, about: { route: '/about' }, 'about-en': { route: '/en/about' } },
  [
    {
      name: 'a spec for the default-locale route no page file serves is selected, with a warning, when a page changes (final review B6)',
      edit: (r) => append(r, 'src/pages/about.astro', '\n<p>new</p>\n'),
      expected: {
        affected: ['about', 'about-en'],
        escalated: false,
        warning: /^spec about-en \(route \/en\/about\) matches no page file/,
      },
    },
  ],
  'astro with a locale-prefixed spec',
);

describeSite(
  'vite',
  SITE_FILES_VITE,
  { home: { route: '/', sources: ['src/App.tsx'] }, settings: { route: '/settings' } },
  [
    {
      name: 'edit index.html escalates as global',
      edit: (r) => append(r, 'index.html', '<!-- edited -->\n'),
      expected: { affected: ['home', 'settings'], escalated: true, rule: 'global' },
    },
    {
      name: 'edit src/main.tsx escalates as global',
      edit: (r) => append(r, 'src/main.tsx'),
      expected: { affected: ['home', 'settings'], escalated: true, rule: 'global' },
    },
    {
      name: 'edit a file a sources glob matches selects that spec only',
      edit: (r) => append(r, 'src/App.tsx'),
      expected: { affected: ['home'], escalated: false, reason: { home: ['src/App.tsx'] } },
    },
    {
      name: 'edit a source file no sources glob matches escalates as unmapped',
      edit: (r) => append(r, 'src/lib/format.ts'),
      expected: { affected: ['home', 'settings'], escalated: true, rule: 'unmapped', warning: /src\/lib\/format\.ts/ },
    },
    {
      name: 'a README edit selects nothing (control)',
      edit: (r) => append(r, 'README.md', '\nMore words.\n'),
      expected: { affected: [], escalated: false, ignored: ['README.md'] },
    },
    {
      name: 'a Markdown file under src/content is still ignored (the content-collection rule is astro only)',
      edit: (r) => append(r, 'src/content/note.md', '\nMore words.\n'),
      expected: { affected: [], escalated: false, ignored: ['src/content/note.md'] },
    },
    // Without a graph walk, an ignored file an app file imports is still source (final review B10).
    {
      name: 'a Markdown file that app code imports with ?raw escalates as unmapped, not ignored',
      setup: (r) => {
        writeFile(r, 'src/content/changelog.md', '# Changelog\n');
        writeFile(r, 'src/App.tsx', "import changelog from './content/changelog.md?raw';\n\nexport default function App() {\n  return changelog;\n}\n");
      },
      edit: (r) => append(r, 'src/content/changelog.md', '\nMore words.\n'),
      expected: { affected: ['home', 'settings'], escalated: true, rule: 'unmapped', ignored: [], warning: /src\/content\/changelog\.md/ },
    },
    {
      name: 'a tsconfig that does not parse escalates a Markdown file that app code imports with ?raw',
      setup: (r) => {
        writeFile(r, 'tsconfig.json', '{ "compilerOptions": { "paths": ');
        writeFile(r, 'src/content/changelog.md', '# Changelog\n');
        writeFile(r, 'src/App.tsx', "import changelog from './content/changelog.md?raw';\n\nexport default function App() {\n  return changelog;\n}\n");
      },
      edit: (r) => append(r, 'src/content/changelog.md', '\nMore words.\n'),
      expected: { affected: ['home', 'settings'], escalated: true, rule: 'tsconfig-unreadable', ignored: [], warning: /tsconfig\.json/ },
    },
    {
      name: 'a Markdown file that app code imports through an ignored file still escalates as unmapped',
      setup: (r) => {
        writeFile(r, 'src/content/changelog.md', '# Changelog\n');
        writeFile(r, 'tests/changelog.ts', "import changelog from '../src/content/changelog.md?raw';\n\nexport default changelog;\n");
        writeFile(r, 'src/lib/format.ts', "import changelog from '../../tests/changelog';\n\nexport const format = () => changelog;\n");
      },
      edit: (r) => append(r, 'src/content/changelog.md', '\nMore words.\n'),
      expected: { affected: ['home', 'settings'], escalated: true, rule: 'unmapped', ignored: [] },
    },
    {
      name: 'a Markdown file that only a test file imports is still ignored (control)',
      setup: (r) => {
        writeFile(r, 'src/content/changelog.md', '# Changelog\n');
        writeFile(r, 'src/changelog.test.ts', "import changelog from './content/changelog.md?raw';\n\nexport const text = changelog;\n");
      },
      edit: (r) => append(r, 'src/content/changelog.md', '\nMore words.\n'),
      expected: { affected: [], escalated: false, ignored: ['src/content/changelog.md'] },
    },
    // vite.config.* and svelte.config.* are global files (final review B5).
    {
      name: 'editing vite.config.ts escalates as global',
      edit: (r) => append(r, 'vite.config.ts', '// edited\n'),
      expected: { affected: ['home', 'settings'], escalated: true, rule: 'global', detail: 'matches the global pattern "vite.config.*"' },
    },
    {
      name: 'editing svelte.config.js escalates as global',
      setup: (r) => writeFile(r, 'svelte.config.js', 'export default {};\n'),
      edit: (r) => append(r, 'svelte.config.js', '// edited\n'),
      expected: { affected: ['home', 'settings'], escalated: true, rule: 'global', detail: 'matches the global pattern "svelte.config.*"' },
    },
  ],
);
