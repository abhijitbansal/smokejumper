/** A card of the fix list names the thing: the element and the amount, from `details`, `selector` and `request` (D446). */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { titleOf } from '../src/html/copy';
import { findingItem } from '../src/html/tab-findings';
import { fixList } from '../src/html/tab-overview';
import { report, textOf } from './helpers';
import { ctxOf, mustFix } from './html-overview-shared';

const listOf = (f: Finding): string => fixList(ctxOf(report([f])));

/** The words of the card's thing, or null when the card names none. */
function thingOf(f: Finding): string | null {
  const found = /<span data-field="thing">(.*?)<\/span>/s.exec(listOf(f));
  return found === null ? null : textOf(found[1]!);
}

const overflowAt = (details: Record<string, unknown>, over: Partial<Finding> = {}): Finding =>
  mustFix({ source: 'overflow', selector: 'button.next', details, ...over });
const contrastWith = (details: Record<string, unknown>): Finding =>
  mustFix({ source: 'a11y', selector: 'p.note', details: { ruleId: 'color-contrast', ...details } });
const perfWith = (details: Record<string, unknown>, over: Partial<Finding> = {}): Finding =>
  mustFix({ source: 'perf', selector: undefined, details, ...over });

describe('the thing a fix names', () => {
  it.each<[string, Finding, string]>([
    ['a sideways scroll, by how far', overflowAt({ kind: 'page-scroll', rightEdge: 382, viewportWidth: 375 }), 'button.next, 7 px past the edge at 375 px'],
    ['clipped text, by how much', overflowAt({ kind: 'clip', scrollWidth: 420, clientWidth: 300, viewportWidth: 375 }), 'button.next, 120 px cut off at 375 px'],
    ['pale text, by its contrast', contrastWith({ contrast: { ratio: 4.32, needed: 4.5, fg: '#777777', bg: '#ffffff' } }), 'p.note, 4.32:1, needs 4.5:1'],
    [
      'a broken link, by its status and path',
      mustFix({ source: 'broken-links', selector: 'footer a', details: { url: 'http://localhost:3100/about', status: 404 } }),
      '404 /about',
    ],
    [
      'a link that gave no answer',
      mustFix({ source: 'broken-links', selector: 'footer a', details: { url: 'http://localhost:3100/about', status: null } }),
      '/about did not answer',
    ],
    [
      'a failed request, by its status, method and path',
      mustFix({ source: 'failed-requests', selector: undefined, request: { method: 'GET', url: 'http://localhost:3100/api/x?page=2', status: 500 } }),
      '500 GET /api/x?page=2',
    ],
    [
      'a failed request to another host, with the host',
      mustFix({ source: 'failed-requests', selector: undefined, request: { method: 'GET', url: 'https://cdn.example.test/a.js', status: 404 } }),
      '404 GET cdn.example.test/a.js',
    ],
    [
      'a request with no response, by the browser error',
      mustFix({ source: 'failed-requests', selector: undefined, request: { method: 'POST', url: 'http://localhost:3100/api/x', failure: 'net::ERR_FAILED' } }),
      'net::ERR_FAILED POST /api/x',
    ],
    [
      'a duplicate request, by its count',
      mustFix({ source: 'duplicate-requests', selector: undefined, request: { method: 'GET', url: 'http://localhost:3100/api/items' }, details: { count: 2 } }),
      'GET /api/items, sent 2 times',
    ],
    ['a slow page measured twice', perfWith({ ruleId: 'slow-load', actual: 10_700, secondMs: 10_100 }), '10.7 s, then 10.1 s'],
    ['a slow page measured once', perfWith({ ruleId: 'slow-load', actual: 10_700 }), '10.7 s'],
    [
      'a slow page whose stored time is the second one, with both times in its message',
      perfWith({ ruleId: 'slow-load', actual: 2100, secondMs: 2100 }, { message: 'The page took 10.7 s, then 2.1 s on a second load' }),
      '10.7 s, then 2.1 s',
    ],
    ['a slow page whose stored time is the second one and no message names both', perfWith({ ruleId: 'slow-load', actual: 2100, secondMs: 2100 }), '2.1 s on a second load'],
    [
      'a slow request, by what was asked and how long',
      perfWith({ ruleId: 'slow-request', actual: 6200, url: 'http://localhost:3100/api/feed' }, { message: 'GET /api/feed took 6.2 s (limit 5 s)' }),
      'GET /api/feed, 6.2 s',
    ],
    [
      'a request that never finished, said as that',
      perfWith({ ruleId: 'slow-request', actual: 10_000, pending: true }, { message: 'GET /api/feed did not finish within 10 s' }),
      'GET /api/feed did not finish',
    ],
    [
      'a speed tip about a file, by the file and its size',
      perfWith({ ruleId: 'large-js', actual: 421_888, unit: 'bytes', url: 'http://localhost:3100/app.js' }),
      '/app.js, 412 KB',
    ],
    ['a speed tip about the page, by its amount', perfWith({ ruleId: 'heavy-page', actual: 3_879_731, unit: 'bytes' }), '3.7 MB'],
    ['a security finding, by its subject', mustFix({ source: 'security', selector: undefined, details: { ruleId: 'missing-headers', subject: 'content-security-policy' } }), 'content-security-policy'],
    ['a console error, by its message', mustFix({ source: 'console', selector: undefined, message: 'TypeError: x is undefined' }), 'TypeError: x is undefined'],
    ['any other finding, by its element', mustFix({ source: 'a11y', selector: 'img.hero', details: { ruleId: 'image-alt' } }), 'img.hero'],
  ])('is %s', (_label, f, thing) => {
    expect(thingOf(f)).toBe(thing);
  });

  it('is absent for a page that could not be checked: the title and the route say it all', () => {
    expect(thingOf(mustFix({ source: 'page', selector: undefined, details: { kind: 'unreachable' } }))).toBeNull();
  });

  // a report written before these fields existed, or edited by hand: the element alone, never a number made up
  it.each<[string, Record<string, unknown>]>([
    ['no amount field', { kind: 'page-scroll' }],
    ['text where a number is expected', { kind: 'page-scroll', rightEdge: '382', viewportWidth: 375 }],
    ['an edge inside the screen', { kind: 'page-scroll', rightEdge: 375, viewportWidth: 375 }],
    ['no screen width', { kind: 'page-scroll', rightEdge: 382 }],
  ])('names the element alone for %s', (_label, details) => {
    expect(thingOf(overflowAt(details))).toBe('button.next');
  });

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['not an object', '4.32'],
    ['without a needed ratio', { ratio: 4.32, fg: '#777777' }],
  ])('names a pale element alone when its contrast is %s', (_label, contrast) => {
    expect(thingOf(contrastWith({ contrast }))).toBe('p.note');
  });

  it('cuts a long selector at 80 characters and keeps its end and the amount', () => {
    const selector = `${'div.wrapper > '.repeat(12)}button.next`;
    const thing = thingOf(overflowAt({ kind: 'page-scroll', rightEdge: 382, viewportWidth: 375 }, { selector }))!;
    expect([...thing]).toHaveLength(80);
    expect(thing.startsWith('…')).toBe(true);
    expect(thing.endsWith('button.next, 7 px past the edge at 375 px')).toBe(true);
  });

  it('cuts a long message at 80 characters and keeps its start', () => {
    const thing = thingOf(mustFix({ source: 'console', selector: undefined, message: `Error: ${'a'.repeat(200)}` }))!;
    expect([...thing]).toHaveLength(80);
    expect(thing.startsWith('Error: a')).toBe(true);
    expect(thing.endsWith('…')).toBe(true);
  });

  it('cuts by characters, so a pair of code units is never split', () => {
    const thing = thingOf(mustFix({ source: 'console', selector: undefined, message: '😀'.repeat(100) }))!;
    expect(thing).toBe(`${'😀'.repeat(79)}…`);
  });

  it.each<[string, Finding]>([
    ['a selector', mustFix({ source: 'a11y', selector: 'a[title="<img src=x>"]', details: { ruleId: 'link-name' } })],
    ['a message', mustFix({ source: 'console', selector: undefined, message: 'bad <img src=x> here' })],
    ['a subject', mustFix({ source: 'security', selector: undefined, details: { ruleId: 'cookie-flags', subject: '<img src=x>' } })],
  ])('shows markup in %s as text', (_label, f) => {
    expect(listOf(f)).not.toContain('<img');
    expect(textOf(listOf(f))).toContain('<img src=x>');
  });
});

