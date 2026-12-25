/** The pictures of an AI finding on the Review tab: the ones it names, never one the run did not take, and no box. */
import { describe, expect, it } from 'vitest';
import type { PageResult, Report, ReviewFinding } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { shareRankOf } from '../src/html/share-copy';
import { report, tab, textOf } from './helpers';

const pass = (route: string, slug: string, viewport: number, over: Partial<PageResult> = {}): PageResult => ({
  route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 1, metrics: {},
  screenshot: `screenshots/${slug}@${viewport}.png`,
  screenshotFull: `screenshots/${slug}@${viewport}-full.png`,
  screenshotParts: [`screenshots/${slug}@${viewport}-part1.png`, `screenshots/${slug}@${viewport}-part2.png`],
  ...over,
});
const PAGES = [pass('/a', 'a', 375), pass('/a', 'a', 1440), pass('/b', 'b', 375), pass('/b', 'b', 1440), pass('/ba', 'b-a', 375)];

const said = (over: Partial<ReviewFinding> = {}): ReviewFinding =>
  ({ route: '/a', category: 'layout', severity: 'high', confidence: 'high', title: 'T', detail: 'D', evidence: 'E', ...over });
const reviewed = (findings: ReviewFinding[], over: Partial<Report> = {}): Report =>
  report([], { pages: PAGES, review: { reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z', findings }, ...over });
const reviewTab = (findings: ReviewFinding[], over?: Partial<Report>): string => tab(renderHtml(reviewed(findings, over)), 'review');
const sources = (html: string): string[] => [...html.matchAll(/<img [^>]*src="([^"]*)"/g)].map((m) => m[1] as string);

describe('the pictures of an AI finding', () => {
  it('shows a named picture without a click, linked to its full size', () => {
    const html = reviewTab([said({ evidence: 'screenshots/a@375.png: the price ends at the edge' })]);
    expect(sources(html)).toEqual(['screenshots/a@375.png']);
    expect(html).toContain('<a href="screenshots/a@375.png"><img loading="lazy" alt="Screenshot of /a at 375 px" src="screenshots/a@375.png"></a>');
    expect(html).not.toContain('<details class="shot">');
  });

  it('finds a picture named without its folder, and one of a second route', () => {
    expect(sources(reviewTab([said({ evidence: 'a@1440-part2.png against b@375-full.png' })]))).toEqual(['screenshots/a@1440-part2.png', 'screenshots/b@375-full.png']);
  });

  it('does not take the end of a longer name for a picture', () => {
    const html = reviewTab([said({ route: '/ba', evidence: 'b-a@375.png' })]);
    expect(sources(html)).toEqual(['screenshots/b-a@375.png']);
  });

  it('reads the detail when the evidence names no picture', () => {
    expect(sources(reviewTab([said({ detail: 'See a@375-part1.png.', evidence: 'the card "Pro"' })]))).toEqual(['screenshots/a@375-part1.png']);
  });

  it('shows at most three, once each, in the order they are named', () => {
    const evidence = 'b@375.png, a@375.png, b@375.png, a@1440.png, b@1440.png';
    expect(sources(reviewTab([said({ evidence })]))).toEqual(['screenshots/b@375.png', 'screenshots/a@375.png', 'screenshots/a@1440.png']);
  });

  it('says which part of the page a picture shows and that the place is not marked', () => {
    const text = textOf(reviewTab([said({ evidence: 'a@375-part2.png' })]));
    expect(text).toContain('/a at 375 px, part 2 of the page.');
    expect(text).toContain('The review names the picture, not the exact place, so nothing is marked on it.');
  });

  it('never shows a file that no page of the run lists', () => {
    const html = reviewTab([said({ route: '/gone', evidence: 'screenshots/other@375.png ../a.png https://example.test/x.png' })]);
    expect(html).not.toContain('<img');
    expect(html).toContain('other@375.png'); // control: the words of the evidence stay
  });

  it('never shows a listed path that leaves the run folder', () => {
    const html = reviewTab([said({ evidence: 'evil.png and a@375.png' })], { pages: [...PAGES, pass('/x', 'x', 375, { screenshot: '../evil.png' })] });
    expect(sources(html)).toEqual(['screenshots/a@375.png']);
  });
});

describe('an AI finding that names no picture', () => {
  it('has the first screen of its page one click away, at its width', () => {
    const html = reviewTab([said({ viewport: 1440, evidence: 'heading "Pro"' })]);
    expect(sources(html)).toEqual(['screenshots/a@1440.png']);
    expect(html).toMatch(/<details class="shot"><summary>Show the first screen of the page<\/summary>/);
    expect(textOf(html)).toContain('The review names no picture, so the fault may be further down.');
  });

  it('takes the narrowest width when it names none', () => {
    expect(sources(reviewTab([said()]))).toEqual(['screenshots/a@375.png']);
  });

  it('takes the page of the address it was seen on', () => {
    const variants = [pass('/p/[id]', 'p1', 375, { url: 'http://localhost:3100/p/1' }), pass('/p/[id]', 'p2', 375, { url: 'http://localhost:3100/p/2' })];
    expect(sources(reviewTab([said({ route: '/p/[id]', url: 'http://localhost:3100/p/2' })], { pages: variants }))).toEqual(['screenshots/p2@375.png']);
  });

  it('has no picture when its page has none', () => {
    expect(reviewTab([said({ route: '/none' })])).not.toContain('<img');
  });
});

describe('the printed copy of the small findings', () => {
  it('holds no second picture', () => {
    expect(sources(reviewTab([said({ severity: 'low', evidence: 'a@375.png' })]))).toEqual(['screenshots/a@375.png']);
  });
});

describe('the copy to send', () => {
  const rank = shareRankOf(reviewed([said({ evidence: 'a@1440-part2.png and b@1440-full.png' }), said({ severity: 'low', evidence: 'b@375-part1.png' })]));
  it('keeps a picture that a strong AI finding names longer than the other screens', () => {
    expect(rank('screenshots/a@1440-part2.png')).toBeLessThan(rank('screenshots/a@375-part1.png'));
    expect(rank('screenshots/b@1440-full.png')).toBeLessThan(rank('screenshots/a@375-part1.png'));
  });
  it('keeps the result and the pictures with a box longer than those', () => {
    expect(rank('report.json')).toBeLessThan(rank('screenshots/a@1440-part2.png'));
  });
  it('gives a picture of a small finding no better place', () => {
    expect(rank('screenshots/b@375-part1.png')).toBe(rank('screenshots/a@375-part1.png'));
  });
});

