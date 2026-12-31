/**
 * The way down a page whose every answer takes 2 s of a fake clock, so that no test waits for the 60 s limit. The way itself runs in
 * overflow.browser.test.ts.
 */
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { overflow } from '../src/overflow';

const scan = { candidates: [{ kind: 'clip', selector: '#name', ignoreIdx: -1, scrollWidth: 200, clientWidth: 100 }], examined: 10, total: 10, capped: false, pageScrollCut: false, late: false, viewportWidth: 375 };

/** The text is 50 px past its edge until answer `inViewAt` of the page. */
async function walk(inViewAt: number) {
  let answers = 0;
  const evaluate = async () => {
    vi.setSystemTime(Date.now() + 2000);
    answers++;
    return answers <= 2 ? scan : { boxes: [[answers >= inViewAt ? -5 : 50]], y: 0, over: false, near: [false] };
  };
  const session = overflow.create({ suppressions: [] } as unknown as CheckContext);
  await session.collect({ evaluate, waitForTimeout: async () => {} } as unknown as Page);
  return { targets: (await session.evaluate()).map((f) => f.target), warnings: session.warnings?.() };
}

describe('overflow, the way down a page that draws slowly', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('ends after 60 s, keeps the finding and says that the text may come into view further down', async () => {
    expect(await walk(1000)).toEqual({
      targets: ['clip:#name'],
      warnings: ['overflow stopped scrolling after 60 s, as the page draws slowly: text it calls clipped may come into view further down'],
    });
  });

  it('says nothing when the text came into view before that', async () => {
    expect(await walk(12)).toEqual({ targets: [], warnings: [] });
  });
});