describe('the elements like the one a fix names', () => {
  it.each([
    [1, 'and 1 more like it'],
    [3, 'and 3 more like it'],
  ])('says there are %i more', (sameKind, words) => {
    expect(textOf(listOf(overflowAt({ sameKind })))).toContain(words);
  });

  it.each([0, -1, 1.5, '2', null, undefined])('says nothing for %s', (sameKind) => {
    expect(textOf(listOf(overflowAt({ sameKind })))).not.toContain('more like it');
  });
});

describe('the title of an accessibility fix', () => {
  const a11y = (ruleId: string, help?: string): Finding => mustFix({ source: 'a11y', details: { ruleId, ...(help === undefined ? {} : { help }) } });

  it('names a common rule in plain words, the same on the fix list and on its card', () => {
    const ctx = ctxOf(report([a11y('color-contrast', 'Elements must meet minimum color contrast ratio thresholds')]));
    expect(textOf(fixList(ctx))).toContain('Text is hard to read against its background');
    expect(textOf(findingItem(ctx, ctx.groups[0]!))).toContain('Text is hard to read against its background');
  });

  it("uses axe's own help text for a rule with no words of its own, on both", () => {
    const ctx = ctxOf(report([a11y('blink', '<blink> elements are deprecated and must not be used')]));
    for (const html of [fixList(ctx), findingItem(ctx, ctx.groups[0]!)]) {
      expect(html).not.toContain('<blink>');
      expect(textOf(html)).toContain('<blink> elements are deprecated and must not be used');
    }
  });

  it('says only that it is an accessibility problem when the report holds no help text', () => {
    expect(textOf(listOf(a11y('blink')))).toContain(titleOf('a11y'));
  });

  it('cuts a very long help text at 80 characters', () => {
    expect(titleOf('a11y', 'blink', 'x'.repeat(200))).toBe(`${'x'.repeat(79)}…`);
  });
});
