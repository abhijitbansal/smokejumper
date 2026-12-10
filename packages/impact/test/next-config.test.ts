import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseAstroBase, parseBasePath, readAstroBase, readNextBasePath } from '../src/next-config';
import { makeTempDir, removeTempDirs, writeFile } from './helpers';

describe('parseBasePath', () => {
  it.each<[string, string, string]>([
    ['a config without a basePath key', 'export default {};\n', ''],
    ['a double-quoted literal', 'module.exports = { basePath: "/docs" };\n', '/docs'],
    ['a single-quoted literal', "export default { basePath: '/docs', reactStrictMode: true };\n", '/docs'],
    ['a template literal with no substitution', 'export default { basePath: `/docs` };\n', '/docs'],
    ['a quoted key', 'export default { "basePath": "/docs" };\n', '/docs'],
    ['a nested path', "export default { basePath: '/a/b' };\n", '/a/b'],
    ['a trailing slash, which Next.js does not keep', "export default { basePath: '/docs/' };\n", '/docs'],
    ['an empty literal', "export default { basePath: '' };\n", ''],
    ['a literal on the last line before the closing brace', "export default {\n  basePath: '/docs'\n};\n", '/docs'],
    ['a literal followed by a line comment', "export default {\n  basePath: '/docs', // served under /docs\n};\n", '/docs'],
    ['a line comment that mentions a basePath', "export default {\n  // basePath: '/docs',\n  reactStrictMode: true,\n};\n", ''],
    ['a block comment that mentions a basePath', "export default {\n  /* basePath: '/docs', */\n  reactStrictMode: true,\n};\n", ''],
    ['a comment after a real literal', "export default {\n  basePath: '/docs', /* basePath: '/old' */\n};\n", '/docs'],
    ['a string that merely contains a comment marker', "export default { basePath: '/docs', async redirects() { return [{ source: '//x', destination: '/*' }]; } };\n", '/docs'],
    ['the literal in a config bound to a name and exported later', "const nextConfig = {\n  basePath: '/docs',\n};\nexport default nextConfig;\n", '/docs'],
    ['the literal in a typed config bound to a name and exported later', "const nextConfig: NextConfig = { basePath: '/docs' };\nmodule.exports = withMdx(nextConfig);\n", '/docs'],
    ['the literal in a config wrapped in a call', "export default withMdx({ basePath: '/docs' });\n", '/docs'],
    // Final review 3.3.m14, m16, m18, FB.m4: a regex literal is one token, not a string or a comment.
    ['a regex literal with quotes before the config', "const re = /['\"]/;\nexport default { basePath: '/docs' };\n", '/docs'],
    ['a regex literal with // inside it before the literal', "export default { a: /https?:\\/\\//, basePath: '/docs' };\n", '/docs'],
    ['a regex literal with a quote before the literal', "export default { a: /['\"]/, basePath: '/docs' };\n", '/docs'],
    ['a regex literal that holds a bracket, in an array', "export default { a: [/[(]/], basePath: '/docs' };\n", '/docs'],
    ['a regex literal with a closing brace and flags', "export default { a: /}/gi, basePath: '/docs' };\n", '/docs'],
    ['a slash inside a regex character class', "export default { a: /[/]x/, basePath: '/docs' };\n", '/docs'],
    ['a regex after a return', "export default { f() { return /[(]/; }, basePath: '/docs' };\n", '/docs'],
    ['a nested template literal that holds a backtick', 'export default { a: `${`x`}`, basePath: \'/docs\' };\n', '/docs'],
    ['a nested template literal that holds a bracket', 'export default { a: `${`(`}`, basePath: \'/docs\' };\n', '/docs'],
    ['a nested template literal that holds a quote', 'export default { a: `${`\'`}`, basePath: \'/docs\' };\n', '/docs'],
    // Characterization: what must keep working.
    ['a satisfies clause after the config', "export default { basePath: '/docs' } satisfies NextConfig;\n", '/docs'],
    ['a division, which is not a regex', "export default { a: 4 / 2, basePath: '/docs' };\n", '/docs'],
    ['a division after a call and a closing bracket', "export default { a: f(1) / 2 + b[0] / 3, basePath: '/docs' };\n", '/docs'],
    // Both readings of a `/` after a `}` give the same value, so it is read (no needless escalation)
    ['a slash after a closing brace whose two readings agree: a regex statement after a block', "function f() {} /x/.test(1);\nexport default { basePath: '/docs' };\n", '/docs'],
    ['a slash after a closing brace whose two readings agree: no basePath either way', 'export default { a: {} / 2 / 3, reactStrictMode: true };\n', ''],
    ['a regex on a line of its own after a block (a line start is a regex, not ambiguous)', "function f() {}\n/'/.test(1);\nexport default { basePath: '/docs' };\n", '/docs'],
  ])('reads %s', (_name, text, expected) => {
    expect(parseBasePath(text)).toBe(expected);
  });

  it.each<[string, string]>([
    ['an environment variable', 'export default { basePath: process.env.BASE_PATH };\n'],
    ['an environment variable with a fallback', "export default { basePath: process.env.BASE_PATH ?? '/docs' };\n"],
    ['a ternary', "export default { basePath: isCI ? '/docs' : '' };\n"],
    ['a shorthand property', "const basePath = '/docs';\nexport default { basePath };\n"],
    ['a template literal with a substitution', 'export default { basePath: `/${slug}` };\n'],
    ['a literal joined to another value', "export default { basePath: '/docs' + suffix };\n"],
    ['a path with no leading slash, which Next.js rejects', "export default { basePath: 'docs' };\n"],
    ['a literal with an escape', "export default { basePath: '/do\\u0063s' };\n"],
    ['two different literals', "const a = { basePath: '/old' };\nexport default { basePath: '/docs' };\n"],
    ['a literal in a nested object, which is not the top-level option', "export default { env: { basePath: '/docs' } };\n"],
    ['a literal in an object that is never exported', "const other = { basePath: '/docs' };\nexport default { reactStrictMode: true };\n"],
    ['a literal in an object that is not the exported config', "const other = { basePath: '/docs' };\nconst nextConfig = {};\nexport default nextConfig;\n"],
    ['the same literal written in two objects', "const a = { basePath: '/docs' };\nexport default { basePath: '/docs' };\n"],
    ['a read of the property', "import c from './c';\nexport default { basePath: c.basePath };\n"],
    // Final review B8: a config whose export is not an object literal can set basePath elsewhere.
    ['a config re-exported from another file', "module.exports = require('../../next.base.config');\n"],
    ['a top-level spread of a shared config', 'import shared from "./shared.mjs";\nexport default { ...shared };\n'],
    ['a top-level spread next to other options', "export default { reactStrictMode: true, ...shared };\n"],
    ['a spread next to a literal, which could override it', "export default { basePath: '/docs', ...shared };\n"],
    ['a call that builds the whole config', 'export default createConfig();\n'],
    ['a function config', 'export default async () => ({ reactStrictMode: true });\n'],
    ['a config bound to a name whose value is a call', "const nextConfig = createConfig();\nexport default nextConfig;\n"],
    ['no export at all', "const nextConfig = { reactStrictMode: true };\n"],
    // A bracket inside a regex literal must not hide the spread (it silently read as no basePath before).
    ['a regex with an opening bracket in front of a top-level spread', 'export default { a: /[(]/, ...shared };\n'],
    ['a regex with an opening brace in front of a top-level spread', 'export default { a: /{/, ...shared };\n'],
    ['a template whose substitution holds a template, in front of a top-level spread', 'export default { a: `${`x`}`, ...shared };\n'],
    ['a function config', 'export default async () => ({ basePath: \'/docs\' });\n'],
    // Mimpact1 review #1 (D229): a `/` after a `}` is a division after an object and a regex start after a block. The two
    // readings give different values here (a regex would swallow `basePath: '`), so the scanner does not choose.
    ['a slash after an object literal, which a regex reading would swallow the basePath with', "export default { a: {} / 2, basePath: '/docs' };\n"],
    ['a slash after an empty block that closes a function, in front of the literal', "export default { f() {} /'/.test(x), basePath: '/docs' };\n"],
  ])('returns null for %s', (_name, text) => {
    expect(parseBasePath(text)).toBeNull();
  });

  it.each<[string, string]>([
    ['the create-next-app shape', "import type { NextConfig } from 'next';\n\nconst nextConfig: NextConfig = {\n  /* config options here */\n};\n\nexport default nextConfig;\n"],
    ['a bound config wrapped by a plugin', "const nextConfig = { reactStrictMode: true };\nexport default withMDX(nextConfig);\n"],
    ['a config wrapped in defineConfig', "export default defineConfig({ reactStrictMode: true });\n"],
    ['an array spread in an option', "export default { pageExtensions: [...base, 'mdx'], reactStrictMode: true };\n"],
    ['a call spread in an option', "export default { env: pick(...keys), reactStrictMode: true };\n"],
    ['a spread in a nested object', "export default { experimental: { ...flags }, reactStrictMode: true };\n"],
    ['a spread inside a method body', "export default {\n  async rewrites() {\n    return [...extra];\n  },\n};\n"],
  ])('still reads no basePath from %s', (_name, text) => {
    expect(parseBasePath(text)).toBe('');
  });
});

