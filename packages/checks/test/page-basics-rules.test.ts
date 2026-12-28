/**
 * The rules of the `page-basics` check, without a browser: what a page lacks, what counts as an internal site, and what only the
 * run as a whole can say (a repeated title, and a missing language that axe reports already).
 */
import { describe, expect, it } from 'vitest';
import type { PlacedFinding } from '@smokejumper/core';
import { isInternalHost, judgeBasics, missingBasics, titleFact, type PageHead } from '../src/page-basics-rules';

const HEAD: PageHead = { title: 'Orders', description: true, lang: true, icon: true, ogTitle: true, ogImage: true };
const BARE: PageHead = { title: '  ', description: false, lang: false, icon: false, ogTitle: false, ogImage: false };

describe('missingBasics', () => {
  it('says nothing of a page that has everything', () => {
    expect(missingBasics(HEAD, false)).toEqual([]);
  });

  it('names each thing a public page lacks', () => {
    expect(missingBasics(BARE, false).map((m) => m.rule)).toEqual(['missing-title', 'missing-description', 'missing-lang', 'missing-icon', 'missing-link-preview']);
  });

  it('asks an internal page for its title and its language only', () => {
    expect(missingBasics(BARE, true).map((m) => m.rule)).toEqual(['missing-title', 'missing-lang']);
  });

  it.each([
    [{ ogTitle: false }, 'A link to the page shows no preview: og:title is missing'],
    [{ ogImage: false }, 'A link to the page shows no preview: og:image is missing'],
    [{ ogTitle: false, ogImage: false }, 'A link to the page shows no preview: og:title and og:image are missing'],
  ])('names the part of a link preview that is missing: %j', (over, message) => {
    expect(missingBasics({ ...HEAD, ...over }, false)).toEqual([{ rule: 'missing-link-preview', message }]);
  });
});

describe('isInternalHost', () => {
  it.each(['localhost', 'app.localhost', '127.0.0.1', '[::1]', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.5', '169.254.1.1', '100.64.0.7', '0.0.0.0', '[fd12:3456::1]', '[fe80::1]', 'printer.local', 'ci.internal', 'box.lan', 'nas.home.arpa', 'web', 'shop.test'])('%s is this machine or a private network', (host) => {
    expect(isInternalHost(host)).toBe(true);
  });

  it.each(['example.com', 'www.example.org', '8.8.8.8', '172.32.0.1', '192.169.1.1', '100.128.0.1', '[2001:db8::1]', 'local.example.com', 'fdic.gov'])('%s is public', (host) => {
    expect(isInternalHost(host)).toBe(false);
  });
});

/** The findings of a run whose pages showed these titles. */
function judged(pages: Array<[route: string, title: string, over?: Partial<Parameters<typeof titleFact>[0]>]>, findings: PlacedFinding[] = []) {
  return judgeBasics(findings, pages.map(([route, title, over]) => ({ facts: [titleFact({ route, url: `http://app.example${route}`, width: 375, title, ...over })] })));
}
const repeated = (pages: Parameters<typeof judged>[0]) => judged(pages).map((f) => [f.route, f.details?.['title'], f.details?.['routes']]);

