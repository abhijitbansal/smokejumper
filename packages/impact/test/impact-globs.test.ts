import { describe, expect, it } from 'vitest';
import { BUILT_IN_GLOBAL, BUILT_IN_IGNORE, CONTENT_PAGE_GLOBS, globMatcher } from '../src/impact-globs';

describe('globMatcher', () => {
  it.each<[string[], string, string]>([
    [['app/(shop)/**', 'app/**'], 'app/(shop)/cart/page.tsx', 'app/(shop)/**'],
    [['app/blog/[...slug]/**'], 'app/blog/[...slug]/page.tsx', 'app/blog/[...slug]/**'],
    [['lib/*.[jt]s'], 'lib/price.ts', 'lib/*.[jt]s'],
    [['**/*.ts'], '.storybook/preview.ts', '**/*.ts'],
    [['app/(shop)/**'], 'app/(shop)/.well-known/route.ts', 'app/(shop)/**'],
  ])('%j matches %s as %s', (globs, path, glob) => {
    expect(globMatcher(globs)(path)).toBe(glob);
  });

  // A route group and a pattern group in one glob, and an extglob that starts with "!".
  it.each<[string, string, boolean]>([
    ['app/(shop)/**/*.@(ts|tsx)', 'app/(shop)/cart/page.tsx', true],
    ['app/(shop)/**/*.@(ts|tsx)', 'app/(shop)/cart/page.css', false],
    ['app/(shop)/[id]/*.[jt]s', 'app/(shop)/[id]/price.ts', true],
    ['app/(.)photo/**/*.@(ts|tsx)', 'app/(.)photo/[id]/page.tsx', true],
    ['src/pages/[...slug].[jt]s', 'src/pages/[...slug].ts', true],
    ['app/{(shop),(blog)}/*.@(ts|tsx)', 'app/(blog)/page.tsx', true],
    ['!(docs)/**', 'lib/price.ts', true],
    ['!(docs)/**', 'docs/price.ts', false],
  ])('%s on %s: %s', (glob, path, matches) => {
    expect(globMatcher([glob])(path)).toBe(matches ? glob : null);
  });

  // The last entry that names a path wins.
  it.each<[string[], string, string | null]>([
    [['lib/**', '!lib/format.ts'], 'package.json', null],
    [['lib/**', '!lib/format.ts'], 'lib/format.ts', null],
    [['lib/**', '!lib/format.ts'], 'lib/price.ts', 'lib/**'],
    [['lib/**', '!lib/format.ts', '**/format.ts'], 'lib/format.ts', '**/format.ts'],
    [['!lib/format.ts', 'lib/**'], 'lib/format.ts', 'lib/**'],
    [['(shop)/**', '!\\(shop)/**'], '(shop)/page.tsx', null],
    [['app/**', '!app/(shop)/**'], 'app/(shop)/page.tsx', null],
    [['!lib/format.ts'], 'package.json', null],
    [['lib/**', '!'], 'lib/format.ts', 'lib/**'],
  ])('%j names %s as %s', (globs, path, glob) => {
    expect(globMatcher(globs)(path)).toBe(glob);
  });
});

// The golden cases cover the other entries of these lists.
describe('the built-in lists', () => {
  const ignoredBy = globMatcher(BUILT_IN_IGNORE);
  const globalBy = globMatcher(BUILT_IN_GLOBAL);
  const contentPageBy = globMatcher(CONTENT_PAGE_GLOBS);

  it.each<[string, boolean]>([
    ['docs/openapi.json', true],
    ['components/Card.spec.ts', true],
    ['test/setup.ts', true],
    ['e2e/checkout.ts', true],
    ['.github/workflows/ci.yml', true],
    ['LICENSE-MIT', true],
    ['.gitignore', true],
    ['.vscode/settings.json', true],
    ['.cursor/rules/style.mdc', true],
    ['.agents/skills/qa/run.sh', true],
    ['.smokejumper/runs/1/report.json', true],
    // app code under a folder named like an ignored top-level one
    ['app/docs/nav.ts', false],
    ['app/test/fixtures.ts', false],
  ])('%s is ignored: %s', (path, expected) => {
    expect(ignoredBy(path) !== null).toBe(expected);
  });

  it.each<[string, boolean]>([
    ['package-lock.json', true],
    ['npm-shrinkwrap.json', true],
    ['yarn.lock', true],
    ['bun.lock', true],
    ['bun.lockb', true],
    ['postcss.config.mjs', true],
    ['middleware.ts', true],
    ['src/middleware.ts', true],
    ['instrumentation.ts', true],
    ['tsconfig.app.json', true],
    ['smokejumper.config.ts', true],
    ['lib/middleware.ts', false],
  ])('%s is global: %s', (path, expected) => {
    expect(globalBy(path) !== null).toBe(expected);
  });

  it.each<[string, boolean]>([
    ['app/page.mdx', true],
    ['src/app/docs/page.md', true],
    ['src/app/docs/page.mdx', true],
    ['src/pages/about.md', true],
    ['src/pages/blog/post.mdx', true],
    ['src/pages/index.astro', true],
    ['app/docs/notes.md', false],
  ])('%s is a content page: %s', (path, expected) => {
    expect(contentPageBy(path) !== null).toBe(expected);
  });
});
