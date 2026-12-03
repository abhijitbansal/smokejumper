import { defineConfig } from 'vitest/config';

const common = {
  exclude: ['**/node_modules/**', '**/dist/**', '**/test/fixtures/**'],
  setupFiles: ['./vitest.setup.ts'],
  testTimeout: 30_000,
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          maxWorkers: 4,
          ...common,
          include: ['packages/*/test/**/*.test.ts', 'test/**/*.test.ts'],
          exclude: [...common.exclude, '**/*.browser.test.ts'],
        },
      },
      {
        test: {
          name: 'browser',
          ...common,
          include: ['packages/*/test/**/*.browser.test.ts', 'test/**/*.browser.test.ts'],
          globalSetup: ['./test/browser-server.ts'],
          fileParallelism: true,
          maxWorkers: 4,
          testTimeout: 60_000,
        },
      },
    ],
  },
});