describe('parseAstroBase', () => {
  it.each<[string, string, string]>([
    ['a config without a base', "export default defineConfig({ site: 'https://example.com' });\n", ''],
    ['a single-quoted base', "export default defineConfig({ base: '/repo' });\n", '/repo'],
    ['a base with a trailing slash', "export default { base: '/repo/' };\n", '/repo'],
    ['a base of /', "export default { base: '/' };\n", ''],
    ['an integration list that holds calls', "export default defineConfig({ integrations: [mdx(), sitemap()], base: '/repo' });\n", '/repo'],
    ['a commented-out base', "export default defineConfig({\n  // base: '/repo',\n  site: 'https://example.com',\n});\n", ''],
  ])('reads %s', (_name, text, expected) => {
    expect(parseAstroBase(text)).toBe(expected);
  });

  it.each<[string, string]>([
    ['an environment variable', 'export default defineConfig({ base: process.env.BASE });\n'],
    ['a shorthand property', "const base = '/repo';\nexport default defineConfig({ base });\n"],
    ['a base without a leading slash', "export default { base: 'repo' };\n"],
    ['a spread of a shared config', 'export default defineConfig({ ...shared, site: "https://example.com" });\n'],
    ['a config built by a call', 'export default makeConfig();\n'],
    ['a base nested in the vite option, which is the bundler base', "export default defineConfig({ vite: { base: '/x' } });\n"],
  ])('returns null for %s', (_name, text) => {
    expect(parseAstroBase(text)).toBeNull();
  });
});

