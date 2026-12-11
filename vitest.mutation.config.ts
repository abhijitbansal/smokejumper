import { defineConfig } from 'vitest/config';

// Unit tests only (no browser, no global setup), so a mutation run never launches Chromium.
export default defineConfig({
  test: {
    name: 'mutation',
    include: ['packages/*/test/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/test/fixtures/**', '**/*.browser.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 30_000,
  },
});
