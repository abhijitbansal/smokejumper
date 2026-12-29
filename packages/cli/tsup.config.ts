import { copyFile, cp, glob, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsup';
import { npmReadme } from '../../scripts/npm-readme';
import { CHART_LICENCES } from '../report/src/html/vendor/chart-bundle';

/** packages/, where every @smokejumper/* library keeps its TypeScript source. */
const packagesDir = fileURLToPath(new URL('..', import.meta.url));
const cliPath = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const rootPath = (rel: string) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));

const version = (JSON.parse(await readFile(cliPath('package.json'), 'utf8')) as { version: string }).version;

/** The bundled third-party package: its own licence and the licences of the code it carries, which its terms ask to ship along. */
async function openaiLicences(): Promise<string> {
  const dir = await realpath(join(packagesDir, 'ai', 'node_modules', 'openai'));
  const { version: openaiVersion } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { version: string };
  const files: string[] = [];
  for await (const file of glob('**/LICENSE{,.md,.txt}', { cwd: dir })) files.push(file);
  files.sort();
  const texts = await Promise.all(files.map(async (f) => `openai ${openaiVersion}: ${f}\n\n${(await readFile(join(dir, f), 'utf8')).trim()}\n`));
  return ['dist/ contains code of the packages below, under these licences.\n', ...texts].join(`\n${'-'.repeat(80)}\n\n`);
}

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
  // openai is bundled because it declares seven optional peers (ws, undici and others): as a dependency it fails
  // an install with strict peer checks in a project that has an older one of them (D403).
  noExternal: [/^@smokejumper\//, /^openai(\/|$)/],
  // The package ships the Claude Code skill, commands and reader agent, the license and the README; the copies are git-ignored.
  // skills/ and commands/ are replaced, not merged, so a removed skill or command never lingers in the package.
  // commands/ sits beside skills/ and not inside it: `skills install` and `npx skills add` copy the whole skill folder.
  async onSuccess() {
    await rm(cliPath('skills'), { recursive: true, force: true });
    await cp(rootPath('skills'), cliPath('skills'), { recursive: true, dereference: true });
    await rm(cliPath('commands'), { recursive: true, force: true });
    await cp(rootPath('commands'), cliPath('commands'), { recursive: true, dereference: true });
    await rm(cliPath('agents'), { recursive: true, force: true });
    await cp(rootPath('agents'), cliPath('agents'), { recursive: true, dereference: true });
    await copyFile(rootPath('LICENSE'), cliPath('LICENSE'));
    // Chart.js is in dist/ as the text report.html embeds (D415), not as a dependency: its licences ship with it
    await writeFile(cliPath('dist/THIRD-PARTY-LICENSES.txt'), [await openaiLicences(), CHART_LICENCES].join(`\n${'-'.repeat(80)}\n\n`));
    // not a plain copy: npm resolves a relative link against packages/cli, where there is no docs/
    await writeFile(cliPath('README.md'), npmReadme(await readFile(rootPath('README.md'), 'utf8')));
  },
});