describe('readNextBasePath', () => {
  afterAll(removeTempDirs);

  it('reports no basePath when there is no next.config', () => {
    const root = makeTempDir('sj-nextcfg-none-');
    expect(readNextBasePath(root)).toEqual({ basePath: '' });
  });

  it.each(['next.config.js', 'next.config.mjs', 'next.config.cjs', 'next.config.ts', 'next.config.mts', 'next.config.cts'])(
    'reads a literal basePath from %s',
    (file) => {
      const root = makeTempDir('sj-nextcfg-file-');
      writeFile(root, file, "export default { basePath: '/docs' };\n");
      expect(readNextBasePath(root)).toEqual({ basePath: '/docs' });
    },
  );

  it('names the config file when its basePath is not a literal', () => {
    const root = makeTempDir('sj-nextcfg-unknown-');
    writeFile(root, 'next.config.mjs', 'export default { basePath: process.env.BASE_PATH };\n');
    expect(readNextBasePath(root)).toEqual({ unknown: 'next.config.mjs', option: 'basePath', why: 'value' });
  });

  it('is unknown when one of two config files has a non-literal basePath', () => {
    const root = makeTempDir('sj-nextcfg-two-');
    writeFile(root, 'next.config.js', "module.exports = { basePath: '/docs' };\n");
    writeFile(root, 'next.config.ts', 'export default { basePath: process.env.BASE_PATH };\n');
    expect(readNextBasePath(root)).toEqual({ unknown: 'next.config.ts', option: 'basePath', why: 'value' });
  });

  it('names the config file and says the config cannot be read when it exports something other than an object literal', () => {
    const root = makeTempDir('sj-nextcfg-shape-');
    writeFile(root, 'next.config.js', "module.exports = require('../../next.base.config');\n");
    expect(readNextBasePath(root)).toEqual({ unknown: 'next.config.js', option: 'basePath', why: 'config' });
  });

  // A directory named like the config makes the read fail with EISDIR: a read error that is not "file missing".
  it('is unknown, not "no basePath", when a next.config exists but cannot be read', () => {
    const root = makeTempDir('sj-nextcfg-unreadable-');
    mkdirSync(join(root, 'next.config.js'));
    expect(readNextBasePath(root)).toEqual({ unknown: 'next.config.js', option: 'basePath', why: 'unreadable' });
  });

  // D229: the scanner cannot tell whether the `/` after `{}` divides or starts a regex, so the prefix is unknown (escalates)
  it('is unknown, never "no basePath", when a slash after a closing brace reads two ways', () => {
    const root = makeTempDir('sj-nextcfg-slash-');
    writeFile(root, 'next.config.mjs', "export default { a: {} / 2, basePath: '/docs' };\n");
    expect(readNextBasePath(root)).toEqual({ unknown: 'next.config.mjs', option: 'basePath', why: 'unreadable' });
  });

  it('keeps reading the other config files when one candidate is merely missing (control)', () => {
    const root = makeTempDir('sj-nextcfg-missing-');
    writeFile(root, 'next.config.ts', "export default { basePath: '/docs' };\n");
    expect(readNextBasePath(root)).toEqual({ basePath: '/docs' });
  });
});

