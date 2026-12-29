import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { COPY, titleOf, whatToDo } from '../src/html/copy';
import type { RouteSpecFacts } from '../src/html/extras';
import { aiStatus, fixList, kindTable, limitsBlock, OVERVIEW_ROUTES, secretCallout } from '../src/html/tab-overview';
import { THEME } from '../src/html/theme';
import { dataValues, finding, report, tab, textOf } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';
import { ctxOf, overviewOf, pass, vitals, baseRun, T, times, mustFix, secretFinding, pageFinding, partsOf, partOf } from './html-overview-shared';

describe('the fix list', () => {
  it('shows the pick\'s number of fixes, most severe first, and links to the rest', () => {
    // each is its own element: two groups that read the same are one card (D447)
    const findings = [mustFix({ id: 'a', severity: 'medium', selector: '.a' }), ...times(6, (i) => mustFix({ id: `h${i}`, severity: 'high', selector: `.h${i}` })), mustFix({ id: 'c', severity: 'critical', selector: '.c' })];
    const html = fixList(ctxOf(report(findings)));
    const shown = dataValues(html, 'fix');
    expect(shown).toHaveLength(THEME.layout.fixesShown);
    expect(shown[0]).toBe('c');
    expect(html).toContain('href="#findings?level=must"');
    expect(textOf(html)).toContain(COPY.overview.fixRest(8 - THEME.layout.fixesShown));
  });

  it('orders equal severity by the number of routes, then by id', () => {
    const wide = 'w'.repeat(64);
    const findings = [
      mustFix({ id: 'b', severity: 'high', route: '/x', selector: '.b' }),
      mustFix({ id: 'a', severity: 'high', route: '/y', selector: '.a' }),
      mustFix({ id: 'w1', severity: 'high', route: '/p', groupKey: wide }),
      mustFix({ id: 'w2', severity: 'high', route: '/q', groupKey: wide }),
    ];
    expect(dataValues(fixList(ctxOf(report(findings))), 'fix')).toEqual(['w1', 'a', 'b']);
  });

  it('a list that fits has no link to the rest (control)', () => {
    expect(fixList(ctxOf(report([mustFix()])))).not.toContain('href="#findings?level=must"');
  });

  it('every fix says what to do, and where', () => {
    const html = fixList(ctxOf(report([mustFix({ source: 'overflow' })])));
    expect(textOf(html)).toContain(whatToDo('overflow'));
    expect(textOf(html)).toContain('/products');
  });

  it('is one item per group, linked to the finding of the group\'s first member', () => {
    const shared = 'g'.repeat(64);
    const html = fixList(ctxOf(report([mustFix({ id: 'first', groupKey: shared, route: '/a' }), mustFix({ id: 'second', groupKey: shared, route: '/b' })])));
    expect(dataValues(html, 'fix')).toEqual(['first']);
    expect(html).toContain('href="#finding-first"');
    expect(html).not.toContain('finding-second');
  });

  it('a group over several routes names the first route and the number of routes, and no URL count of its own', () => {
    const shared = 'g'.repeat(64);
    const members = ['/a', '/b', '/c'].map((route, i) => mustFix({ id: `m${i}`, groupKey: shared, route, url: `http://localhost:3100${route}` }));
    const text = textOf(fixList(ctxOf(report(members))));
    expect(text).toContain('/a seen on 3 routes');
    expect(text).not.toMatch(/\d+ URLs?\)/);
  });

  it('says how many URLs a pattern route stands for', () => {
    const urls = Array.from({ length: 8 }, (_, i) => `http://localhost:3100/p/${i}`);
    const html = fixList(ctxOf(report([mustFix({ route: '/[[...path]]', url: urls[0]!, urls })])));
    expect(textOf(html)).toContain(COPY.overview.whereUrls('/[[...path]]', 8));
  });

  it('on a pass lists the Should fix findings under the title Suggestions, and leaves out what is only worth a look', () => {
    const html = fixList(ctxOf(report([finding({ id: 's', gating: false, severity: 'high' }), finding({ id: 'l', gating: false, severity: 'low' })])));
    expect(html).toContain('data-list="suggestions"');
    expect(textOf(html)).toContain(COPY.overview.fixTitleSuggestions);
    expect(dataValues(html, 'fix')).toEqual(['s']);
  });

  it('on a fail is titled Fix these first, has no suggestions list, and leaves out the Should fix findings that cost a visitor nothing known (control)', () => {
    const html = fixList(ctxOf(report([mustFix({ id: 'm' }), finding({ id: 's', source: 'layout', gating: false, severity: 'high' })])));
    expect(html).not.toContain('data-list');
    expect(textOf(html)).toContain(COPY.overview.fixTitle);
    expect(dataValues(html, 'fix')).toEqual(['m']);
  });

  it.each([
    ['no finding', report([])],
    ['only findings worth a look', report([finding({ gating: false, severity: 'low' })])],
  ])('with %s there is the all-clear and no list', (_label, r) => {
    const html = fixList(ctxOf(r));
    expect(partsOf(html)).toEqual(['all-clear']);
    expect(textOf(html)).toContain(COPY.overview.allClear);
  });

  it('shows the route as text', () => {
    const html = fixList(ctxOf(report([mustFix({ route: '<img src=x onerror=1>' })])));
    expect(html).not.toContain('<img');
    expect(textOf(html)).toContain('<img src=x onerror=1>');
  });

  it('a green run has no must-fix mark and still shows the secret callout', () => {
    const html = overviewOf(report([secretFinding(), finding({ gating: false, severity: 'low' })]));
    expect(dataValues(html, 'verdict')).toEqual(['pass']);
    expect(dataValues(html, 'level')).not.toContain('must');
    expect(partsOf(html)).toContain('secret-callout');
  });
});

