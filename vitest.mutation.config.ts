import { defineConfig } from 'vitest/config';

// The unit tests of the packages that `stryker.config.json` mutates, and no others: Stryker first runs every test here one after the
// other, and most tests of the CLI and of `test/` start programs and import nothing that is mutated (D698).
// No browser and no global setup, so a mutation run never launches Chromium.
export default defineConfig({
  test: {
    name: 'mutation',
    include: [
      'packages/{spec,core,checks,ai,impact}/test/**/*.test.ts',
      'packages/cli/test/analyze*.test.ts',
      // the other tests of the CLI that import a mutated module; `passId` has its only test in the first
      'packages/cli/test/{hash-and-refusal,spec-refresh-answer,run-scan-words,report-extras,saved-text-scrub,compare-digest,compare-scope}.test.ts',
    ],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/test/fixtures/**',
      '**/*.browser.test.ts',
      // reads the source text, which Stryker rewrites
      'packages/checks/test/rules-off-source.test.ts',
    ],
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 30_000,
  },
});
