/**
 * A slow page gets a second load (D432), but never one whose address may change something: a sign-out or delete path, or a
 * query of `crawl.excludeQuery`, behind the hash too. What a second load then measures is in perf-second-load.browser.test.ts.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PERF } from '@smokejumper/spec';
import type { CheckContext } from '@smokejumper/core';
import { perf } from '../src/perf';

const APP = 'http://app.test';

/** How many further pages the check opens to measure a page at `url` that took 20 s and ended on `document`. */
async function secondLoads(url: string, document = url, stopped?: () => boolean, excludeQuery?: string[]): Promise<number> {
  let opened = 0;
  const page = {
    evaluate: async (expression: string) =>
      expression.includes('function readNavigation')
        ? { loadMs: 20_000, document, status: 200, during: [] }
        : { images: [], viewportHeight: 800, devicePixelRatio: 1 },
    context: () => ({
      newPage: async () => {
        opened += 1;
        throw new Error('no page');
      },
    }),
  } as unknown as Page;
  const hook = stopped === undefined ? {} : { perf: { thresholds: DEFAULT_PERF, widest: false, stopped } };
  const ctx = { url, origin: APP, suppressions: [], devServer: false, phase: () => 'load', ...hook, ...(excludeQuery ? { excludeQuery } : {}) } as unknown as CheckContext;
  await perf.create(ctx).collect(page);
  return opened;
}

describe('the second load of a slow page', () => {
  it.each([`${APP}/report`, `${APP}/#/report`, `${APP}/#!/drafts/1`, `${APP}/#section`])('is made for %s', async (url) => {
    expect(await secondLoads(url)).toBe(1);
  });

  it.each([`${APP}/logout`, `${APP}/#/logout`, `${APP}/#!/delete-draft/1`, `${APP}/app#/account/sign-out`])('is not made for %s', async (url) => {
    expect(await secondLoads(url)).toBe(0);
  });

  it('is not made when the page moved on to such an address', async () => {
    expect(await secondLoads(`${APP}/#/report`, `${APP}/#/logout`)).toBe(0);
  });

  it.each([`${APP}/cart?add-to-cart=12`, `${APP}/item?action=delete&id=1`, `${APP}/#/cart?action=remove`])('is not made for %s, which acts by its query', async (url) => {
    expect(await secondLoads(url)).toBe(0);
  });

  it('is not made when the page moved on to an address that acts by its query', async () => {
    expect(await secondLoads(`${APP}/cart`, `${APP}/cart?add-to-cart=12`)).toBe(0);
  });

  it.each<[string, string[], number]>([
    [`${APP}/report?run=1`, ['run'], 0],
    [`${APP}/cart?add-to-cart=12`, [], 1],
  ])('of %s under `excludeQuery` %j, is made %i times', async (url, excludeQuery, loads) => {
    expect(await secondLoads(url, url, undefined, excludeQuery)).toBe(loads);
  });

  it.each([
    [true, 0],
    [false, 1],
  ])('of a run that says it has stopped: %s, is made %i times', async (stopped, loads) => {
    expect(await secondLoads(`${APP}/report`, `${APP}/report`, () => stopped)).toBe(loads);
  });
});