describe('criticality of a route (D336)', () => {
  const specs: RouteSpecFacts[] = [{ route: '/checkout', criticality: 'high' }, { route: '/about', criticality: 'low' }];

  it('among equally severe fixes the one on a high-criticality route comes first, and both carry their chip', () => {
    const findings = [mustFix({ id: 'a', severity: 'high', route: '/about', selector: '.a' }), mustFix({ id: 'b', severity: 'high', route: '/checkout', selector: '.b' })];
    const html = fixList(ctxOf(report(findings), { specs }));
    expect(dataValues(html, 'fix')).toEqual(['b', 'a']);
    expect(dataValues(html, 'criticality')).toEqual(['high', 'low']);
    expect(textOf(html)).toContain(COPY.specs.criticality.high);
  });

  it('severity still comes before criticality', () => {
    const findings = [mustFix({ id: 'b', severity: 'high', route: '/checkout', selector: '.b' }), mustFix({ id: 'c', severity: 'critical', route: '/about', selector: '.c' })];
    expect(dataValues(fixList(ctxOf(report(findings), { specs })), 'fix')).toEqual(['c', 'b']);
  });

  it('a group takes the criticality of its most critical route', () => {
    const shared = 'z'.repeat(64);
    const findings = [
      mustFix({ id: 'plain', severity: 'high', route: '/plain', selector: '.plain' }),
      mustFix({ id: 'g1', severity: 'high', route: '/about', groupKey: shared }),
      mustFix({ id: 'g2', severity: 'high', route: '/checkout', groupKey: shared }),
    ];
    const html = fixList(ctxOf(report(findings), { specs }));
    expect(dataValues(html, 'fix')).toEqual(['g1', 'plain']); // two routes beat one; and the group's chip is the highest of its routes
    expect(dataValues(html, 'criticality')).toEqual(['high']);
  });

  it('with no spec facts the fix list has no criticality chip (control)', () => {
    expect(dataValues(fixList(ctxOf(report([mustFix({ route: '/checkout' })]))), 'criticality')).toEqual([]);
  });

  it('a route of normal criticality, or with no fact, has no chip', () => {
    const facts: RouteSpecFacts[] = [{ route: '/products', criticality: 'normal' }];
    expect(dataValues(fixList(ctxOf(report([mustFix()]), { specs: facts })), 'criticality')).toEqual([]);
    expect(dataValues(fixList(ctxOf(report([mustFix({ route: '/unknown' })]), { specs })), 'criticality')).toEqual([]);
  });
});

