import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeFile, writeFile } from './helpers';
import { ALL, append, CALLOUT, extraSpec, replaceIn, type GoldenCase } from './golden-shared';

export const HINT_CASES: GoldenCase[] = [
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
    name: 'an exception in ignore takes back a built-in entry, and hides no other change',
    ignore: ['lib/**', '!docs/**'],
    setup: (r) => writeFile(r, 'docs/openapi.json', '{}\n'),
    edit: (r) => {
      append(r, 'docs/openapi.json', '\n');
      append(r, 'README.md', '\nMore words.\n');
    },
    expected: { affected: ALL, escalated: true, rule: 'unmapped', ignored: ['README.md'] },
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
];
