import { type Spec } from '@smokejumper/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeImpact } from '../src/index';
import { append, CACHE_DIR, check, extraSpec, SPECS_DIR, writeGoldenTable, type SiteCase } from './golden-shared';
import { commitAll, git, initRepo, makeTempDir, removeFile, removeTempDirs, scrubGitEnv, writeFile } from './helpers';

afterAll(() => {
  removeTempDirs();
  writeGoldenTable('.sites');
});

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

/** A temp git repo of `files` tagged `base`, with one spec per `routes` entry. */
function createSite(
  framework: string,
  files: Record<string, string>,
  routes: Record<string, { route: string; sources?: string[]; url?: string }>,
): { site: string; siteSpecs: Spec[] } {
  scrubGitEnv();
  const site = makeTempDir(`sj-golden-${framework}-`);
  for (const [rel, content] of Object.entries(files)) writeFile(site, rel, content);
  initRepo(site);
  commitAll(site, 'base');
  git(site, 'tag', 'base');
  const siteSpecs = Object.entries(routes).map(([id, { route, sources, url }]) => extraSpec(site, id, route, sources, url));
  return { site, siteSpecs };
}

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
      ({ site, siteSpecs } = createSite(framework, files, routes));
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