describe('readAstroBase', () => {
  afterAll(removeTempDirs);

  it('reports no base when there is no astro.config', () => {
    expect(readAstroBase(makeTempDir('sj-astrocfg-none-'))).toEqual({ basePath: '' });
  });

  it.each(['astro.config.mjs', 'astro.config.js', 'astro.config.cjs', 'astro.config.ts', 'astro.config.mts', 'astro.config.cts'])(
    'reads a literal base from %s',
    (file) => {
      const root = makeTempDir('sj-astrocfg-file-');
      writeFile(root, file, "export default { base: '/repo' };\n");
      expect(readAstroBase(root)).toEqual({ basePath: '/repo' });
    },
  );

  it('names the config file and the option when the base is not a literal', () => {
    const root = makeTempDir('sj-astrocfg-unknown-');
    writeFile(root, 'astro.config.mjs', 'export default { base: process.env.BASE };\n');
    expect(readAstroBase(root)).toEqual({ unknown: 'astro.config.mjs', option: 'base', why: 'value' });
  });

  it('is unknown, not "no base", when an astro.config exists but cannot be read', () => {
    const root = makeTempDir('sj-astrocfg-unreadable-');
    mkdirSync(join(root, 'astro.config.mjs'));
    expect(readAstroBase(root)).toEqual({ unknown: 'astro.config.mjs', option: 'base', why: 'unreadable' });
  });
});
