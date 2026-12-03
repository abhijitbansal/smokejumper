import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  dts: { resolve: true },
  clean: true,
  noExternal: [/^@smokejumper\//],
});
