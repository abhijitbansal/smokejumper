import type { EntryClassification, FrameworkAdapter } from './types';

// Special files of the App Router: https://nextjs.org/docs/app/api-reference/file-conventions
const SPECIAL_EXTENSIONS = new Set(['tsx', 'ts', 'jsx', 'js', 'mdx']);
const CODE_EXTENSIONS = new Set(['tsx', 'ts', 'jsx', 'js']);
const LAYOUT_NAMES = new Set(['layout', 'template', 'loading', 'error', 'not-found', 'default', 'forbidden', 'unauthorized']);
const METADATA_IMAGE = /^(?:icon|apple-icon|opengraph-image|twitter-image)\d*$/;
const IMAGE_EXTENSIONS = new Set(['ico', 'jpg', 'jpeg', 'png', 'gif', 'svg', 'webp']);
// middleware (proxy since Next.js 16) and instrumentation run for every route. mdx-components is
// injected into every MDX page, so nothing imports it and the graph could never reach it.
const GLOBAL_FILE =
  /^(?:src\/)?(?:middleware|proxy|instrumentation|instrumentation-client|mdx-components)\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

// A Pages Router file (`pages/` or `src/pages/`): the adapter maps only the App Router, so it cannot say which route one serves.
const PAGES_ROUTER_FILE = /^(?:src\/)?pages\/.+\.(?:tsx|ts|jsx|js|mdx|md)$/;

function isMetadata(name: string, ext: string, atRoot: boolean): boolean {
  if (METADATA_IMAGE.test(name)) {
    if (CODE_EXTENSIONS.has(ext) || IMAGE_EXTENSIONS.has(ext)) return true;
    return ext === 'alt.txt' && /^(?:opengraph|twitter)-image/.test(name);
  }
  switch (name) {
    case 'favicon':
      return ext === 'ico' && atRoot;
    case 'sitemap':
      return ext === 'xml' || CODE_EXTENSIONS.has(ext);
    case 'robots':
      return ext === 'txt' || CODE_EXTENSIONS.has(ext);
    case 'manifest':
      return ext === 'json' || ext === 'webmanifest' || CODE_EXTENSIONS.has(ext);
    default:
      return false;
  }
}

/**
 * URL pattern of an app-relative directory: route groups `(x)` and parallel slots `@x` are
 * dropped, dynamic segments kept, and an intercepting segment (`(.)x`, `(..)x`, `(..)(..)x`,
 * `(...)x`) is resolved to the route it intercepts.
 */
function routeOf(dirs: readonly string[]): string {
  const out: string[] = [];
  for (const seg of dirs) {
    if (seg.startsWith('@')) continue;
    const intercept = /^((?:\(\.{1,3}\))+)(.*)$/.exec(seg);
    if (intercept) {
      const markers = intercept[1] ?? '';
      if (markers === '(...)') out.length = 0;
      else out.splice(Math.max(0, out.length - (markers.match(/\(\.\.\)/g) ?? []).length));
      if (intercept[2]) out.push(intercept[2]);
      continue;
    }
    if (/^\(.*\)$/.test(seg)) continue;
    out.push(seg);
  }
  return `/${out.join('/')}`;
}

function classifyInAppDir(appDir: string, relPath: string): EntryClassification | null {
  const dirs = relPath.slice(appDir.length + 1).split('/');
  const file = dirs.pop() ?? '';
  if (dirs.some((d) => d.startsWith('_'))) return null; // private folders are not routed
  const dot = file.indexOf('.');
  if (dot <= 0) return null;
  const name = file.slice(0, dot);
  const ext = file.slice(dot + 1);
  const atRoot = dirs.length === 0;
  const route = routeOf(dirs);

  // A Markdown page (page.md) is a content page; a layout or special file is never Markdown.
  if (name === 'page' && ext === 'md') return { kind: 'page', route };
  if (SPECIAL_EXTENSIONS.has(ext)) {
    if (name === 'page') return { kind: 'page', route };
    if (name === 'global-error') return atRoot ? { kind: 'root-layout' } : null;
    if (LAYOUT_NAMES.has(name)) {
      // A slot's default renders for every route under the directory that holds the slot.
      const slot = name === 'default' ? dirs.findIndex((d) => d.startsWith('@')) : -1;
      const covered = slot === -1 ? dirs : dirs.slice(0, slot);
      return covered.length === 0 ? { kind: 'root-layout' } : { kind: 'layout', coversDir: `${appDir}/${covered.join('/')}` };
    }
  }
  if (name === 'route' && CODE_EXTENSIONS.has(ext)) return { kind: 'api', route };
  if (isMetadata(name, ext, atRoot)) return { kind: 'metadata', route };
  return null;
}

