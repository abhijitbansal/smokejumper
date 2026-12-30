/** One list, "Fix these first": code problems and AI findings together, in the order of what a visitor loses. */
import { describe, expect, it } from 'vitest';
import type { Finding, Report, StoredReviewFinding } from '@smokejumper/core';
import { mustFixOrder, renderFixBlock, renderMarkdown, spliceFixes } from '../src/index';
import { COPY } from '../src/html/copy';
import { fixList } from '../src/html/tab-overview';
import { groupedWarnings } from '../src/warnings';
import { dataValues, finding, report, textOf } from './helpers';
import { baseRun, ctxOf, mustFix, overviewOf, partOf, partsOf, T } from './html-overview-shared';
import { header, on, routesUpTo, siteReport } from './site-wide-fixture';

const ai = (title: string, severity: StoredReviewFinding['severity'], over: Partial<StoredReviewFinding> = {}): StoredReviewFinding => ({
  route: '/a', severity, confidence: 'medium', category: 'visual', title, detail: 'd', evidence: 'e', ...over,
});
const withAi = (r: Report, findings: StoredReviewFinding[]): Report => ({ ...r, review: { reviewer: {}, ingestedAt: T, kind: 'pages', findings } });
const order = (r: Report): string[] => [...fixList(ctxOf(r)).matchAll(/<h3><a[^>]*>(.*?)<\/a>/gs)].map((m) => textOf(m[1]!));
const request = (url: string, resourceType: string, over: Partial<Finding> = {}): Finding =>
  mustFix({ source: 'failed-requests', url: 'https://www.shop.example/', message: `GET ${url} failed`, request: { method: 'GET', url, failure: 'net::ERR_FAILED', resourceType }, ...over });

// a card is named by its first finding, so one that fails the run must never go into the card of one that does not
describe('a problem that fails the run beside advice that reads the same', () => {
  const pairs: Array<[string, (over: Partial<Finding>) => Finding]> = [
    ['requests of one other host', (over) => request(`https://cdn.other.example/${over.id}.js`, 'script', over)],
    ['pages that did not load', (over) => mustFix({ source: 'page', message: 'did not load', route: `/${over.id}`, url: `http://localhost:3100/${over.id}`, details: { kind: 'load-failed' }, ...over })],
    ['boxes with one right edge', (over) => mustFix({ source: 'overflow', selector: `.${over.id}`, message: 'too wide', details: { kind: 'page-scroll', tag: 'div', viewportWidth: 375, rightEdge: 420 }, ...over })],
  ];
  it.each(pairs.flatMap(([what, make]) => [[what, 'a', 'b', make], [what, 'b', 'a', make]] as const))('stays in the list as what must be fixed: %s, with the ids %s and %s', (_what, fails, advises, make) => {
    const r = report([make({ id: fails }), make({ id: advises, gating: false, severity: 'high' })]);
    expect(mustFixOrder(r)).toMatchObject([{ first: { id: fails }, findings: 1 }]);
    expect(dataValues(fixList(ctxOf(r)), 'fix')).toContain(fails);
  });
});

describe('two cards of one title in the list', () => {
  // a failing and an advisory problem that read the same are two cards (D664)
  const box = (id: string, route: string, over: Partial<Finding> = {}): Finding =>
    mustFix({ id, source: 'overflow', selector: `.${id}`, route, url: `http://localhost:3100${route}`, message: 'too wide', details: { kind: 'page-scroll', tag: 'div', viewportWidth: 375, rightEdge: 420 }, ...over });
  const advisory = { gating: false, severity: 'high' } as const;
  const [plain] = order(report([box('a', '/a')]));

  it('names the page on each, where the pages differ', () => {
    expect(order(report([box('a', '/a'), box('b', '/b', advisory)]))).toEqual([`${plain} (/a)`, `${plain} (/b)`]);
  });

  it('names the element on each, where the page is one', () => {
    expect(order(report([box('a', '/a'), box('b', '/a', advisory)]))).toEqual([`${plain} (.a, 45 px past the edge at 375 px)`, `${plain} (.b, 45 px past the edge at 375 px)`]);
  });

  it('names the element on those that share a page, and the page on one that does not', () => {
    const wider = { details: { kind: 'page-scroll', tag: 'div', viewportWidth: 375, rightEdge: 500 } };
    const titles = order(report([box('a', '/a'), box('b', '/a', advisory), box('c', '/b', wider)]));
    expect(titles.sort()).toEqual([`${plain} (.a, 45 px past the edge at 375 px)`, `${plain} (.b, 45 px past the edge at 375 px)`, `${plain} (/b)`].sort());
  });
});

