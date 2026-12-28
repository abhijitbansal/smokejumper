import type { Report, StoredAnomaly } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { COPY } from '../src/html/copy';
import { renderHtml } from '../src/index';
import { dataValues, finding, panelHints, report, tab, textOf, withoutRoles } from './helpers';

type Analysis = NonNullable<Report['analysis']>;
type Review = NonNullable<Report['review']>;
type Coverage = NonNullable<Review['coverage']>;

const ANOMALY: StoredAnomaly = {
  route: '/pricing', viewport: 1440, kind: 'n-plus-one', severity: 'medium', confidence: 'high', title: 'One request per plan',
  evidence: 'GET /api/plans is called 3 times', suggestion: 'Fetch all plans in one request.', cites: ['F2'],
};
const analysis: Analysis = { reviewer: { model: 'm', harness: 'h' }, ingestedAt: '2026-12-13T10:20:00.000Z', compare: null, anomalies: [ANOMALY] };
const aiFinding = (over: Partial<Review['findings'][number]> = {}): Review['findings'][number] => ({
  route: '/pricing', category: 'wording', severity: 'low', confidence: 'high', title: 'Typo in the heading', detail: 'The h1 reads Pricng', evidence: 'heading', viewport: 375, ...over,
});
const review = (over: Partial<Review> = {}): Review => ({ reviewer: { model: 'm' }, ingestedAt: '2026-12-10T09:00:00.000Z', findings: [], ...over });
const notRun = (reason: 'unattended' | 'declined'): NonNullable<Report['reviewStatus']> => ({ state: 'not-run', reason, recordedAt: '2026-12-10T09:00:00.000Z' });
const stats = (flags: number): NonNullable<Report['analysisStats']> => ({ computedAt: '2026-12-13T10:00:00.000Z', passes: 6, flags });
const judgment: Report['judgments'][number] = { specId: 'a', route: '/a', invariant: 'Looks right', verdict: 'unsure', reason: 'Hard to tell', evidence: { screenshot: 'judge/a.png' } };
const draft = (file: string, drafted: 'model' | 'skeleton' = 'skeleton'): NonNullable<Report['drafts']>[number] => ({ route: '/p', file, drafted });

function coverageOf(over: { offered: string[]; reviewed?: string[]; leftOut?: string[]; leftOutMore?: number; notReviewable?: string[] }): Coverage {
  return {
    offered: over.offered.map((route) => ({ route, urls: [route] })), widths: [375, 1440], runWidths: [375, 1440],
    notReviewable: over.notReviewable ?? [], leftOut: over.leftOut ?? [], leftOutMore: over.leftOutMore ?? 0,
    ...(over.reviewed === undefined ? {} : { reviewed: over.reviewed.map((route) => ({ route })) }),
  };
}
const reportWithCoverage = (over: Parameters<typeof coverageOf>[0], findings = [aiFinding()]): Report =>
  report([], { review: review({ kind: 'pages', findings, coverage: coverageOf(over) }) });
const reviewTab = (r: Report): string => tab(renderHtml(r), 'review');

describe('the Anomalies tab', () => {
  it.each([
    [{ analysis }, 'analysed', COPY.analysis.analysed(1)],
    [{ analysisStats: stats(30) }, 'flagged-not-asked', COPY.analysis.flagged(30)],
    [{ analysisStats: stats(0) }, 'nothing-odd', COPY.analysis.nothingOdd],
    [{}, 'not-computed', COPY.analysis.notComputed],
  ] as const)('the state of case %# is %s', (over, state, sentence) => {
    const html = tab(renderHtml(report([], over as Partial<Report>)), 'anomalies');
    expect(html).toContain(`data-part="analysis" data-state="${state}"`);
    expect(textOf(html)).toContain(sentence);
    expect(dataValues(html, 'part').filter((p) => p === 'analysis')).toHaveLength(1);
  });

  it('says of how many page visits the code read the numbers, when it computed them', () => {
    expect(textOf(tab(renderHtml(report([], { analysisStats: stats(2) })), 'anomalies'))).toContain(COPY.anomalies.passes(6));
    expect(textOf(tab(renderHtml(report([])), 'anomalies'))).not.toContain('Read the numbers of');
  });

  it('says who runs it and what it looks at, for a run made without the skill too', () => {
    const text = textOf(tab(renderHtml(report([])), 'anomalies'));
    expect(text).toContain(COPY.anomalies.who);
    expect(text).toContain(COPY.anomalies.looks);
    expect(text).toContain(COPY.anomalies.difference);
  });

  it('a run with an analysis lists its anomalies and no level chip', () => {
    const html = tab(renderHtml(report([], { analysis })), 'anomalies');
    expect(textOf(html)).toContain('One request per plan');
    expect(dataValues(html, 'ai-item')).toHaveLength(1);
    expect(dataValues(html, 'level')).toEqual([]);
    expect(dataValues(tab(renderHtml(report([], { analysisStats: stats(2) })), 'anomalies'), 'ai-item')).toEqual([]); // control: no analysis, no item
  });

  it('every panel has a hint', () => {
    const html = tab(renderHtml(report([], { analysis, analysisStats: { ...stats(1), items: [item()] } })), 'anomalies');
    const { panels, hinted } = panelHints(html);
    expect(panels).toBeGreaterThanOrEqual(3);
    expect(hinted).toBe(panels);
  });
});

