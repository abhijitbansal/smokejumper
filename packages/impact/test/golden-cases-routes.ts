import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { removeFile, writeFile } from './helpers';
import { ALL, append, CALLOUT, extraSpec, PAGE, replaceIn, without, type GoldenCase } from './golden-shared';

export const ROUTE_CASES: GoldenCase[] = [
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
