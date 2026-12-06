import { afterAll, describe, expect, it } from 'vitest';
import { parseBasePath, readNextBasePath } from '../src/next-config';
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
  ])('returns null for %s', (_name, text) => {
    expect(parseBasePath(text)).toBeNull();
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
    expect(readNextBasePath(root)).toEqual({ unknown: 'next.config.mjs' });
  });

  it('is unknown when one of two config files has a non-literal basePath', () => {
    const root = makeTempDir('sj-nextcfg-two-');
    writeFile(root, 'next.config.js', "module.exports = { basePath: '/docs' };\n");
    writeFile(root, 'next.config.ts', 'export default { basePath: process.env.BASE_PATH };\n');
    expect(readNextBasePath(root)).toEqual({ unknown: 'next.config.ts' });
  });
});