describe('the order of the one list', () => {
  const link = (over: Partial<Finding> = {}): Finding => mustFix({ id: 'link', source: 'broken-links', message: 'dead link /x', ...over });

  it('puts what must be fixed first, then what the model is sure a visitor loses', () => {
    const r = withAi(report([link()]), [ai('weak', 'medium'), ai('strong', 'high')]);
    expect(order(r).slice(1)).toEqual(['strong', 'weak']);
    expect(dataValues(fixList(ctxOf(r)), 'fix')).toEqual(['link']);
  });

  it('puts a blocked script of another party behind a real loss, and keeps it in the list', () => {
    const blocked = request('https://tags.other.example/t.js', 'script', { id: 'tag' });
    const r = withAi(report([blocked]), [ai('The menu opens the wrong page', 'high')]);
    const html = fixList(ctxOf(r));
    expect(html.indexOf('data-ai-item')).toBeLessThan(html.indexOf('data-fix="tag"'));
    expect(dataValues(html, 'fix')).toEqual(['tag']);
  });

  it.each([
    ['a script of the same site on another host', request('https://static.shop.example/app.js', 'script', { id: 'own' })],
    ['a picture of another party, which a visitor sees missing', request('https://cdn.other.example/a.png', 'image', { id: 'own' })],
  ])('does not hold back %s (control)', (_label, f) => {
    const html = fixList(ctxOf(withAi(report([f]), [ai('x', 'high')])));
    expect(html.indexOf('data-fix="own"')).toBeLessThan(html.indexOf('data-ai-item'));
  });

  const bundle = 'https://build.other.example/app.js';
  const answered = (status: number | undefined, blankPage: boolean): Finding =>
    request(bundle, 'script', { id: 'own', request: { method: 'GET', url: bundle, resourceType: 'script', ...(status === undefined ? { failure: 'net::ERR_BLOCKED_BY_CLIENT' } : { status }) }, details: blankPage ? { blankPage: true } : {} });
  it.each([
    ['answers an error status and the page shows nothing without it', answered(404, true), true],
    ['answers an error status on a page that shows its content', answered(404, false), false],
    ['got no answer at all, on a page that shows nothing', answered(undefined, true), false],
  ])('a script of another domain that %s stands before the AI finding: %s', (_label, f, before) => {
    const html = fixList(ctxOf(withAi(report([f]), [ai('x', 'high')])));
    expect(html.indexOf('data-fix="own"') < html.indexOf('data-ai-item')).toBe(before);
    expect(dataValues(html, 'fix')).toEqual(['own']);
  });

  it('never lets many failures push out the three strongest others', () => {
    const many = Array.from({ length: 9 }, (_, i) => mustFix({ id: `l${i}`, selector: `.l${i}` }));
    const html = fixList(ctxOf(withAi(report(many), ['a', 'b', 'c', 'd'].map((t) => ai(t, 'high')))));
    expect(dataValues(html, 'fix')).toHaveLength(4);
    expect(dataValues(html, 'ai-item')).toHaveLength(3);
    expect(textOf(html)).toContain(COPY.overview.fixRest(5));
    expect(textOf(html)).toContain(COPY.overview.aiRest(1));
  });

  it('leaves findings of low importance to the small polish, by page', () => {
    const r = withAi(report([link()]), [ai('tiny one', 'low', { suggestion: 'Align it.' }), ai('tiny two', 'low', { route: '/b' }), ai('tiny everywhere', 'low', { alsoOn: ['/b', '/c'] })]);
    expect(textOf(fixList(ctxOf(r)))).not.toContain('tiny');
    const polish = partOf(overviewOf(r), 'polish');
    expect(polish).toMatch(/^data-part="polish"><summary>/);
    const said = textOf(polish);
    expect(said).toContain('Small polish');
    expect(said).toContain('tiny one: Align it.');
    expect(said.indexOf('tiny everywhere')).toBeLessThan(said.indexOf('tiny one'));
  });

  it('says what to do for an AI finding: its suggestion, else its detail', () => {
    expect(textOf(fixList(ctxOf(withAi(report([]), [ai('x', 'high', { suggestion: 'Move it up.' })]))))).toContain('Move it up.');
    expect(textOf(fixList(ctxOf(withAi(report([]), [ai('x', 'high', { detail: 'It hides the price.' })]))))).toContain('It hides the price.');
  });

  it('shows no all-clear beside something to fix', () => {
    const parts = partsOf(overviewOf(withAi(report([]), [ai('x', 'high')])));
    expect(parts).toContain('fix-list');
    expect(parts).not.toContain('all-clear');
  });
});

