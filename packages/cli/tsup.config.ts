import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsup';

/** packages/, where every @smokejumper/* library keeps its TypeScript source. */
const packagesDir = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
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
});