describe('judgeBasics: repeated-title', () => {
  it('is one finding for a title on two or more routes, naming them', () => {
    const [finding, ...rest] = judged([['/b', 'Shop'], ['/a', 'Shop'], ['/c', 'Other']]);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ checkId: 'page-basics', severity: 'low', gating: false, route: '/a', url: 'http://app.example/a', viewport: 375, target: 'repeated-title:Shop', message: '2 routes have the title "Shop": /a, /b', details: { ruleId: 'repeated-title', title: 'Shop', routes: ['/a', '/b'] }, evidence: {} });
  });

  it('names three routes and counts the rest', () => {
    expect(judged(['/a', '/b', '/c', '/d', '/e'].map((route) => [route, 'Shop']))[0]!.message).toBe('5 routes have the title "Shop": /a, /b, /c and 2 more');
  });

  it('says nothing of one route, at any number of widths or pages', () => {
    expect(repeated([['/a', 'Shop'], ['/a', 'Shop', { width: 1440 }], ['/products/[id]', 'Stove'], ['/products/[id]', 'Stove', { url: 'http://app.example/products/2' }]])).toEqual([]);
  });

  it('counts a route pattern for a title only when all its pages have it', () => {
    expect(repeated([['/products/[id]', 'Shop'], ['/products/[id]', 'Stove', { url: 'http://app.example/products/2' }], ['/a', 'Shop']])).toEqual([]);
    expect(repeated([['/products/[id]', 'Shop'], ['/products/[id]', 'Shop', { url: 'http://app.example/products/2' }], ['/a', 'Shop']])).toEqual([['/a', 'Shop', ['/a', '/products/[id]']]]);
  });

  it('says nothing of the #/ pages of one document', () => {
    expect(repeated([['/#/orders', 'Shop'], ['/#/cart', 'Shop'], ['/', 'Shop']])).toEqual([]);
    expect(repeated([['/#/orders', 'Shop'], ['/admin#/cart', 'Shop']])).toEqual([['/#/orders', 'Shop', ['/#/orders', '/admin#/cart']]]);
  });

  it('keeps the finding as suppressed when the routes that are left after the ignored ones are fewer than two', () => {
    const ignored = { pattern: 'repeated-title', reason: 'one page' };
    const [finding] = judged([['/a', 'Shop', { ignored }], ['/b', 'Shop']]);
    expect([finding!.suppressedBy, finding!.details?.['routes']]).toEqual([ignored, ['/a', '/b']]);
    const [live] = judged([['/a', 'Shop', { ignored }], ['/b', 'Shop'], ['/c', 'Shop']]);
    expect([live!.suppressedBy, live!.route, live!.details?.['routes']]).toEqual([undefined, '/b', ['/b', '/c']]);
  });

  it('says nothing of pages with no title: each is told that already', () => {
    expect(repeated([['/a', ''], ['/b', '']])).toEqual([]);
  });
});

describe('judgeBasics: the colour scheme of a repeated title (D572)', () => {
  /** A title that `/a` and `/b` share, one pass for each `[route, scheme]`, all at one width. */
  const seenIn = (passes: Array<[route: string, scheme?: 'dark']>) =>
    judgeBasics([], passes.map(([route, colorScheme]) => ({
      facts: [titleFact({ route, url: `http://app.example${route}`, width: 375, title: 'Shop' })],
      ...(colorScheme ? { colorScheme } : {}),
    }))).map((f) => f.colorScheme);

  it('is dark when only dark passes saw the title', () => {
    expect(seenIn([['/a', 'dark'], ['/b', 'dark']])).toEqual(['dark']);
  });

  it('is not dark when light saw it too, whichever pass of the width is told last', () => {
    expect(seenIn([['/a'], ['/a', 'dark'], ['/b'], ['/b', 'dark']])).toEqual([undefined]);
  });

  it('is not dark when one of the routes was seen in light alone', () => {
    expect(seenIn([['/a', 'dark'], ['/b']])).toEqual([undefined]);
  });
});

describe('judgeBasics: a missing language that axe reports', () => {
  const at = (checkId: PlacedFinding['checkId'], ruleId: string, route: string): PlacedFinding => ({ checkId, severity: 'low', gating: false, message: ruleId, target: ruleId, details: { ruleId }, route, url: `http://app.example${route}`, viewport: 375, evidence: {} });

  it('is left to axe on the page that axe reports, and on no other', () => {
    const findings = [at('page-basics', 'missing-lang', '/a'), at('a11y', 'html-has-lang', '/a'), at('page-basics', 'missing-lang', '/b'), at('page-basics', 'missing-title', '/a')];
    expect(judged([], findings).map((f) => `${f.checkId} ${f.message} ${f.route}`)).toEqual(['a11y html-has-lang /a', 'page-basics missing-lang /b', 'page-basics missing-title /a']);
  });
});
