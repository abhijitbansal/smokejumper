import picomatch from 'picomatch';

/**
 * Content pages: Markdown and Astro files that are pages by where they live. They are never
 * ignored as docs, whatever the framework (an adapter that cannot map one escalates it).
 */
export const CONTENT_PAGE_GLOBS: readonly string[] = ['app/**/page.{md,mdx}', 'src/app/**/page.{md,mdx}', 'src/pages/**/*.{md,mdx,astro}'];

/**
 * Changes to these never select a spec, unless the file is something a spec `sources` glob names,
 * a file a page imports (reached by the import graph) or a content page. Tested against
 * project-relative paths (repo-relative outside the project).
 */
export const MARKDOWN_IGNORE = '**/*.md';

export const BUILT_IN_IGNORE: readonly string[] = [
  MARKDOWN_IGNORE,
  'docs/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/__tests__/**',
  'test/**',
  'tests/**',
  'e2e/**',
  '.github/**',
  'LICENSE*',
  '.gitignore',
  '.vscode/**',
  '.claude/**',
  '.cursor/**',
  '.agents/**',
  '.smokejumper/runs/**',
  // the route list the bootstrap skill writes for `plan --pack --routes-file`; it holds no code
  '.smokejumper/routes.txt',
];

/**
 * Changes to these run every spec. So does any .css/.scss/.sass/.less file that is not a CSS
 * module (`*.module.*`), and whatever the adapter classifies as root-layout or global.
 */
export const BUILT_IN_GLOBAL: readonly string[] = [
  'package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'tailwind.config.*',
  'postcss.config.*',
  'next.config.*',
  'astro.config.*',
  'vite.config.*',
  'svelte.config.*',
  'middleware.*',
  'src/middleware.*',
  'instrumentation.*',
  '.env*',
  'tsconfig*.json',
  'smokejumper.config.*',
];

/**
 * Returns the first glob that matches a path, or null. Parentheses and brackets also match
 * literally, so route groups and dynamic segments can be written as they are on disk
 * (`app/(shop)/api/**`), where picomatch alone would read `(shop)` as a group.
 */
export function globMatcher(globs: readonly string[]): (path: string) => string | null {
  const tests = globs.map((glob) => {
    const plain = picomatch(glob, { dot: true });
    const escaped = glob.replace(/[()[\]]/g, '\\$&');
    const literal = escaped === glob ? null : picomatch(escaped, { dot: true });
    return { glob, test: (path: string) => plain(path) || (literal !== null && literal(path)) };
  });
  return (path) => tests.find((t) => t.test(path))?.glob ?? null;
}
