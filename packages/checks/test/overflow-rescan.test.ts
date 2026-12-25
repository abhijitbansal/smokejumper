/**
 * The second scan of the overflow check: a page that scrolls sideways both times is reported also when no element did it both
 * times. A fake page answers the two scans here; the scan itself runs in overflow.browser.test.ts.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { overflow } from '../src/overflow';

const scroll = (selector: string, right: number, ignoreIdx = -1) => ({ kind: 'page-scroll', selector, ignoreIdx, right });
const clip = (selector: string) => ({ kind: 'clip', selector, ignoreIdx: -1, scrollWidth: 200, clientWidth: 100 });

async function findings(first: unknown[], second: unknown[]) {
  const scans = [first, second].map((candidates) => ({ candidates, examined: 10, total: 10, capped: false, pageScrollCut: false, late: false, viewportWidth: 375 }));
  // after the two scans: a page that cannot be scrolled, whose clipped text stays where it is
  const still = { boxes: [[50]], y: 0, over: true };
  const page = { evaluate: () => Promise.resolve(scans.shift() ?? still), waitForTimeout: async () => {} } as unknown as Page;
  const session = overflow.create({ suppressions: [{ pattern: '.ticker', reason: 'moves' }] } as unknown as CheckContext);
  await session.collect(page);
  return (await session.evaluate()).map((f) => [f.target, f.gating, f.details?.['rightEdge'], f.suppressedBy?.reason]);
}

describe('overflow, a page that scrolls sideways in both scans', () => {
  it('is reported as the page itself when no element is in both', async () => {
    expect(await findings([scroll('#a', 900)], [scroll('#b', 700), scroll('#c', 800)])).toEqual([['page-scroll:html', true, 800, undefined]]);
  });

  it('keeps the clipped text that both scans saw beside it', async () => {
    const got = await findings([scroll('#a', 900), clip('#name')], [scroll('#b', 700), clip('#name')]);
    expect(got.map((f) => f[0])).toEqual(['page-scroll:html', 'clip:#name']);
  });

  it('names the element, and not the page, when one is in both (control)', async () => {
    expect(await findings([scroll('#a', 900), scroll('#b', 800)], [scroll('#a', 900), scroll('#c', 700)])).toEqual([['page-scroll:#a', true, 900, undefined]]);
  });

  it.each([
    ['only the first scan', [scroll('#a', 900)], []],
    ['only the second scan', [clip('#name')], [scroll('#a', 900), clip('#name')]],
  ])('says nothing of a sideways scroll in %s', async (_name, first, second) => {
    expect((await findings(first, second)).filter((f) => String(f[0]).startsWith('page-scroll'))).toEqual([]);
  });

  it('is suppressed only when an entry of the spec covers every element of both scans', async () => {
    expect(await findings([scroll('#a', 900, 0)], [scroll('#b', 700, 0)])).toEqual([['page-scroll:html', false, 700, 'moves']]);
    expect(await findings([scroll('#a', 900)], [scroll('#b', 700, 0)])).toEqual([['page-scroll:html', true, 700, undefined]]);
  });

  const ad = scroll('#ad', 3000, 0);
  const suppressedAd = ['page-scroll:#ad', false, 3000, 'moves'];

  it('is reported beside an ignored element that stays, when the others are drawn anew', async () => {
    expect(await findings([ad, scroll('#t1', 4000)], [ad, scroll('#t2', 3900)])).toEqual([['page-scroll:html', true, 3900, undefined], suppressedAd]);
  });

  it.each([
    ['nothing else is wide', [ad], [ad]],
    ['another element is wide in one scan only', [ad, scroll('#t1', 4000)], [ad]],
    ['another element becomes wide in the second scan only', [ad], [ad, scroll('#t2', 4000)]],
    ['what else is drawn anew is ignored too', [ad, scroll('#t1', 4000, 0)], [ad, scroll('#t2', 3900, 0)]],
  ])('says nothing of the page beside an ignored element when %s', async (_name, first, second) => {
    expect(await findings(first, second)).toEqual([suppressedAd]);
  });
});