describe('the counts by kind and by route', () => {
  const asks = (html: string, name: string): string => partOf(html, name);

  it('count and never list: a row per category with a finding, a count per level, a link to the category', () => {
    const html = kindTable(ctxOf(report([finding({ source: 'a11y', gating: true }), finding({ source: 'a11y', gating: true }), finding({ source: 'console' })])));
    expect(dataValues(html, 'category')).toEqual(['a11y', 'errors']);
    expect(dataValues(html, 'finding')).toEqual([]);
    expect(html).toContain('href="#findings?cat=a11y"');
    expect(html).toContain('href="#findings?cat=errors"');
    expect(textOf(asks(html, 'by-kind'))).toContain('2'); // two a11y problems that must be fixed
  });

  it('only the levels that have a finding have a column, so a green run has no Must fix mark', () => {
    const html = kindTable(ctxOf(report([secretFinding(), finding({ id: 'l', gating: false, severity: 'low' })])));
    expect(dataValues(html, 'level').filter((l, i, all) => all.indexOf(l) === i).sort()).toEqual(['look', 'should']);
  });

  it('a suppressed finding is counted nowhere', () => {
    expect(kindTable(ctxOf(report([finding({ status: 'suppressed', gating: false })])))).toBe('');
  });

  it('with no finding there is neither table', () => {
    expect(kindTable(ctxOf(report([])))).toBe('');
  });

  it('by route, the route with more findings comes first, then the more critical one', () => {
    const specs: RouteSpecFacts[] = [{ route: '/checkout', criticality: 'high' }, { route: '/about', criticality: 'low' }];
    const findings = [
      finding({ id: 'a1', route: '/about', groupKey: 'a1' }),
      finding({ id: 'p1', route: '/plain', groupKey: 'p1' }),
      finding({ id: 'c1', route: '/checkout', groupKey: 'c1' }),
      finding({ id: 'm1', route: '/many', groupKey: 'm1' }),
      finding({ id: 'm2', route: '/many', groupKey: 'm2' }),
    ];
    const html = asks(kindTable(ctxOf(report(findings), { specs })), 'by-route');
    const text = textOf(html);
    const order = ['/many', '/checkout', '/plain', '/about'].map((route) => text.indexOf(route));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(dataValues(html, 'criticality')).toEqual(['high', 'low']);
  });

  it('still draws the table when a hand-edited route holds half of a surrogate pair', () => {
    const html = kindTable(ctxOf(report([mustFix({ route: '/shop\ud800/cart' })])));
    expect(html).toContain('href="#findings?route=%2Fshop%EF%BF%BD%2Fcart"');
  });

  it('by route lists at most the routes of the Overview, and links each to its findings', () => {
    const findings = times(OVERVIEW_ROUTES + 3, (i) => finding({ id: `r${i}`, groupKey: `r${i}`, route: `/r${i}` }));
    const html = asks(kindTable(ctxOf(report(findings))), 'by-route');
    expect(html.match(/<th scope="row"><a href="#findings\?route=/g)).toHaveLength(OVERVIEW_ROUTES);
    expect(html).toContain('href="#findings?route=%2Fr0"');
  });

  it('by route holds no category row of its own', () => {
    const html = kindTable(ctxOf(report([finding({ source: 'a11y' })])));
    expect(dataValues(html.slice(html.indexOf('data-part="by-route"')), 'category')).toEqual([]);
  });
});

describe('the secret callout', () => {
  it('is on a run with a leaked secret and says where', () => {
    const html = secretCallout(ctxOf(report([secretFinding()])));
    expect(partsOf(html)).toEqual(['secret-callout']);
    expect(textOf(html)).toContain(COPY.overview.secretTitle);
    expect(textOf(html)).toContain(COPY.overview.secretWhat['secret-in-page']);
    expect(html).toContain('href="#finding-secret1"');
    expect(textOf(html)).toContain(COPY.overview.secretLink);
  });

  it('counts the secrets in its heading and its link when there are several', () => {
    const html = secretCallout(ctxOf(report([secretFinding(), secretFinding({ id: 'secret2', details: { ruleId: 'secret-in-url' } })])));
    expect(textOf(html)).toContain(COPY.overview.secretTitleMany(2));
    expect(textOf(html)).toContain(COPY.overview.secretLinkMany(2));
    expect(textOf(html)).not.toContain(COPY.overview.secretTitle);
  });

  const googleKey = { ruleId: 'secret-in-page', kind: 'google-api-key' };

  it.each([
    ['no finding', report([])],
    ['a secret that is suppressed', report([secretFinding({ status: 'suppressed' })])],
    ['another security finding', report([secretFinding({ details: { ruleId: 'cookie-flags' } })])],
    ['a Google browser key in a page', report([secretFinding({ severity: 'medium', details: googleKey })])],
  ])('is absent with %s', (_label, r) => expect(secretCallout(ctxOf(r))).toBe(''));

  it('counts only the other secrets beside a Google browser key', () => {
    const html = secretCallout(ctxOf(report([secretFinding(), secretFinding({ id: 'key1', severity: 'medium', details: googleKey })])));
    expect(textOf(html)).toContain(COPY.overview.secretTitle);
    expect(html).toContain('href="#finding-secret1"');
    expect(html).not.toContain('#finding-key1');
  });

  it('says of a Google browser key to check that it is restricted, in the list of fixes, and never that a secret leaked', () => {
    const html = overviewOf(report([secretFinding({ severity: 'medium', details: googleKey })]));
    expect(textOf(html)).toContain('Check that this Google API key is restricted');
    expect(textOf(html)).toContain('limit it to your site and to the APIs it needs');
    expect(textOf(html)).not.toContain(titleOf('security', 'secret-in-page'));
    expect(textOf(html)).not.toContain(COPY.overview.secretTitle);
  });
});

describe('what limited the run', () => {
  it.each<[Partial<Report>, string]>([
    [{ run: { ...baseRun, crawl: { maxPages: 50, moreFound: 12 } } }, 'page-limit'],
    [{ run: { ...baseRun, safety: { skippedPaths: ['/logout'], more: 0 } } }, 'safety'],
    [{ pages: [pass('/a', 375, vitals(1)), pass('/b', 375, vitals(null), { skipped: 'time' })] }, 'time'],
  ])('is read from data: %#', (over, limit) => {
    expect(dataValues(limitsBlock(ctxOf(report([], over))), 'limit')).toEqual([limit]);
  });

  it('says the page limit and what to do', () => {
    const r = report([], { run: { ...baseRun, crawl: { maxPages: 60, moreFound: 14 } } });
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.pageLimit(60, 14, 1000));
  });

  it('a crawl that found nothing beyond its limit has no page-limit line (control)', () => {
    expect(limitsBlock(ctxOf(report([], { run: { ...baseRun, crawl: { maxPages: 50, moreFound: 0 } } })))).toBe('');
  });

  it('names the skipped paths, and how many more there were', () => {
    const r = report([], { run: { ...baseRun, safety: { skippedPaths: ['/logout', '/delete'], more: 3 } } });
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.safety(['/logout', '/delete', '3 more']));
  });

  it('counts the checks skipped for time', () => {
    const r = report([], { pages: [pass('/a', 375, vitals(1)), pass('/b', 375, vitals(null), { skipped: 'time' }), pass('/c', 375, vitals(null), { skipped: 'time' })] });
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.limitTime(2, 0));
  });

  it('calls a skipped user journey a user journey, not a check, as the run line does (F15)', () => {
    const r = report([], { pages: [pass('/a', 375, vitals(null), { skipped: 'time' }), pass('/b', 375, vitals(null), { skipped: 'time', kind: 'flows' }), pass('/c', 375, vitals(null), { skipped: 'time', kind: 'flows' })] });
    const text = textOf(limitsBlock(ctxOf(r)));
    expect(text).toContain('1 check and 2 user journeys skipped because the time ran out.');
    const onlyJourney = report([], { pages: [pass('/a', 375, vitals(null), { skipped: 'time', kind: 'flows' })] });
    expect(textOf(limitsBlock(ctxOf(onlyJourney)))).toContain('1 user journey skipped because the time ran out.');
    expect(textOf(limitsBlock(ctxOf(onlyJourney)))).not.toContain('check');
  });

  it('a warning text alone limits nothing', () => {
    expect(limitsBlock(ctxOf(report([], { warnings: ['page limit reached: checked 50 pages and found at least 12 more'] })))).toBe('');
  });

  it('counts the routes that could not be checked, by what went wrong', () => {
    const r = report([pageFinding('redirected-to-login', { id: 'p1', route: '/a' }), pageFinding('unreachable', { id: 'p2', route: '/b' })]);
    const html = limitsBlock(ctxOf(r));
    expect(dataValues(html, 'limit')).toEqual(['not-checked']);
    expect(textOf(html)).toContain(COPY.overview.notChecked(2, 'route', `1 ${COPY.overview.kindWord['redirected-to-login']}, 1 ${COPY.overview.kindWord.unreachable}`));
  });

  it('counts a route that failed at several widths once', () => {
    const r = report([pageFinding('unreachable', { id: 'p1', route: '/a', groupKey: 'a'.repeat(64) }), pageFinding('unreachable', { id: 'p2', route: '/a', groupKey: 'a'.repeat(64), viewports: [768] })]);
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.notChecked(1, 'route', `1 ${COPY.overview.kindWord.unreachable}`));
  });

  it('reads the kind of a 0.2 finding from its message', () => {
    const r = report([pageFinding(undefined, { message: 'Page did not load: page.goto: Timeout 30000ms exceeded.' })]);
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.kindWord.unreachable);
  });

  it('counts URLs for a pattern route', () => {
    const urls = ['/p/1', '/p/2', '/p/3'].map((p) => `http://localhost:3100${p}`);
    const pages = urls.map((url) => ({ ...pass('/[[...path]]', 375, vitals(100)), url }));
    const r = report([pageFinding('unreachable', { route: '/[[...path]]', url: urls[0], urls: [urls[0]!, urls[1]!] })], { pages });
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.notChecked(2, 'URL', `2 ${COPY.overview.kindWord.unreachable}`));
  });

  it('a suppressed page finding limits nothing', () => {
    expect(limitsBlock(ctxOf(report([pageFinding('unreachable', { status: 'suppressed', gating: false })])))).toBe('');
  });
});

