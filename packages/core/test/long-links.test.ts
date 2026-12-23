// A page chooses its links, and no server limits what stands behind a `#`: what a crawl does with a link costs in proportion
// to its length, and counting links costs in proportion to their number. The limits are seconds: the patterns these tests
// were written against took many times as long, and a linear pass takes a small part of one.
import { matchesExcludeGlobs } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { isFurtherPage, newPageBudget } from '../src/crawl-budget';
import { newLinkTrail, noteNamed } from '../src/crawl-trail';
import { classifyLanding } from '../src/landing';
import { spellingsOf } from '../src/page-variants';
import { newRefusals, noteNotLoaded } from '../src/refusal';

const origin = 'http://127.0.0.1:3000';
const slashes = '/'.repeat(200_000);

const milliseconds = (work: () => void): number => {
  const start = performance.now();
  work();
  return performance.now() - start;
};

describe('a link of very many slashes', () => {
  it.each([
    ['the spellings of a path', () => void spellingsOf(`${origin}${slashes}x`)],
    ['the landing of a hash page', () => void classifyLanding(`${origin}/#/a${slashes}x`, `${origin}/#/a${slashes}y`, { loginPaths: ['/login'] })],
    ['the trail of the links of a crawl', () => noteNamed(newLinkTrail(), `${origin}/#/a${slashes}x`)],
    ['the exclude globs', () => void matchesExcludeGlobs(['/admin/**'], `/a${slashes}x`)],
  ])('is read in a short time by %s', (_name, work) => {
    expect(milliseconds(work)).toBeLessThan(3000);
  });
});

describe('counting the links of a crawl that stopped', () => {
  const count = (addresses: string[]) => {
    const budget = newPageBudget(30, new Set());
    const refusals = newRefusals();
    for (const address of addresses) if (isFurtherPage(budget, refusals, address)) noteNotLoaded(refusals, address);
    return refusals.notLoaded.size;
  };

  it('counts two languages of one page once', () => {
    expect(count([`${origin}/a?hl=de`, `${origin}/a?hl=fr`, `${origin}/b?hl=fr`])).toBe(2);
  });

  // the count stops at 1,000 (refusal.test.ts); what is timed is that each link costs no pass over the ones before it
  it('takes a short time for thousands of links with a language parameter', () => {
    const links = Array.from({ length: 4000 }, (_, i) => `${origin}/page-${i}?hl=de`);
    expect(milliseconds(() => count(links))).toBeLessThan(3000);
  });
});
