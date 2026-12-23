// The links a page pass takes from a page, read from a fake page: which addresses they are, and which are dropped.
import { describe, expect, it } from 'vitest';
import { readLinks } from '../src/page-pass-reads';

const origin = 'http://127.0.0.1:3000';

async function linksOf(path: string, hrefs: string[]) {
  const warnings: string[] = [];
  const state = {
    input: {},
    excludes: [],
    guard: false,
    navigated: true,
    landing: null,
    stalled: false,
    readMs: 1000,
    warnings,
    page: { url: () => `${origin}${path}`, evaluate: async () => hrefs },
  };
  const { pageLinks, longLinks } = await readLinks(state as never);
  return { links: pageLinks, longLinks, warnings };
}

describe('the links of a page', () => {
  it.each([
    ['/', '/#/'],
    ['/about', '/about#/'],
    ['/team', '/team#!/'],
  ])('read the placeholder link of %s as the page itself', async (path, href) => {
    expect((await linksOf(path, [`${origin}${href}`])).links).toEqual([`${origin}${path}`]);
  });

  it('drop a link of more than 8,000 characters and say that one was dropped', async () => {
    const long = `${origin}/#/${'a'.repeat(8000 - origin.length - 3)}`;
    expect(await linksOf('/', [`${long}b`, long])).toEqual({ links: [long], longLinks: true, warnings: [] });
  });

  it('say nothing of long links when there is none', async () => {
    expect((await linksOf('/', [`${origin}/a`])).longLinks).toBeUndefined();
  });

  it('keep the hash of a link that names a page behind it', async () => {
    expect((await linksOf('/', [`${origin}/#/a`, `${origin}/b#top`])).links).toEqual([`${origin}/#/a`, `${origin}/b`]);
  });
});