describe('the AI status', () => {
  const coverage = {
    offered: [{ route: '/a', urls: ['http://localhost:3100/a'] }, { route: '/b', urls: ['http://localhost:3100/b'] }],
    widths: [375], runWidths: [375], notReviewable: [], leftOut: [], leftOutMore: 0, reviewed: [{ route: '/a' }],
  };

  it('has a row for the review and one for the analysis, each with its state', () => {
    const r = report([], { analysisStats: { computedAt: T, passes: 6, flags: 0 } });
    const html = aiStatus(ctxOf(r));
    expect(dataValues(html, 'state')).toEqual(['not-recorded', 'nothing-odd']);
    expect(textOf(html)).toContain(COPY.ai.notRecorded);
    expect(textOf(html)).toContain(COPY.analysis.nothingOdd);
  });

  it('says what was offered and what the reviewer says it reviewed, in one line, when stored', () => {
    const r = report([], { review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [], coverage } });
    const html = aiStatus(ctxOf(r));
    const offered = COPY.review.offered(2, 2, [375]);
    const reviewed = COPY.review.reviewedCount(1, 1);
    // one line: the two sentences share one muted span after one line break, and no other break or span follows the sentence
    expect(html).toContain(`<br><span class="muted">${offered}; ${reviewed}</span>`);
    expect(html.match(/<br>/g)).toHaveLength(1);
  });

  it('says only what was offered when the reviewer gave no list of what it reviewed (control)', () => {
    const { reviewed: _none, ...offeredOnly } = coverage;
    const r = report([], { review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [], coverage: offeredOnly } });
    const html = aiStatus(ctxOf(r));
    expect(html).toContain(`<br><span class="muted">${COPY.review.offered(2, 2, [375])}</span>`);
    expect(textOf(html)).not.toContain('Reviewed (reported');
  });

  it('says nothing of coverage when none is stored (control)', () => {
    const text = textOf(aiStatus(ctxOf(report([], { review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [] } }))));
    expect(text).not.toContain('Offered');
  });

  it.each([
    [{ analysisStats: { computedAt: T, passes: 6, flags: 30 } }, COPY.analysis.flagged(30)],
    [{}, COPY.analysis.notComputed],
  ] as const)('writes the analysis sentence of case %#', (over, sentence) => {
    expect(textOf(aiStatus(ctxOf(report([], over))))).toContain(sentence);
  });
});

