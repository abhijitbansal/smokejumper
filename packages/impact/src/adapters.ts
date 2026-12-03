import type { EntryClassification, FrameworkAdapter } from './types';

// Special files of the App Router: https://nextjs.org/docs/app/api-reference/file-conventions
const SPECIAL_EXTENSIONS = new Set(['tsx', 'ts', 'jsx', 'js', 'mdx']);
const CODE_EXTENSIONS = new Set(['tsx', 'ts', 'jsx', 'js']);
const LAYOUT_NAMES = new Set(['layout', 'template', 'loading', 'error', 'not-found', 'default', 'forbidden', 'unauthorized']);
const METADATA_IMAGE = /^(?:icon|apple-icon|opengraph-image|twitter-image)\d*$/;
const IMAGE_EXTENSIONS = new Set(['ico', 'jpg', 'jpeg', 'png', 'gif', 'svg', 'webp']);
// middleware (proxy since Next.js 16) and instrumentation run for every route.
const GLOBAL_FILE = /^(?:src\/)?(?:middleware|proxy|instrumentation|instrumentation-client)\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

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
    return dir === undefined ? null : classifyInAppDir(dir, relPath);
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

/** Classifies nothing: impact falls back to spec files, sources globs and global escalation. */
export const genericAdapter: FrameworkAdapter = {
  name: 'generic',
  classify: () => null,
  routeOfPage: () => null,
};
