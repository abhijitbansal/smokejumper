import type { CheckContext } from '@smokejumper/core';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { failedRequests } from '../src/failed-requests';

describe('failed-requests CORS message with no URL to read', () => {
  it('masks a secret before the text is cut into the target', async () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const on = (event: string, listener: (event: unknown) => void) => listeners.set(event, listener);
    const page = { on, context: () => ({ on }) } as unknown as Page;
    const check = failedRequests.create({ origin: 'https://app.test', suppressions: [], phase: () => 'load' } as unknown as CheckContext);
    await check.setup(page);
    // built from parts, so the file holds no secret-shaped literal; the cut at 120 characters falls inside it
    const token = `gh${'p_'}${'Ab1'.repeat(12)}`;
    const text = `${'x '.repeat(50)}${token} was blocked by CORS policy`;
    listeners.get('console')?.({ type: () => 'error', text: () => text });

    expect((await check.evaluate()).map((f) => f.target)).toEqual([`cors:${'x '.repeat(50)}ghp_…REDACTED was bl`]);
  });
});
