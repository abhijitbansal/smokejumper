/**
 * The order of the fix list inside one level: what the visitor loses first (the page or a journey does not work; something is
 * missing or cannot be reached; a control some visitors cannot use; everything else), then more routes, then severity, the
 * criticality of the route and the id. Order only: no level, count or gate changes.
 */
import { describe, expect } from 'vitest';
import { fc, it } from '@fast-check/vitest';
import type { Finding } from '@smokejumper/core';
import { fixList } from '../src/html/tab-overview';
import { dataValues, finding, report, textOf } from './helpers';
import { ctxOf, mustFix } from './html-overview-shared';

const order = (findings: Finding[]): string[] => dataValues(fixList(ctxOf(report(findings))), 'fix');

/** Each finding has a selector of its own, so no two read as one card. */
const at = (id: string, over: Partial<Finding>): Finding => mustFix({ id, selector: `#${id}`, ...over });

const a11y = (id: string, ruleId: string, over: Partial<Finding> = {}): Finding => at(id, { source: 'a11y', severity: 'critical', details: { ruleId }, ...over });
const sideways = (id: string, past: number, over: Partial<Finding> = {}): Finding =>
  at(id, { source: 'overflow', details: { kind: 'page-scroll', viewportWidth: 375, rightEdge: 375 + past }, ...over });
const scripted = (id: string, message: string, over: Partial<Finding> = {}): Finding => at(id, { source: 'console', selector: undefined, message, ...over });

const failedRequest = (id: string, path: string, over: Partial<Finding> = {}): Finding =>
  at(id, { source: 'failed-requests', selector: undefined, severity: 'medium', request: { method: 'GET', url: `http://localhost:3100${path}`, status: 500 }, ...over });

describe('the order of the fix list, by what the visitor loses', () => {
  it('puts a page that does not work first, then what is missing, then a control some cannot use, then the rest', () => {
    const findings = [
      at('rest', { source: 'duplicate-requests', severity: 'critical', selector: undefined, message: 'twice' }),
      a11y('name', 'link-name'),
      at('dead', { source: 'broken-links', severity: 'medium', details: { url: 'http://localhost:3100/sale', status: 404 } }),
      scripted('boom', 'Uncaught exception: cart is undefined', { severity: 'medium' }),
    ];
    expect(order(findings)).toEqual(['boom', 'dead', 'name', 'rest']);
  });

  it.each<[string, Finding]>([
    ['a page that did not load', at('x', { source: 'page', severity: 'low', details: { kind: 'unreachable' } })],
    ['a failed journey step', at('x', { source: 'flow', severity: 'low' })],
    ['an uncaught exception', scripted('x', 'Uncaught exception: boom', { severity: 'low' })],
  ])('puts %s above a dead link of higher severity', (_label, broken) => {
    const dead = at('dead', { source: 'broken-links', severity: 'critical', details: { url: 'http://localhost:3100/sale', status: 404 } });
    expect(order([dead, broken])).toEqual(['x', 'dead']);
  });

  it.each<[string, Finding]>([
    ['a dead link', at('x', { source: 'broken-links', severity: 'low' })],
    ['a failed image', failedRequest('x', '/hero.png', { severity: 'low' })],
    ['a covered button', at('x', { source: 'layout', severity: 'low', details: { ruleId: 'covered' } })],
    ['clipped text', at('x', { source: 'overflow', severity: 'low', details: { kind: 'clip', scrollWidth: 300, clientWidth: 200 } })],
    ['a wide sideways scroll', sideways('x', 40, { severity: 'low' })],
  ])('puts %s above a nameless button of higher severity', (_label, missing) => {
    expect(order([a11y('name', 'button-name'), missing])).toEqual(['x', 'name']);
  });

  it.each(['link-name', 'button-name', 'label', 'select-name', 'input-image-alt', 'nested-interactive', 'aria-hidden-focus', 'scrollable-region-focusable', 'aria-hidden-body', 'aria-dialog-name'])(
    'counts %s as a control that some visitors cannot use, above a contrast fault',
    (rule) => {
      expect(order([a11y('text', 'color-contrast'), a11y('x', rule, { severity: 'low' })])).toEqual(['x', 'text']);
    },
  );

  it.each<[string, number, string[]]>([
    ['39 px is a few pixels: below a nameless link', 39, ['name', 'scroll']],
    ['40 px is a wide scroll: above a nameless link', 40, ['scroll', 'name']],
  ])('%s', (_label, past, expected) => {
    expect(order([sideways('scroll', past, { severity: 'high' }), a11y('name', 'link-name')])).toEqual(expected);
  });

  it('keeps a sideways scroll with no measured amount among what is missing', () => {
    expect(order([a11y('name', 'link-name'), at('scroll', { source: 'overflow', details: { kind: 'page-scroll' } })])).toEqual(['scroll', 'name']);
  });

  it('takes the widest member of a sideways scroll on several screens', () => {
    const shared = 's'.repeat(64);
    const findings = [a11y('name', 'link-name'), sideways('few', 3, { groupKey: shared }), sideways('wide', 120, { groupKey: shared, viewports: [768] })];
    expect(order(findings)).toEqual(['few', 'name']);
  });

  it('leaves content that only runs into the next block among the rest', () => {
    const spills = at('spills', { source: 'layout', severity: 'critical', details: { ruleId: 'spills' } });
    expect(order([spills, a11y('name', 'link-name', { severity: 'low' })])).toEqual(['name', 'spills']);
  });

  it('puts a console.error behind the failed request it repeats', () => {
    const echo = scripted('echo', 'console.error: GET /api/cart failed with 500', { severity: 'critical' });
    expect(order([echo, failedRequest('call', '/api/cart')])).toEqual(['call', 'echo']);
  });

  // it names the request, and still the page broke: an app that does not catch the failure stops there
  it('keeps an uncaught error that names a failed request above it: the page broke', () => {
    const boom = scripted('boom', 'Uncaught exception: GET http://localhost:3100/api/cart failed with 500; the page was unmounted', { severity: 'medium' });
    expect(order([failedRequest('call', '/api/cart', { severity: 'critical' }), a11y('name', 'link-name'), boom])).toEqual(['boom', 'call', 'name']);
  });
});

