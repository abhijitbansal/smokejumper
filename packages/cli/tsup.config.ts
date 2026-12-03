import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'packages/cli/src/index.ts' },
  outDir: 'packages/cli/dist',
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  dts: true,
  clean: true,
  noExternal: [/^@smokejumper\//],
});
