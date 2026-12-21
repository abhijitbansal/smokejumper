/** `capped()` of the perf check: every note it keeps says a read failed or a budget was not checked, so the page's perf findings may be short. */
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { DEFAULT_PERF } from '@smokejumper/spec';
import { perf } from '../src/perf';

const create = () => perf.create({ devServer: false, suppressions: [], perf: { widest: true, thresholds: DEFAULT_PERF } } as unknown as CheckContext);

describe('perf capped()', () => {
  it('names the check when the JS coverage could not be started', async () => {
    const session = create();
    const page = { coverage: { startJSCoverage: vi.fn(() => Promise.reject(new Error('no coverage here'))) } } as unknown as Page;
    await session.setup(page);
    expect(session.warnings?.()).toEqual(['perf: JS coverage unavailable: no coverage here']);
    expect(session.capped?.()).toEqual(['perf']);
  });

  it('names nothing when every read was made', async () => {
    const session = create();
    const page = { coverage: { startJSCoverage: vi.fn(async () => undefined) } } as unknown as Page;
    await session.setup(page);
    expect(session.warnings?.()).toEqual([]);
    expect(session.capped?.()).toEqual([]);
  });
});