describe('the failed requests of one host, page and status', () => {
  const image = (id: string, host: string, over: Partial<Finding> = {}): Finding =>
    at(id, { source: 'failed-requests', selector: undefined, severity: 'high', request: { method: 'GET', url: `http://${host}/${id}.png`, status: 403 }, ...over });
  const four = ['a', 'b', 'c', 'd'].map((id) => image(id, 'cdn.example.test'));

  it('are one card that says how many, so one dead host leaves room for the other faults', () => {
    const html = fixList(ctxOf(report([...four, a11y('name', 'link-name')])));
    expect(dataValues(html, 'fix')).toEqual(['a', 'name']);
    expect(textOf(html)).toContain('403 GET cdn.example.test/a.png and 3 more from this host');
    expect(textOf(html)).toContain('stands for 4 problems');
    expect(textOf(html)).toContain('Fix these first 5');
  });

  it('names the address of each request in the fold, for four equal links tell a reader nothing', () => {
    const fold = /<details class="also">[\s\S]*?<\/details>/.exec(fixList(ctxOf(report(four))))?.[0] ?? '';
    expect([...fold.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1]!))).toEqual(
      ['a', 'b', 'c', 'd'].map((id, i) => `Problem ${i + 1} on /products 403 GET cdn.example.test/${id}.png`),
    );
  });

  // two paths of the app's own server are often two faults, and one card would let the second pass for the first
  it('keeps two endpoints of the app itself apart, though they failed alike on one page', () => {
    const own = ['cart', 'user'].map((id) => image(id, 'localhost:3100'));
    expect(own[0]!.url).toContain('http://localhost:3100/'); // control: the host of the page
    expect(dataValues(fixList(ctxOf(report(own))), 'fix')).toEqual(['cart', 'user']);
  });

  it.each<[string, Finding]>([
    ['another host', image('x', 'img.example.test')],
    ['another method', image('x', 'cdn.example.test', { request: { method: 'POST', url: 'http://cdn.example.test/x.png', status: 403 } })],
    ['another status', image('x', 'cdn.example.test', { request: { method: 'GET', url: 'http://cdn.example.test/x.png', status: 500 } })],
    ['no answer at all', image('x', 'cdn.example.test', { request: { method: 'GET', url: 'http://cdn.example.test/x.png', failure: 'net::ERR_ABORTED' } })],
    ['another page', image('x', 'cdn.example.test', { route: '/about' })],
  ])('keeps %s apart', (_label, other) => {
    expect(dataValues(fixList(ctxOf(report([four[0]!, other]))), 'fix')).toHaveLength(2);
  });
});

describe('the order inside one class', () => {
  it('puts a fault on more routes above a more severe one on a single route', () => {
    const shared = 'w'.repeat(64);
    const findings = [a11y('one', 'link-name'), a11y('w1', 'button-name', { severity: 'medium', groupKey: shared, route: '/a' }), a11y('w2', 'button-name', { severity: 'medium', groupKey: shared, route: '/b' })];
    expect(order(findings)).toEqual(['w1', 'one']);
  });

  it('counts the routes of a card that stands for several groups', () => {
    const same = (id: string, route: string): Finding => at(id, { source: 'broken-links', severity: 'medium', selector: undefined, route, details: { url: 'http://localhost:3100/sale', status: 404 } });
    const other = (id: string, route: string): Finding => at(id, { source: 'broken-links', severity: 'high', groupKey: 'o'.repeat(64), selector: undefined, route, details: { url: 'http://localhost:3100/old', status: 404 } });
    expect(order([other('o1', '/a'), other('o2', '/b'), same('s1', '/c'), same('s2', '/d'), same('s3', '/e')])).toEqual(['s1', 'o1']);
  });

  it('orders the suggestions of a green run the same way', () => {
    const suggestion = (f: Finding): Finding => ({ ...f, gating: false });
    expect(order([suggestion(a11y('text', 'color-contrast')), suggestion(at('cover', { source: 'layout', severity: 'medium', details: { ruleId: 'covered' } }))])).toEqual(['cover', 'text']);
  });

  it('changes no count and no level', () => {
    const html = fixList(ctxOf(report([a11y('name', 'link-name'), scripted('boom', 'Uncaught exception: x'), finding({ id: 'soft', gating: false })])));
    expect(dataValues(html, 'level')).toEqual(['must', 'must', 'should']);
    expect(textOf(html)).toContain('Fix these first 3');
  });

  const kinds = [a11y('a', 'link-name'), scripted('b', 'Uncaught exception: x'), sideways('c', 3), sideways('d', 90), at('e', { source: 'broken-links' }), failedRequest('f', '/api/cart'), scripted('g', 'console.error: /api/cart gone')];

  it.prop([fc.shuffledSubarray(kinds, { minLength: kinds.length, maxLength: kinds.length })])('does not depend on the order of the findings', (findings) => {
    expect(order(findings)).toEqual(order(kinds));
  });
});