describe('the spec refresh row (D336)', () => {
  const started = { run: { ...baseRun, startedAt: '2026-12-19T10:00:00.000Z' } };
  const rowOf = (specs: RouteSpecFacts[]): string => aiStatus(ctxOf(report([], started), { specs }));

  it('counts fresh, stale and never-refreshed specs, and is stale when one is', () => {
    const html = rowOf([{ route: '/a', reviewed: { at: '2026-12-01' } }, { route: '/b', reviewed: { at: '2026-06-01' } }, { route: '/c' }]);
    expect(html).toContain('data-part="spec-refresh" data-reviewed="stale"');
    expect(textOf(html)).toContain(COPY.specs.refresh({ total: 3, fresh: 1, stale: 1, never: 1 }));
  });

  it('is fresh when none is stale and one is fresh', () => {
    expect(rowOf([{ route: '/a', reviewed: { at: '2026-12-01' } }, { route: '/c' }])).toContain('data-part="spec-refresh" data-reviewed="fresh"');
  });

  it('has no attribute when no spec was ever refreshed', () => {
    const html = rowOf([{ route: '/a' }, { route: '/b' }]);
    expect(html).toContain('data-part="spec-refresh">');
    expect(html).not.toContain('data-reviewed');
  });

  it('measures against the start of the run, not the day the page is made', () => {
    const early = aiStatus(ctxOf(report([], { run: { ...baseRun, startedAt: '2026-06-02T10:00:00.000Z' } }), { specs: [{ route: '/b', reviewed: { at: '2026-06-01' } }] }));
    expect(early).toContain('data-reviewed="fresh"');
  });

  it('a run with no spec facts has no spec-refresh row (control)', () => {
    expect(partsOf(aiStatus(ctxOf(report())))).not.toContain('spec-refresh');
    expect(partsOf(aiStatus(ctxOf(report(), { specs: [] })))).not.toContain('spec-refresh');
  });

  it('never calls a spec reviewed, out of date or in need of a review', () => {
    const text = textOf(rowOf([{ route: '/a', reviewed: { at: '2026-01-01' } }]));
    expect(text).not.toMatch(/reviewed|out of date|needs a review|not reviewed/i);
    expect(text).toContain('last changed by an AI refresh');
  });

  // the colour is read from the page in report-page-shell.browser.test.ts ("the stale spec-refresh row is in the muted ink"); this reads the words
  it('the stale sentence names no warning', () => {
    expect(COPY.specs.refresh({ total: 1, fresh: 0, stale: 1, never: 0 })).not.toMatch(/warn|fail|must/i);
  });
});

describe('the Overview of a 300-route crawl', () => {
  it('stays within its share and lists only what its limits allow', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'overview')).toBeLessThan(TAB_BUDGET_KB.overview);
    const overview = tab(html, 'overview');
    expect(dataValues(overview, 'fix')).toHaveLength(THEME.layout.fixesShown);
    expect(partOf(overview, 'by-route').match(/<th scope="row"><a href="#findings\?route=/g)?.length ?? 0).toBeLessThanOrEqual(OVERVIEW_ROUTES);
  });
});