/**
 * Next.js App Router adapter for one app directory (`app` or `src/app`). Without an argument
 * both are accepted; computeImpact passes the one that exists.
 */
export function createNextjsAppAdapter(appDir?: string): FrameworkAdapter {
  const appDirs = appDir === undefined ? ['app', 'src/app'] : [appDir.replace(/^\.\/+|\/+$/g, '')];
  const classify = (relPath: string): EntryClassification | null => {
    if (GLOBAL_FILE.test(relPath)) return { kind: 'global' };
    const dir = appDirs.find((d) => relPath.startsWith(`${d}/`));
    if (dir !== undefined) return classifyInAppDir(dir, relPath);
    return PAGES_ROUTER_FILE.test(relPath) ? { kind: 'unroutable' } : null;
  };
  return {
    name: 'nextjs-app',
    classify,
    routeOfPage(relPath) {
      const entry = classify(relPath);
      return entry?.kind === 'page' ? (entry.route ?? null) : null;
    },
  };
}

export const nextjsAppAdapter: FrameworkAdapter = createNextjsAppAdapter();

// Astro file-based routing: https://docs.astro.build/en/guides/routing/
const ASTRO_PAGE = /^src\/pages\/(.+)\.(?:astro|md|mdx)$/;

/** The route of an Astro page file, or null: `index` is its directory, `[slug]` and `[...slug]` stay, a `_` segment is not routed. */
function astroRoute(relPath: string): string | null {
  const match = ASTRO_PAGE.exec(relPath);
  if (match === null) return null;
  const segments = (match[1] as string).split('/');
  if (segments.some((segment) => segment.startsWith('_'))) return null;
  if (segments[segments.length - 1] === 'index') segments.pop();
  return `/${segments.join('/')}`;
}

/**
 * Astro: `.astro`, `.md` and `.mdx` files under `src/pages` are pages. Components and layouts
 * are not classified, and the import graph does not read `.astro` files (`partialImportGraph`),
 * so a change to anything but a page falls open to every spec unless a `sources` glob matches it
 * (a walk that reached an MDX page would miss the `.astro` pages that import the same file).
 * Content collections (`src/content`) are rendered through `getCollection`, which the graph cannot
 * see, so their Markdown is never ignored: a `sources` glob narrows it, else it escalates.
 */
export const astroAdapter: FrameworkAdapter = {
  name: 'astro',
  partialImportGraph: true,
  contentGlobs: ['src/content/**/*.{md,mdx}'],
  classify(relPath) {
    const route = astroRoute(relPath);
    return route === null ? null : { kind: 'page', route };
  },
  routeOfPage: astroRoute,
};

const VITE_GLOBAL = /^(?:index\.html|src\/main\.[^/]+)$/;

/** Vite (a single-page app): generic, plus the HTML entry and `src/main.*`, which load every page, as global. */
export const viteAdapter: FrameworkAdapter = {
  name: 'vite',
  mapsRoutes: false,
  classify: (relPath) => (VITE_GLOBAL.test(relPath) ? { kind: 'global' } : null),
  routeOfPage: () => null,
};

/** Classifies nothing: impact falls back to spec files, sources globs and global escalation. */
export const genericAdapter: FrameworkAdapter = {
  name: 'generic',
  mapsRoutes: false,
  classify: () => null,
  routeOfPage: () => null,
};
