// A page chooses its links, and no server limits what stands behind a `#`: what a crawl does with a link costs in proportion
// to its length, and counting links costs in proportion to their number. Each case compares an input with one twice as
// long, so that no speed of a machine decides it: a linear pass then costs twice, a quadratic one four times.
import { matchesExcludeGlobs } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { isFurtherPage, newPageBudget } from '../src/crawl-budget';
import { newLinkTrail, noteNamed } from '../src/crawl-trail';
import { classifyLanding } from '../src/landing';
import { spellingsOf } from '../src/page-variants';
import { newRefusals, noteNotLoaded } from '../src/refusal';

const origin = 'http://127.0.0.1:3000';
const SLASHES = 200_000;
const slashes = (count: number): string => '/'.repeat(count);

const milliseconds = (work: () => void): number => {
  const start = performance.now();
  work();
  return performance.now() - start;
};

/** Below this, the time of the shorter input is noise, so the bound is taken from here: it leaves over a second of room. */
const FLOOR_MS = 500;
/** Between the two times of a linear pass and the four of a quadratic one. */
const GROWTH = 3;

function expectLinear(work: (size: number) => void, size: number): void {
  const single = milliseconds(() => work(size));
  const double = milliseconds(() => work(size * 2));
  expect(double).toBeLessThan(GROWTH * Math.max(single, FLOOR_MS));
}

describe('a link of very many slashes', () => {
  it.each<[string, (count: number) => void]>([
    ['the spellings of a path', (count) => void spellingsOf(`${origin}${slashes(count)}x`)],
    ['the landing of a hash page', (count) => void classifyLanding(`${origin}/#/a${slashes(count)}x`, `${origin}/#/a${slashes(count)}y`, { loginPaths: ['/login'] })],
    ['the trail of the links of a crawl', (count) => noteNamed(newLinkTrail(), `${origin}/#/a${slashes(count)}x`)],
    ['the exclude globs', (count) => void matchesExcludeGlobs(['/admin/**'], `/a${slashes(count)}x`)],
  ])('costs in proportion to its length for %s', (_name, work) => {
    expectLinear(work, SLASHES);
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
  it('costs in proportion to the number of links with a language parameter', () => {
    const links = (length: number): string[] => Array.from({ length }, (_, i) => `${origin}/page-${i}?hl=de`);
    expectLinear((length) => void count(links(length)), 4000);
  });
});
