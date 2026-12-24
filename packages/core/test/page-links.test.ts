// The links a page pass takes from a page, read from a fake page: which addresses they are, and which are dropped.
import { describe, expect, it } from 'vitest';
import { readLinks } from '../src/page-pass-reads';

const origin = 'http://127.0.0.1:3000';

async function linksOf(path: string, hrefs: string[], guard = false) {
  const warnings: string[] = [];
  const skippedPaths = new Set<string>();
  const state = {
    input: {},
    excludes: [],
    guard,
    skippedPaths,
    navigated: true,
    landing: null,
    stalled: false,
    readMs: 1000,
    warnings,
    page: { url: () => `${origin}${path}`, evaluate: async () => hrefs },
  };
  const { pageLinks, longLinks } = await readLinks(state as never);
  return { links: pageLinks, longLinks, warnings, skipped: [...skippedPaths] };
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
    expect(await linksOf('/', [`${long}b`, long])).toEqual({ links: [long], longLinks: true, warnings: [], skipped: [] });
  });

  it('say nothing of long links when there is none', async () => {
    expect((await linksOf('/', [`${origin}/a`])).longLinks).toBeUndefined();
  });

  // R5: a link is judged as a redirect is; a router may decode the hash twice
  it('drop a doubly encoded logout path behind a hash in a pass with credentials, and name it', async () => {
    const found = await linksOf('/', [`${origin}/#/account%252Flogout`, `${origin}/b#logout`], true);
    // a bare hash is a place on one page and is cut from a link before it is judged
    expect(found).toMatchObject({ links: [`${origin}/b`], skipped: ['/#/account%252Flogout'] });
  });

  it('keep it in a pass without credentials', async () => {
    expect((await linksOf('/', [`${origin}/#/account%252Flogout`])).links).toEqual([`${origin}/#/account%252Flogout`]);
  });

  it('keep the hash of a link that names a page behind it', async () => {
    expect((await linksOf('/', [`${origin}/#/a`, `${origin}/b#top`])).links).toEqual([`${origin}/#/a`, `${origin}/b`]);
  });
});
