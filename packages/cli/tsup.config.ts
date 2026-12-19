import { copyFile, cp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsup';
import { npmReadme } from '../../scripts/npm-readme';

/** packages/, where every @smokejumper/* library keeps its TypeScript source. */
const packagesDir = fileURLToPath(new URL('..', import.meta.url));
const cliPath = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const rootPath = (rel: string) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));

const version = (JSON.parse(await readFile(cliPath('package.json'), 'utf8')) as { version: string }).version;

export default defineConfig({
  // The CLI reports this; importing package.json would inline every field of it into the bundle.
  define: { __SMOKEJUMPER_VERSION__: JSON.stringify(version) },
  entry: { index: 'src/index.ts', cli: 'src/bin.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  dts: {
    entry: { index: 'src/index.ts' },
    // Inlines the libraries' types so dist/index.d.ts imports no @smokejumper/* package (D55).
    // `resolve` cannot: tsup resolves with `types`/`typings`, which the libraries do not declare,
    // and rollup-plugin-dts keeps anything found through node_modules external. A `paths` match
    // is not a node_modules lookup, so the plugin bundles it.
    compilerOptions: { paths: { '@smokejumper/*': [`${packagesDir}*/src/index.ts`] } },
  },
  clean: true,
  noExternal: [/^@smokejumper\//],
  // The package ships the Claude Code skill, the license and the README; the copies are git-ignored.
  // skills/ is replaced, not merged, so a removed skill never lingers in the package.
  async onSuccess() {
    await rm(cliPath('skills'), { recursive: true, force: true });
    await cp(rootPath('skills'), cliPath('skills'), { recursive: true, dereference: true });
    await copyFile(rootPath('LICENSE'), cliPath('LICENSE'));
    // not a plain copy: npm resolves a relative link against packages/cli, where there is no docs/
    await writeFile(cliPath('README.md'), npmReadme(await readFile(rootPath('README.md'), 'utf8')));
  },
});
