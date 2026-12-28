import type { Finding, Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import type { ReportExtras } from '../src/html/extras';
import { renderHtml } from '../src/index';
import { CSS } from '../src/html/css';
import { THEME, themeCss } from '../src/html/theme';

import { TAB_IDS } from '../src/html/context';
import { evidenceLinks, flagBox, fmtBytes, fmtCollected, fmtDuration, fmtMs, isRunPath } from '../src/html/parts';
import { buildCtx } from '../src/html/context';
import { COPY } from '../src/html/copy';
import { FAVICON_HREF, FAVICON_SVG } from '../src/html/favicon';
import { csp, scriptHash } from '../src/html/script';
import { legend, tabCounts } from '../src/html/shell';
import type { Level } from '../src/classify';
import type { NetworkPage } from '../src/html/extras';
import { dataValues, finding, report, tab, textOf } from './helpers';

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;
const withExit = (r: Report, exitCode: Report['summary']['exitCode']): Report => ({ ...r, summary: { ...r.summary, exitCode } });
const ctxOf = (r: Report, extras: ReportExtras = {}) => buildCtx(r, extras);
type Review = NonNullable<Report['review']>;
const aiFinding = (): Review['findings'][number] => ({
  route: '/products', category: 'wording', severity: 'low', confidence: 'medium', title: 'Odd label', detail: 'The label reads oddly.', evidence: 'screenshot',
});
const review = (over: Partial<Review>): Review => ({ reviewer: { model: 'm' }, ingestedAt: '2026-12-03T12:00:00.000Z', findings: [], ...over });
const judgment = (): Report['judgments'][number] => ({ specId: 'a', route: '/a', invariant: 'Looks right', verdict: 'pass', reason: 'ok', evidence: {} });
const page = (over: Partial<Report['pages'][number]>): Report['pages'][number] => ({ ...report().pages[0]!, ...over });
const netPage = (over: Partial<NetworkPage>): NetworkPage => ({
  route: '/a', viewport: 375, requestLog: 'requests/a@375.json', requests: 3, transferBytes: 100, failedCount: 0, failed: [], slowest: [],
  thirdParty: { requests: 0, transferBytes: null, share: null }, ...over,
});
/** The policy of 0.2 (the one before `data:` images), written out so a change to another source shows. */
const CSP_OF_0_2 = (): string => `default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash()}'; base-uri 'none'; form-action 'none'`;

describe('the shell of report.html', () => {
  it('the header names the tool, the title and the run facts', () => {
    const html = renderHtml(report([finding()], { run: { ...report().run, runName: 'pr-42', command: 'crawl' } }));
    expect(html).toContain('<p class="mark">smokejumper</p><h1>Run result report</h1>');
    expect(html).toContain('<dt>Run reference</dt><dd>pr-42/20261203-120000-abcd</dd>');
    expect(html).toContain('<dt>Command</dt><dd>crawl</dd>');
    // the address, the date and the duration moved up into the scanned line and the stats line (html-header.test.ts)
    expect(html).toContain('<li data-stat="date">2026-12-03 12:00 UTC</li>');
    expect(html).toContain('<li data-stat="took">took 1 s</li>');
    expect(html).toContain('<p class="verdict verdict-fail" data-part="verdict" data-verdict="fail"><strong>FAIL</strong> <span>exit 1 · 1 gating</span></p>');
  });

  it('a run without a name or a command shows its id and its mode', () => {
    const html = renderHtml(report());
    expect(html).toContain('<dt>Run reference</dt><dd>20261203-120000-abcd</dd>');
    expect(html).toContain('<dt>Command</dt><dd>crawl</dd>');
  });

  it('a null run name is no name', () => {
    const html = renderHtml(report([finding()], { run: { ...report().run, runName: null } }));
    expect(html).toContain('<dt>Run reference</dt><dd>20261203-120000-abcd</dd>');
  });

  it('the stylesheet holds the theme tokens and nothing the world forbids', () => {
    // the colours themselves are the theme's (theme.test.ts); here the sheet holds all of them, for both schemes
    for (const text of [themeCss(THEME), '@media print', ':root[data-mode="night"]', '.nowrap{white-space:nowrap}', '.review-text{min-width:11rem;overflow-wrap:break-word}']) expect(CSS).toContain(text);
    expect(CSS).not.toMatch(/gradient\(|transition|animation/);
    expect(CSS.match(/border-radius:[^;}]*/g) ?? []).toEqual(CSS.match(/border-radius:0(?=[;}])/g) ?? []);
    expect(CSS.match(/box-shadow:[^;}]*/g) ?? []).toEqual(CSS.match(/box-shadow:none(?=[;}])/g) ?? []);
  });

  it.each<[Report['summary']['exitCode'], string, string]>([
    [0, 'pass', 'PASS'],
    [2, 'incomplete', 'INCOMPLETE'],
    [3, 'incomplete', 'INCOMPLETE'],
  ])('the verdict box names the exit code and the gating count (exit %i)', (exitCode, verdict, label) => {
    const html = renderHtml(withExit(report([]), exitCode));
    expect(html).toContain(`<p class="verdict verdict-${verdict}" data-part="verdict" data-verdict="${verdict}"><strong>${label}</strong> <span>exit ${exitCode} · 0 gating</span></p>`);
  });

  it('a defect on 20 routes counts once in the verdict box and in the tab', () => {
    const twenty = Array.from({ length: 20 }, (_, i): Finding => finding({ id: `id${String(i).padStart(10, '0')}`, fingerprint: `${i}`.padEnd(64, 'f'), groupKey: 'g'.repeat(64), route: `/r${i}` }));
    const html = renderHtml(report(twenty));
    expect(html).toContain('exit 1 · 1 gating');
    expect(html).toContain(`Findings <span class="tab-c">${COPY.shell.tab.findings(1)}</span>`);
  });

  it('the tab index links the eight sections in order, Compare right after Findings (v0.4)', () => {
    const html = renderHtml(report());
    const nav = /<nav class="tabs" aria-label="Report sections">([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
    expect([...nav.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(['#overview', '#findings', '#compare', '#routes', '#performance', '#network', '#anomalies', '#review']);
    expect(TAB_IDS).toEqual(['overview', 'findings', 'compare', 'routes', 'performance', 'network', 'anomalies', 'review']);
    for (const id of TAB_IDS) {
      expect(count(html, `<section id="${id}" class="tab"`), id).toBe(1);
      expect(html).toContain(`<section id="${id}" class="tab" aria-labelledby="t-${id}"><p class="tab-title" id="t-${id}">`);
    }
    expect(html.indexOf('<nav class="tabs"')).toBeLessThan(html.indexOf('<main>'));
  });

  it('a tab shows its count and what it counts', () => {
    const html = renderHtml(report());
    const analysis = (n: number): NonNullable<Report['analysis']> => ({
      reviewer: {}, ingestedAt: '2026-12-13T10:20:00.000Z', compare: null,
      anomalies: Array.from({ length: n }, (_, i) => ({ route: '/a', kind: 'n-plus-one' as const, severity: 'medium' as const, confidence: 'high' as const, title: `t${i}`, evidence: 'e', suggestion: 's', cites: ['F1'] })),
    });
    expect(html).toContain('<a href="#anomalies">Anomalies</a>');
    expect(renderHtml(report([], { analysis: analysis(2) }))).toContain('<a href="#anomalies">Anomalies <b>2</b></a>');
    expect(renderHtml(report([], { analysis: analysis(0) }))).toContain('<a href="#anomalies">Anomalies <b>0</b>');
    expect(html).toContain('<a href="#network">Network</a>');
    expect(renderHtml(report([], { analysis: analysis(2) }))).toContain('<a href="#network">Network</a>');
  });

  it('no tab section is hidden in the markup', () => {
    const html = renderHtml(report());
    const tags = html.match(/<section\b[^>]*>/g) ?? [];
    for (const t of tags) expect(t).not.toContain(' hidden');
    expect(count(html, 'class="tab"')).toBe(8);
  });

  it('each old section sits in the tab that owns it, and in no other', () => {
    const base = report([finding()]);
    const lighthouse = {
      formFactor: 'mobile' as const,
      scores: { performance: 0.61, accessibility: 1, bestPractices: null, seo: 0.9 },
      opportunities: [],
      report: 'lighthouse/a.json',
    };
    const html = renderHtml({
      ...base,
      warnings: ['network did not go idle'],
      impact: { affected: ['checkout'], reason: { checkout: ['src/a.ts'] }, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: [], warnings: [] },
      flows: [{ specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 10 }],
      judgments: [{ specId: 'checkout', route: '/checkout', invariant: 'Total equals sum', verdict: 'fail', reason: 'Shipping missing', evidence: {} }],
      review: { reviewer: {}, ingestedAt: '2026-12-10T09:00:00.000Z', findings: [] },
      analysis: { reviewer: {}, ingestedAt: '2026-12-13T10:20:00.000Z', compare: null, anomalies: [] },
      pages: [{ ...base.pages[0]!, lighthouse }],
    });
    const owners: Array<[string, string]> = [
      ['overview', '>Fix these first <span>1</span></h2>'],
      ['overview', '>Impact</h2>'],
      ['findings', ' data-finding="'],
      ['routes', 'place-order'],
      ['performance', 'Lighthouse (advisory)'],
      ['anomalies', '>Anomalies (advisory)</h2>'],
      ['review', '>Judgments</h2>'],
      ['review', '>AI review (advisory)</h2>'],
    ];
    for (const [id, text] of owners) {
      expect(tab(html, id), `${id} holds ${text}`).toContain(text);
      expect(count(html, text), `${text} occurs once`).toBe(1);
    }
    const review = tab(html, 'review');
    expect(review.indexOf('>Judgments</h2>')).toBeLessThan(review.indexOf('>AI review (advisory)</h2>'));
  });

  it('tab reads the last section up to the end of main (helper control)', () => {
    const html = renderHtml(report());
    expect(tab(html, 'review')).not.toContain('</main>');
    expect(tab(html, 'overview')).not.toContain('id="findings"');
  });
});

describe('the parts of report.html', () => {
  it('flagBox carries its meaning as text', () => {
    expect(flagBox('C', 'gating')).toBe('<span class="flag flag-c" title="gating"><span aria-hidden="true">C</span><span class="vh">gating</span></span>');
  });

  it.each([
    ['a plain path', 'screenshots/a b@375.png', true],
    ['empty', '', false],
    ['undefined', undefined, false],
    ['a root path', '/etc/passwd', false],
    ['a parent segment', '../x.png', false],
    ['a parent segment inside', 'a/../../x.png', false],
    ['a javascript url', 'javascript:alert(1)', false],
    ['an http url', 'http://h/x.png', false],
    ['a protocol-relative url', '//h/x.png', false],
    ['a backslash', 'a\\b.png', false],
  ])('isRunPath accepts only a plain path inside the run (%s)', (_label, path, expected) => {
    expect(isRunPath(path)).toBe(expected);
  });

  it('evidenceLinks links only run paths', () => {
    expect(evidenceLinks({ screenshot: 'javascript:alert(1)' }, false)).toBe('<span class="muted">none</span>');
    expect(evidenceLinks({ screenshot: 'screenshots/a.png' }, false)).toBe('<a href="screenshots/a.png">screenshot</a>');
    expect(evidenceLinks({ trace: '../t.zip' }, true)).not.toContain('show-trace');
    expect(evidenceLinks({ trace: 'traces/t.zip' }, true)).toContain('npx playwright show-trace traces/t.zip');
  });

  // S20: the command is for pasting into a shell, so a path that a shell reads as more than a name gets no command (its link stays)
  it.each([
    ['a semicolon', 'traces/a.zip; touch x'],
    ['a space', 'traces/a b.zip'],
    ['a dollar and parentheses', 'traces/$(id).zip'],
    ['a backtick', 'traces/`id`.zip'],
    ['an ampersand', 'traces/a&b.zip'],
    ['a pipe', 'traces/a|b.zip'],
    ['a quote', "traces/a'b.zip"],
    ['a double quote', 'traces/a"b.zip'],
    ['a line break', 'traces/a\nb.zip'],
    ['a leading dash, which is an option', '-r/a.zip'],
    ['a glob', 'traces/*.zip'],
    ['a tilde', '~/a.zip'],
    ['a hash', 'traces/a#b.zip'],
    ['text that is not ASCII', 'traces/é.zip'],
  ])('evidenceLinks prints no show-trace command for a path with %s, and still links it', (_what, trace) => {
    const html = evidenceLinks({ trace }, true);

    expect(html).not.toContain('show-trace');
    expect(html).toContain('>trace</a>'); // the link is a path inside the run: it stays
  });

  it('evidenceLinks prints the command for a path of letters, digits and / . _ - @', () => {
    expect(evidenceLinks({ trace: 'traces/Products_v2.1-a@375.zip' }, true)).toContain('<code>npx playwright show-trace traces/Products_v2.1-a@375.zip</code>');
  });

  it.each([
    [120, '120 ms'], [999, '999 ms'], [1000, '1.0 s'], [1449, '1.4 s'],
  ])('fmtMs(%i) is %s', (ms, text) => {
    expect(fmtMs(ms)).toBe(text);
  });

  it.each([
    [0, '0 KB'], [421_888, '412 KB'], [1_048_575, '1024 KB'], [1_048_576, '1.0 MB'], [1_153_434, '1.1 MB'],
  ])('fmtBytes(%i) is %s', (bytes, text) => {
    expect(fmtBytes(bytes)).toBe(text);
  });

  it.each([
    [900, '900 ms'], [1234, '1 s'], [59_999, '59 s'], [60_000, '1m 0s'], [108_000, '1m 48s'],
  ])('fmtDuration(%i) is %s', (ms, text) => {
    expect(fmtDuration(ms)).toBe(text);
  });

  it('fmtCollected writes an ISO instant as minutes in UTC and returns other text as it is', () => {
    expect(fmtCollected('2026-12-03T12:00:00.000Z')).toBe('2026-12-03 12:00 UTC');
    expect(fmtCollected('not a date')).toBe('not a date');
  });
});

describe('the theme, the icon and the policy of the shell', () => {
  it('the page names its theme and its icon', () => {
    const html = renderHtml(report());
    expect(html).toMatch(new RegExp(`<html[^>]* data-theme="${THEME.name}"`));
    expect(html).toMatch(/<\/title><link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,[^"]+">/);
  });

  it('the icon is inside its byte budget and has a dark rule', () => {
    expect(Buffer.byteLength(FAVICON_HREF)).toBeLessThanOrEqual(1024);
    expect(FAVICON_SVG).toContain('prefers-color-scheme: dark');
  });

  it('the icon is the SVG of the theme: its plate and mark are the light values', () => {
    expect(FAVICON_SVG).toContain(`.p{fill:${THEME.favicon.plate}}`);
    expect(FAVICON_SVG).toContain(`.m{fill:${THEME.favicon.mark}}`);
    expect(FAVICON_SVG).toContain(THEME.favicon.path);
    expect(decodeURIComponent(FAVICON_HREF)).toBe(`data:image/svg+xml,${FAVICON_SVG}`);
  });

  it('the policy lets data: images in and nothing else new', () => {
    expect(csp()).toContain("img-src 'self' file: data:");
    expect(csp().replace(' data:', '')).toBe(CSP_OF_0_2());
  });

  it('a data: path from the report never becomes an image', () => {
    const evil = ['data:image/svg+xml,', '<svg onload=alert(1)>'].join('');
    const html = renderHtml(report([finding({ evidence: { screenshot: evil } })], { pages: [page({ screenshot: evil, screenshotFull: evil })] }));
    expect(html).not.toMatch(/<img[^>]*src="data:/);
    expect(html).not.toMatch(/<a[^>]*href="data:/);
  });

  it('a run path still becomes an image (control)', () => {
    expect(renderHtml(report([finding({ evidence: { screenshot: 'screenshots/a@375.png' } })], { pages: [] }))).toContain('src="screenshots/a@375.png"');
  });
});

describe('the legend', () => {
  const twoLevels = report([finding({ id: 'must00000001', gating: true }), finding({ id: 'look00000002', gating: false, severity: 'low' })]);

  it('lists all four levels in the mode "all"', () => {
    expect(dataValues(legend(ctxOf(twoLevels), 'all'), 'level')).toEqual(['must', 'should', 'look', 'ignored']);
  });

  it('lists only the levels that have a finding in the mode "present"', () => {
    expect(dataValues(legend(ctxOf(twoLevels), 'present'), 'level')).toEqual(['must', 'look']);
  });

  it('the page uses the mode that THEME picks', () => {
    expect(dataValues(legend(ctxOf(twoLevels)), 'level')).toEqual(dataValues(legend(ctxOf(twoLevels), THEME.layout.legend), 'level'));
  });

  it('gives every entry its word and its line', () => {
    const html = legend(ctxOf(report([finding({ gating: true })])));
    const levels = dataValues(html, 'level') as Level[];
    expect(levels.length).toBeGreaterThan(0);
    for (const level of levels) {
      expect(textOf(html)).toContain(COPY.level[level]);
      expect(textOf(html)).toContain(COPY.shell.legendLong[level]);
    }
    expect(textOf(html)).toContain(COPY.shell.legendAi);
  });

  it('is one element of the page, between the tab bar and the first tab', () => {
    const html = renderHtml(twoLevels).slice(renderHtml(twoLevels).indexOf('</style>')); // the stylesheet names the part too
    expect(count(html, 'data-part="legend"')).toBe(1);
    expect(html.indexOf('data-part="legend"')).toBeGreaterThan(html.indexOf('</nav>'));
    expect(html.indexOf('data-part="legend"')).toBeLessThan(html.indexOf('<main>'));
  });
});

describe('the counts of the tabs', () => {
  const countsOf = (r: Report, extras: ReportExtras = {}) => tabCounts(ctxOf(r, extras));
  const perf = (id: string, ruleId: string, over: Partial<Finding> = {}): Finding =>
    finding({ id, fingerprint: id.padEnd(64, 'a'), groupKey: id.padEnd(64, 'b'), source: 'perf', gating: false, severity: 'low', status: 'new', details: { ruleId }, ...over });

  it.each([
    [{}, { count: null, countLabel: COPY.shell.tab.reviewNotRun }],
    [{ review: review({ kind: 'pages', findings: [aiFinding(), aiFinding()] }) }, { count: 2, countLabel: COPY.shell.tab.reviewItems(2) }],
    [{ review: review({ kind: 'pages', findings: [] }) }, { count: 0, countLabel: COPY.shell.tab.reviewItems(0) }],
    [{ judgments: [judgment(), judgment(), judgment()] }, { count: 3, countLabel: COPY.shell.tab.reviewJudged(3) }], // the CLI's judgments, no review
    [{ review: review({ kind: 'judge-only', judgments: [{ specId: 'a', route: '/a', invariant: 'i', verdict: 'pass', reason: 'r' }] }) }, { count: 1, countLabel: COPY.shell.tab.reviewJudged(1) }],
  ] as const)('the Review tab of case %# says %j', (over, label) => {
    expect(countsOf(report([], over as Partial<Report>)).review).toEqual(label);
  });

  it('the Review tab counts suggestions only, not the agent judgments beside them', () => {
    const judged = review({ kind: 'pages', findings: [aiFinding()], judgments: [{ specId: 'a', route: '/a', invariant: 'i', verdict: 'pass', reason: 'r' }] });
    expect(countsOf(report([], { review: judged })).review).toEqual({ count: 1, countLabel: COPY.shell.tab.reviewItems(1) });
  });

  it('the Findings tab counts the must-fix groups and says so', () => {
    const counts = countsOf(report([finding({ id: 'must00000001', gating: true }), finding({ id: 'soft00000002', gating: false })]));
    expect(counts.findings).toEqual({ count: 1, countLabel: COPY.shell.tab.findings(1) });
  });

  it('a defect on 20 routes is one must-fix group in the Findings tab', () => {
    const twenty = Array.from({ length: 20 }, (_, i): Finding => finding({ id: `id${String(i).padStart(10, '0')}`, fingerprint: `${i}`.padEnd(64, 'f'), groupKey: 'g'.repeat(64), route: `/r${i}` }));
    expect(countsOf(report(twenty)).findings).toEqual({ count: 1, countLabel: COPY.shell.tab.findings(1) });
  });

  it('the Routes tab counts routes, not page passes', () => {
    const base = report([]);
    const counts = countsOf({ ...base, pages: [page({}), page({ viewport: 1440 }), page({ route: '/other' })] });
    expect(counts.routes).toEqual({ count: 2, countLabel: COPY.shell.tab.routes(2) });
  });

  it('the Performance tab counts the performance findings that are not ignored', () => {
    const counts = countsOf(report([perf('perf00000001', 'oversized-image'), perf('perf00000002', 'large-js'), perf('perf00000003', 'large-js', { status: 'suppressed' }), finding()]));
    expect(counts.performance).toEqual({ count: 2, countLabel: COPY.shell.tab.performance(2) });
  });

  it('the Performance tab counts the findings its verdict counts, with the gating and the vitals ones, and does not call them tips (F6)', () => {
    const sameDefect = ['/a', '/b', '/c', '/d', '/e'].map((route, i) => perf(`slowapi${i}0000`, 'slow-api', { route, groupKey: 'g'.repeat(64) }));
    const gating = perf('slowload10000', 'slow-load', { gating: true, severity: 'high', route: '/g', details: { ruleId: 'slow-load', band: 'fail' } });
    const vitals = finding({ id: 'vitals000001', fingerprint: 'v'.repeat(64), source: 'vitals', gating: false, route: '/v' });
    const run = report([...sameDefect, gating, vitals]);
    const counted = countsOf(run).performance;
    expect(counted).toEqual({ count: 7, countLabel: COPY.shell.tab.performance(7) }); // one defect on 5 routes is 5 findings here, as in the verdict
    expect(counted.countLabel).not.toMatch(/tip/);
    const verdict = /(\d+) limits? exceeded, (\d+) tips?/.exec(textOf(tab(renderHtml(run), 'performance')));
    expect(Number(verdict?.[1]) + Number(verdict?.[2])).toBe(7); // the number of the tab is the sum of the two numbers of the verdict
  });

  it('the Network tab has no count when nothing was summarised and no finding is about the network', () => {
    expect(countsOf(report([finding()])).network).toEqual({ count: null });
  });

  it('the Network tab counts a pass with a failed call and a slow call, and not a clean pass', () => {
    const extras: ReportExtras = { network: { pages: [netPage({ failedCount: 2 }), netPage({ route: '/b' })], notAnalyzed: [] } };
    expect(countsOf(report([perf('perf00000001', 'slow-api'), perf('perf00000002', 'heavy-page'), perf('perf00000003', 'slow-request'), perf('perf00000004', 'large-js')]), extras).network)
      .toEqual({ count: 4, countLabel: COPY.shell.tab.network(4) });
  });

  it('the Network tab says 0 problems when a summary holds none', () => {
    const extras: ReportExtras = { network: { pages: [netPage({})], notAnalyzed: [] } };
    expect(countsOf(report([]), extras).network).toEqual({ count: 0, countLabel: COPY.shell.tab.network(0) });
  });

  it('the tab link of a counted tab shows its phrase once', () => {
    const html = renderHtml(report([finding()]));
    expect(html).toContain(`<a href="#findings">Findings <span class="tab-c">${COPY.shell.tab.findings(1)}</span></a>`);
    expect(html).toContain(`<a href="#review">Review <span class="tab-c">${COPY.shell.tab.reviewNotRun}</span></a>`);
  });
});

describe('the footer', () => {
  it('links the guide and the source, so a reader who was sent the file finds the tool', () => {
    const footer = /<footer>[\s\S]*?<\/footer>/.exec(renderHtml(report([])))?.[0] ?? '';
    expect(footer).toContain('<a href="https://abhijitbansal.github.io/smokejumper/" rel="noopener noreferrer">Guide</a>');
    expect(footer).toContain('<a href="https://github.com/abhijitbansal/smokejumper" rel="noopener noreferrer">GitHub</a>');
    expect(textOf(footer)).toBe('smokejumper 0.0.0, report schema 1. Guide · GitHub');
  });
});
