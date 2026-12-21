import { moveFile, removeFile, writeFile } from './helpers';
import { ALL, append, CACHE_DIR, extraSpec, PAGE, replaceIn, SPECS_DIR, without, type GoldenCase } from './golden-shared';

export const PAGE_CASES: GoldenCase[] = [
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
];
