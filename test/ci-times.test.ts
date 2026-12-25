import { describe, expect, it } from 'vitest';
import { fileTimes, medianSeconds, minutesOf } from '../scripts/ci-times.ts';

const ESC = String.fromCharCode(27);
const LOG = [
  `2026-12-24T18:36:46.6345411Z  ${ESC}[32m✓${ESC}[39m  browser  packages/cli/test/cli.browser.test.ts (40 tests) 177034ms`,
  '2026-12-24T18:36:46.6346576Z    ✓ --quiet prints only the verdict 9400ms',
  '2026-12-24T18:36:47.0000000Z  ❯  browser  packages/core/test/perf.browser.test.ts (50 tests | 1 failed) 2500ms',
  '2026-12-24T18:36:48.0000000Z  ✓  unit  packages/spec/test/spec.test.ts (12 tests | 2 skipped) 80ms',
  '2026-12-24T18:36:49.0000000Z  ↓  browser  packages/cli/test/off.browser.test.ts (3 tests | 3 skipped)',
].join('\n');

describe('fileTimes reads the time of each test file from the log of a CI job', () => {
  it('takes each file once with its project and time, colours and single tests aside', () => {
    expect(fileTimes(LOG)).toEqual([
      { project: 'browser', file: 'packages/cli/test/cli.browser.test.ts', ms: 177034 },
      { project: 'browser', file: 'packages/core/test/perf.browser.test.ts', ms: 2500 },
      { project: 'unit', file: 'packages/spec/test/spec.test.ts', ms: 80 },
    ]);
  });

  it('finds nothing in a log without tests', () => {
    expect(fileTimes('2026-12-24T18:36:46Z Setting up pnpm')).toEqual([]);
  });
});

describe('medianSeconds makes the table that balances the shards', () => {
  it('takes the middle of the runs, whole seconds, never 0, the files in order', () => {
    expect(medianSeconds([
      { project: 'browser', file: 'b.ts', ms: 9000 },
      { project: 'browser', file: 'a.ts', ms: 100 },
      { project: 'browser', file: 'b.ts', ms: 2600 },
      { project: 'browser', file: 'b.ts', ms: 3000 },
      { project: 'unit', file: 'u.ts', ms: 5000 },
    ])).toEqual({ 'a.ts': 1, 'b.ts': 3 });
    expect(JSON.stringify(medianSeconds([{ project: 'browser', file: 'b.ts', ms: 1 }, { project: 'browser', file: 'a.ts', ms: 1 }]))).toBe('{"a.ts":1,"b.ts":1}');
  });
});

describe('minutesOf', () => {
  it('is the time between two moments, to a tenth', () => {
    expect(minutesOf('2026-12-24T18:00:00Z', '2026-12-24T18:05:20Z')).toBe(5.3);
  });
});
