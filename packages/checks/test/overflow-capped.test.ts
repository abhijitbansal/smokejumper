/**
 * `capped()` of the overflow check: the page answers with a scan result (a fake page here, as the scan itself runs in the page and
 * is covered in overflow.browser.test.ts), and the check says whether the list it holds was cut.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { overflow } from '../src/overflow';

const scanned = (over: { capped?: boolean; pageScrollCut?: boolean }) => ({
  candidates: [],
  examined: 10,
  total: 10,
  capped: false,
  pageScrollCut: false,
  late: false,
  viewportWidth: 375,
  ...over,
});

const cappedAfter = async (result: unknown): Promise<string[] | undefined> => {
  const page = { evaluate: () => Promise.resolve(result) } as unknown as Page;
  const session = overflow.create({ suppressions: [] } as unknown as CheckContext);
  await session.collect(page);
  return session.capped?.();
};

describe('overflow capped()', () => {
  it.each([
    ['examined the first 5000 elements of a longer page', { capped: true }],
    ['listed the first page-scroll findings and left more out', { pageScrollCut: true }],
    ['both', { capped: true, pageScrollCut: true }],
  ])('names the check when the scan %s', async (_name, over) => {
    expect(await cappedAfter(scanned(over))).toEqual(['overflow']);
  });

  it('names nothing when the scan saw every element and listed every finding', async () => {
    expect(await cappedAfter(scanned({}))).toEqual([]);
  });

  it('names nothing before the page has been read', () => {
    const session = overflow.create({ suppressions: [] } as unknown as CheckContext);
    expect(session.capped?.()).toEqual([]);
  });
});