type Item = NonNullable<NonNullable<Report['analysisStats']>['items']>[number];
const item = (over: Partial<Item> = {}): Item => ({ id: 'F1', kind: 'outlier-transfer', route: '/pricing', viewport: 375, message: 'transfers 488.3 KB; the median of 5 pages at 375 px is 1.0 KB', ...over });
const scanned = (over: Partial<NonNullable<Report['analysisStats']>> = {}): string =>
  tab(renderHtml(report([], { analysisStats: { ...stats(1), items: [item()], ...over } })), 'anomalies');
/** the cells of each row of the scan table, as a reader sees them */
const rowsOf = (html: string): string[][] =>
  [...html.matchAll(/<tr data-part="scan-item"[^>]*>(.*?)<\/tr>/g)].map((row) => [...row[1]!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((cell) => textOf(cell[1]!)));

describe('the Anomalies tab lists what the scan flagged (D406)', () => {
  it.each([
    ['outlier-transfer', 'Much heavier than your other pages', 'the other pages of this run at the same width'],
    ['outlier-transfer-low', 'Much lighter than your other pages', 'the other pages of this run at the same width'],
    ['outlier-requests', 'Many more requests than your other pages', 'the other pages of this run at the same width'],
    ['outlier-requests-low', 'Far fewer requests than your other pages', 'the other pages of this run at the same width'],
    ['outlier-lcp', 'Main content shows later than on your other pages', 'the other pages of this run at the same width'],
    ['outlier-latency', 'A request is slower than it usually is', 'the same request on the other page visits of this run'],
    ['regression-transfer', 'Heavier than in the earlier run', 'the earlier run pr-42/r1'],
    ['regression-lcp', 'Main content shows later than in the earlier run', 'the earlier run pr-42/r1'],
    ['endpoint-new', 'Makes a request the earlier run did not', 'the earlier run pr-42/r1'],
    ['endpoint-gone', 'No longer makes a request the earlier run made', 'the earlier run pr-42/r1'],
    ['status-mix', 'Request errors changed since the earlier run', 'the earlier run pr-42/r1'],
    ['redirect', 'Redirects before it loads', 'nothing: one load of this page shows it'],
    ['repeated-data', 'Asks for the same data more than once', 'nothing: one load of this page shows it'],
    ['slow-body', 'An answer is slow to arrive', 'nothing: one load of this page shows it'],
    ['uncached-files', 'Files a browser is not told to keep', 'nothing: one load of this page shows it'],
    ['failed-images', 'Images that do not load', 'nothing: one load of this page shows it'],
    ['slow-server', 'The server or network is slow to answer', 'nothing: one load of this page shows it'],
  ])('a row for %s says it in plain words, with the route, the width and what it was compared with', (kind, name, against) => {
    expect(rowsOf(scanned({ items: [item({ kind })], comparedWith: 'pr-42/r1' }))).toEqual([
      [name, '/pricing', '375 px', 'transfers 488.3 KB; the median of 5 pages at 375 px is 1.0 KB', against],
    ]);
  });

  it('shows a kind it does not know as it is, escaped, and takes no name from Object', () => {
    const rows = rowsOf(scanned({ items: [item({ kind: '<b>x</b>' }), item({ id: 'F2', kind: 'constructor' })] }));
    expect(rows.map((cells) => cells[0])).toEqual(['<b>x</b>', 'constructor']);
    expect(scanned({ items: [item({ kind: '<b>x</b>' })] })).not.toContain('<b>x</b>');
  });

  it('escapes what a run folder holds', () => {
    const markup = '<img src=x onerror=alert(1)>';
    const html = scanned({ items: [item({ route: markup, message: markup })], comparedWith: markup });
    expect(html).not.toContain('<img');
    expect(rowsOf(html)[0]?.[1]).toBe(markup); // control: it is on the page, as text
  });

  it('says they are hints that never fail the run, and what compared means', () => {
    const text = textOf(scanned({ comparedWith: 'pr-42/r1' }));
    expect(text).toContain(COPY.anomalies.hints);
    expect(text).toContain('Compared with the earlier run pr-42/r1.');
  });

  it('gives the reason when nothing was compared', () => {
    expect(textOf(scanned({ compareNote: 'no earlier run to compare with' }))).toContain('Not compared with an earlier run: no earlier run to compare with.');
  });

  it('lists at most 100 rows and says how many there are', () => {
    const items = Array.from({ length: 101 }, (_, i) => item({ id: `F${i + 1}`, route: `/p${i}` }));
    const html = scanned({ flags: 250, items });
    expect(rowsOf(html)).toHaveLength(100);
    expect(textOf(html)).toContain('The table covers the first 100 of 250 flagged numbers.');
  });

  it('says nothing is left out when every item is listed (control)', () => {
    expect(textOf(scanned())).not.toContain('The table covers');
  });

  it('a report with the count and no items says how to get the list', () => {
    const html = tab(renderHtml(report([], { analysisStats: stats(3) })), 'anomalies');
    expect(textOf(html)).toContain(COPY.analysis.flagged(3));
    expect(textOf(html)).toContain(COPY.anomalies.countOnly);
    expect(rowsOf(html)).toEqual([]);
  });

  const page: Report['pages'][number] = { route: '/a', url: 'http://localhost/a', viewport: 375, kind: 'page', status: 200, durationMs: 1, metrics: { lcpMs: null, cls: 0, inpMs: null, ttfbMs: null } };
  it.each<[string, Report['pages'], string]>([
    ['visited no page', [], 'The run visited no page, so there was nothing to scan.'],
    ['skipped every page', [{ ...page, skipped: 'time' }], 'Every page was skipped, so there was nothing to scan.'],
    ['has no request log', [page], 'No page of this run has a request log that could be read, so there was nothing to scan.'],
    ['has a log and no scan', [{ ...page, requestLog: 'requests/a@375.json' }], COPY.anomalies.why.missing],
  ])('without a scan, a run that %s says so', (_name, pages, sentence) => {
    const html = tab(renderHtml(report([], { pages })), 'anomalies');
    expect(html).toContain('data-state="not-computed"');
    expect(textOf(html)).toContain(sentence);
  });

  it('says there was nothing to scan when no log could be read', () => {
    const pages = [{ ...page, requestLog: 'requests/a@375.json' }];
    const html = renderHtml(report([], { pages }), { network: { pages: [], notAnalyzed: [{ route: '/a', viewport: 375, reason: 'request log not found' }] } });
    expect(textOf(tab(html, 'anomalies'))).toContain('No page of this run has a request log that could be read, so there was nothing to scan.');
  });
});

describe('the Review tab', () => {
  it.each([
    [{ review: review({ kind: 'pages', findings: [aiFinding()] }) }, 'ran', undefined],
    [{ review: review({ kind: 'pages', findings: [] }) }, 'ran-empty', undefined],
    [{ review: review({ kind: 'judge-only' }), reviewStatus: notRun('declined') }, 'judge-only', 'declined'],
    [{ review: review({ kind: 'judge-only' }) }, 'judge-only', undefined],
    [{ reviewStatus: notRun('unattended') }, 'not-run', 'unattended'],
    [{}, 'not-recorded', undefined],
  ] as const)('the state of case %# is %s', (over, state, reason) => {
    const html = tab(renderHtml(report([], over as Partial<Report>)), 'review');
    expect(html).toContain(`data-part="review" data-state="${state}"`);
    expect(dataValues(html, 'reason')).toEqual(reason === undefined ? [] : [reason]);
  });

  it.each([
    [{ review: review({ kind: 'pages', findings: [aiFinding(), aiFinding()] }) }, COPY.review.ran(2)],
    [{ review: review({ kind: 'pages', findings: [] }) }, COPY.review.ranEmpty],
    [{ review: review({ kind: 'judge-only' }), reviewStatus: notRun('declined') }, COPY.review.judgeOnly('declined')],
    [{ review: review({ kind: 'judge-only' }) }, COPY.review.judgeOnly()],
    [{ reviewStatus: notRun('unattended') }, COPY.review.notRunUnattended],
    [{ reviewStatus: notRun('declined') }, COPY.review.notRunDeclined],
    [{}, COPY.ai.notRecorded],
  ] as const)('the sentence of case %#', (over, sentence) => {
    expect(textOf(reviewTab(report([], over as Partial<Report>)))).toContain(sentence);
  });

  it('a 0.2 review with no kind is a review of pages', () => {
    expect(reviewTab(report([], { review: review({ findings: [aiFinding()] }) }))).toContain('data-part="review" data-state="ran"');
  });

  it('says who runs it, what it looks at and how it differs from the anomalies, whatever the state', () => {
    for (const over of [{}, { reviewStatus: notRun('declined') }, { review: review({ kind: 'pages', findings: [aiFinding()] }) }] as const) {
      const text = textOf(reviewTab(report([], over as Partial<Report>)));
      expect(text).toContain(COPY.review.who);
      expect(text).toContain(COPY.review.looks);
      expect(text).toContain(COPY.review.difference);
    }
  });

  it('names the reviewer model when it is recorded', () => {
    expect(textOf(reviewTab(report([], { review: review({ kind: 'pages', findings: [aiFinding()], reviewer: { model: 'claude-haiku-5-5' } }) })))).toContain(COPY.review.model('claude-haiku-5-5'));
  });

  it('coverage keeps the pack and the reviewer apart', () => {
    const html = reviewTab(reportWithCoverage({ offered: ['/a', '/b'], reviewed: ['/a'], leftOut: ['/c'] }));
    expect(dataValues(html, 'coverage')).toEqual(['offered', 'reviewed', 'left-out']);
    expect(textOf(html)).toContain(COPY.ai.reviewed);
    expect(textOf(html)).toContain(COPY.ai.inPack);
    expect(textOf(html)).toContain(COPY.review.notReported(['/b'])); // offered but not reported as reviewed, said inside the reviewed line
  });

  it('says which picture jobs nobody read for this run, and only when there are some', () => {
    const base = reportWithCoverage({ offered: ['/a'] });
    const stored = (n: number) => ({ job: `review/visual-${n}.md`, routes: ['/a'], model: 'm', run: 'full/20261206-090000-<b>', readAt: '2026-12-06T09:00:00.000Z' });
    const html = reviewTab({ ...base, review: { ...base.review!, storedAnswers: [stored(1), stored(2)] } });
    expect(dataValues(html, 'coverage')).toEqual(['offered', 'stored-answers']);
    expect(html).toContain('Not read again: 2 picture jobs showed what an earlier run showed, so the answer given then was used (run full/20261206-090000-&lt;b&gt;)');
    expect(dataValues(reviewTab(base), 'coverage')).toEqual(['offered']);
  });

  it('without a list from the reviewer the reviewed line is not drawn', () => {
    const html = reviewTab(reportWithCoverage({ offered: ['/a', '/b'] }));
    expect(dataValues(html, 'coverage')).toEqual(['offered']);
    expect(textOf(html)).not.toContain(COPY.ai.reviewed);
  });

  it('the routes left out count the ones the report names and the ones it only counts', () => {
    const html = reviewTab(reportWithCoverage({ offered: ['/a'], reviewed: ['/a'], leftOut: ['/c', '/d'], leftOutMore: 3 }));
    expect(textOf(html)).toContain(COPY.review.leftOut(['/c', '/d'], 3));
    // control: with nothing left out there is no line
    expect(dataValues(reviewTab(reportWithCoverage({ offered: ['/a'], reviewed: ['/a'] })), 'coverage')).not.toContain('left-out');
  });

  it('routes that could not be reviewed are a line of their own, and only when there are some', () => {
    expect(dataValues(reviewTab(reportWithCoverage({ offered: ['/a'], notReviewable: ['/members'] })), 'coverage')).toEqual(['offered', 'not-reviewable']);
    expect(dataValues(reviewTab(reportWithCoverage({ offered: ['/a'] })), 'coverage')).not.toContain('not-reviewable');
  });

  it('a review with no coverage says it was not recorded', () => {
    const html = reviewTab(report([], { review: review({ kind: 'pages', findings: [aiFinding()] }) }));
    expect(textOf(html)).toContain(COPY.ai.noCoverage);
    expect(dataValues(html, 'coverage')).toEqual([]);
    // control: with coverage the sentence is gone
    expect(textOf(reviewTab(reportWithCoverage({ offered: ['/a'] })))).not.toContain(COPY.ai.noCoverage);
  });

  it('a review that judged only the rules has no coverage to say', () => {
    const html = reviewTab(report([], { review: review({ kind: 'judge-only' }) }));
    expect(textOf(html)).not.toContain(COPY.ai.noCoverage);
    expect(dataValues(html, 'part')).not.toContain('coverage');
  });

  it('AI items carry their words for importance and confidence and no level chip', () => {
    const html = renderHtml(report([], { review: review({ kind: 'pages', findings: [aiFinding({ severity: 'medium', confidence: 'low' }), aiFinding()] }) }));
    const items = withoutRoles(tab(html, 'review')).match(/<tr data-ai-item="[^"]*">[\s\S]*?<\/tr>/g) ?? [];
    expect(items).toHaveLength(2);
    expect(textOf(items[0] as string)).toContain('wording · medium · low conf · 375 px');
    expect(textOf(items[1] as string)).toContain('wording · low · high conf · 375 px');
    expect(dataValues(tab(html, 'review'), 'level')).toEqual([]);
    expect(dataValues(tab(html, 'anomalies'), 'level')).toEqual([]);
  });

  it('a hostile route in the lists of the coverage is text', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const html = reviewTab(reportWithCoverage({ offered: [hostile], reviewed: ['/a'], leftOut: [hostile], notReviewable: [hostile] }));
    expect(html).not.toContain('<img src=x');
    expect(html.match(/&lt;img src=x onerror=alert\(1\)&gt;/g)).toHaveLength(3); // control: it is on the page three times, as text
  });

  it('judgments, the review and the drafts follow the state, in that order', () => {
    const body = reviewTab(report([], { judgments: [judgment], review: review({ kind: 'pages', findings: [aiFinding()] }), drafts: [draft('drafts/p.md')] }));
    const at = ['data-part="review"', '>Judgments</h2>', '>AI review (advisory)</h2>', 'data-part="drafts"'].map((h) => body.indexOf(h));
    expect(at[0]).toBeGreaterThan(-1);
    for (let i = 1; i < at.length; i += 1) expect(at[i]).toBeGreaterThan(at[i - 1] as number);
  });

  it('a review of pages with no findings does not claim a table', () => {
    expect(reviewTab(report([], { review: review({ kind: 'pages', findings: [] }) }))).not.toContain('<table');
  });

  it('calls the spec drafts a skeleton, not AI output, and says how each was made', () => {
    const html = reviewTab(report([], { drafts: [draft('drafts/p.md'), draft('drafts/q.md', 'model')] }));
    expect(html).toContain('data-part="drafts"');
    expect(textOf(html)).toContain(COPY.hint.drafts);
    expect(textOf(html)).toContain('(skeleton)');
    expect(textOf(html)).toContain('(model)');
  });

  it('a draft outside the run is named and not linked', () => {
    expect(reviewTab(report([], { drafts: [draft('../p.md')] }))).not.toContain('href="../p.md"');
    expect(textOf(reviewTab(report([], { drafts: [draft('../p.md')] })))).toContain('../p.md');
    // control: a draft inside the run is linked
    expect(reviewTab(report([], { drafts: [draft('drafts/p.md')] }))).toContain('<a href="drafts/p.md">drafts/p.md</a>');
  });

  it('every panel has a hint', () => {
    const html = reviewTab(report([], { judgments: [judgment], review: review({ kind: 'pages', findings: [aiFinding()], judgments: [{ specId: 'a', route: '/a', invariant: 'i', verdict: 'pass', reason: 'r' }], coverage: coverageOf({ offered: ['/a'] }) }), drafts: [draft('drafts/p.md')] }));
    const { panels, hinted } = panelHints(html);
    expect(panels).toBeGreaterThanOrEqual(5);
    expect(hinted).toBe(panels);
  });
});

describe('the page after the legacy bridge', () => {
  it('no legacy body is left', () => {
    const html = renderHtml(
      report([finding()], {
        review: review({ kind: 'pages', findings: [aiFinding()] }), analysis, judgments: [judgment],
        flows: [{ specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 1440, status: 'passed', attempts: 1, steps: [{ index: 0, text: 'Click Place order', status: 'passed', resolvedBy: 'rules' }], modelCalls: 0, durationMs: 10 }],
      }),
    );
    expect(html).not.toContain('class="cards"');
    expect(html).not.toContain('class="counts"');
    // control: the sections that moved are on the page
    expect(html).toContain('>Judgments</h2>');
    expect(html).toContain('>Anomalies (advisory)</h2>');
  });
});