describe('a picture in the list', () => {
  const marked = { path: 'evidence/a.png', viewport: 375, box: true };

  it('is the finding\'s own, and none when the run has only a screenshot of the page', () => {
    const own = mustFix({ evidence: { pictures: [marked] } });
    expect(fixList(ctxOf(report([own])))).toContain('src="evidence/a.png"');
    const plain = mustFix({ evidence: { screenshot: 'screenshots/a@375.png' } });
    expect(fixList(ctxOf(report([plain])))).not.toContain('<img');
  });

  it('of an AI finding is there only with a measured place', () => {
    const shot = { route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page' as const, status: 200, durationMs: 1, metrics: {}, screenshot: 'screenshots/a@375.png' };
    const place = { picture: 'screenshots/a@375.png', box: { x: 10, y: 10, width: 50, height: 20 }, size: { width: 375, height: 800 } };
    const listOf = (f: StoredReviewFinding): string => fixList(ctxOf(withAi(report([], { pages: [shot] }), [f])));
    expect(listOf(ai('x', 'high', { at: 'Buy', place }))).toContain('src="screenshots/a@375.png"');
    expect(listOf(ai('x', 'high', { evidence: 'a@375.png' }))).not.toContain('<img');
  });

  it('never takes a path outside the run', () => {
    expect(fixList(ctxOf(report([mustFix({ evidence: { pictures: [{ ...marked, path: '../../x.png' }] } })])))).not.toContain('<img');
  });
});

describe('problems of every page', () => {
  const PAGES = routesUpTo(6);

  it('stand in the list when they fail the run, and in the closed group when they cost a visitor nothing', () => {
    const logo = PAGES.map((r) => on(r, 'logo', { gating: true, severity: 'high' }));
    const html = overviewOf(siteReport(PAGES, [...logo, ...PAGES.map((r) => header(r, 'referrer-policy'))]));
    expect(dataValues(partOf(html, 'fix-list').split('data-part="site-wide"')[0]!, 'fix')).toEqual(['logo-p1']);
    expect(textOf(partOf(html, 'site-wide'))).toContain('A safety header is missing');
    expect(partsOf(html).indexOf('fix-list')).toBeLessThan(partsOf(html).indexOf('site-wide'));
  });
});

describe('a problem of every page that the list has no room for', () => {
  it('stands in the closed group, so that the Overview still tells it', () => {
    const PAGES = routesUpTo(6);
    const cut = Array.from({ length: 5 }, (_, i) => mustFix({ id: `cut${i}`, selector: `.c${i}`, route: '/p1' }));
    const html = overviewOf(siteReport(PAGES, [...cut, ...PAGES.map((r) => on(r, 'logo', { gating: true, severity: 'high' }))]));
    expect(dataValues(html, 'fix')).not.toContain('logo-p1');
    expect(partOf(html, 'site-wide')).toContain('#finding-logo-p1');
  });
});

describe('the run details', () => {
  it('hold the setup, the counts, the AI status and the warnings, closed', () => {
    const html = overviewOf({ ...report([mustFix()]), warnings: ['something odd'] });
    const inside = partOf(html, 'details');
    expect(inside).toMatch(/^data-part="details"[^>]*><summary>/);
    expect(partsOf(inside)).toEqual(expect.arrayContaining(['run-setup', 'by-kind', 'by-route', 'ai-status']));
    expect(textOf(inside)).toContain('something odd');
  });

  it('tell equal warnings of several pages as one line', () => {
    const busy = (r: string): string => `${r}@375,768: https://a.example${r} was still loading after 10 s; it was measured while busy`;
    expect(groupedWarnings([busy('/'), 'page limit reached', busy('/b'), busy('/c'), busy('/c')])).toEqual([
      { first: busy('/'), others: [busy('/b'), busy('/c')] },
      { first: 'page limit reached', others: [] },
    ]);
  });
});

describe('a failed journey of a draft', () => {
  const failed = (): Report => {
    const r = report([]);
    return { ...r, summary: { ...r.summary, draftFailures: { specs: 1, findings: 1, journeys: 1 } } };
  };

  it('never reads "Passed"', () => {
    const verdict = textOf(partOf(overviewOf(failed()), 'verdict')).split('Gate:')[0]!;
    expect(verdict).not.toMatch(/passed/i);
    expect(verdict).toContain('1 journey failed');
    expect(renderMarkdown(failed())).not.toMatch(/\*\*Passed/);
  });

  it('a run with none reads "Passed" (control)', () => {
    expect(textOf(partOf(overviewOf(report([])), 'verdict'))).toContain('Passed');
  });
});

describe('the same order outside the page', () => {
  const r = withAi(report([request('https://tags.other.example/t.js', 'script', { id: 'tag' }), mustFix({ id: 'link', source: 'broken-links', message: 'dead link' })], { run: baseRun }), [ai('Strong @someone', 'high', { suggestion: 'Do it.' })]);

  it('in summary.md, ahead of the table, with the text of a model as text', () => {
    const md = renderMarkdown(r);
    const block = renderFixBlock(r)!;
    expect(md).toContain(block);
    expect(md.indexOf(block)).toBeLessThan(md.indexOf('| Level |'));
    const lines = block.split('\n').filter((l) => /^\d+\. /.test(l));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Must fix');
    expect(lines[1]).toContain('AI');
    expect(lines[1]).not.toContain(' @someone');
    expect(lines[2]).toContain('t.js');
  });

  it('a review that comes later puts its findings in the list of an earlier summary', () => {
    const { review: _review, ...before } = r;
    expect(spliceFixes(renderMarkdown(before as Report), renderFixBlock(r))).toContain(renderFixBlock(r)!);
    expect(spliceFixes('no markers here', renderFixBlock(r))).toBe('no markers here');
  });

  it('in the terminal: the findings that fail the run, one for each fix', () => {
    expect(mustFixOrder(r).map((x) => x.first.id)).toEqual(['link', 'tag']);
    expect(mustFixOrder(report([finding({ gating: false })]))).toEqual([]);
  });
});
