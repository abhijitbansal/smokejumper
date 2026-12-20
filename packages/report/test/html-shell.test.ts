import type { Finding, Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { CSS } from '../src/html/css';
import { THEME, themeCss } from '../src/html/theme';
import { TAB_IDS } from '../src/html/context';
import { evidenceLinks, flagBox, fmtBytes, fmtCollected, fmtDuration, fmtMs, isRunPath, panel } from '../src/html/parts';
import { finding, report, tab } from './helpers';

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;
const withExit = (r: Report, exitCode: Report['summary']['exitCode']): Report => ({ ...r, summary: { ...r.summary, exitCode } });

describe('the shell of report.html', () => {
  it('the header names the tool, the title and the run facts', () => {
    const html = renderHtml(report([finding()], { run: { ...report().run, runName: 'pr-42', command: 'crawl' } }));
    expect(html).toContain('<p class="mark">smokejumper</p><h1>Run result report</h1>');
    expect(html).toContain('<dt>Run reference</dt><dd><code>pr-42/20261203-120000-abcd</code></dd>');
    expect(html).toContain('<dt>Collected</dt><dd>2026-12-03 12:00 UTC</dd>');
    expect(html).toContain('<dt>Duration</dt><dd>1 s · command crawl</dd>');
    expect(html).toContain('<p class="verdict verdict-fail"><strong>FAIL</strong> <span>exit 1 · 1 gating</span></p>');
  });

  it('a run without a name or a command shows its id and its mode', () => {
    const html = renderHtml(report());
    expect(html).toContain('<dd><code>20261203-120000-abcd</code></dd>');
    expect(html).toContain('command crawl');
  });

  it('a null run name is no name', () => {
    const html = renderHtml(report([finding()], { run: { ...report().run, runName: null } }));
    expect(html).toContain('<dd><code>20261203-120000-abcd</code></dd>');
  });

  it('the stylesheet holds the theme tokens and nothing the world forbids', () => {
    // the colours themselves are the theme's (theme.test.ts); here the sheet holds all of them, for both schemes
    for (const text of [themeCss(THEME), '@media print', 'prefers-color-scheme:dark', '.nowrap{white-space:nowrap}', '.review-text{min-width:11rem;overflow-wrap:break-word}']) expect(CSS).toContain(text);
    expect(CSS).not.toMatch(/gradient\(|transition|animation/);
    expect(CSS.match(/border-radius:[^;}]*/g) ?? []).toEqual(CSS.match(/border-radius:0(?=[;}])/g) ?? []);
    expect(CSS.match(/box-shadow:[^;}]*/g) ?? []).toEqual(CSS.match(/box-shadow:none(?=[;}])/g) ?? []);
  });

  it.each<[Report['summary']['exitCode'], string, string]>([
    [0, 'verdict-pass', 'PASS'],
    [2, 'verdict-incomplete', 'INCOMPLETE'],
    [3, 'verdict-incomplete', 'INCOMPLETE'],
  ])('the verdict box names the exit code and the gating count (exit %i)', (exitCode, cls, label) => {
    const html = renderHtml(withExit(report([]), exitCode));
    expect(html).toContain(`<p class="verdict ${cls}"><strong>${label}</strong> <span>exit ${exitCode} · 0 gating</span></p>`);
  });

  it('a defect on 20 routes counts once in the verdict box and in the tab', () => {
    const twenty = Array.from({ length: 20 }, (_, i): Finding => finding({ id: `id${String(i).padStart(10, '0')}`, fingerprint: `${i}`.padEnd(64, 'f'), groupKey: 'g'.repeat(64), route: `/r${i}` }));
    const html = renderHtml(report(twenty));
    expect(html).toContain('exit 1 · 1 gating');
    expect(html).toContain('Findings <b>1</b>');
  });

  it('the tab index links the seven sections in order', () => {
    const html = renderHtml(report());
    const nav = /<nav class="tabs" aria-label="Report sections">([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
    expect([...nav.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(['#overview', '#findings', '#routes', '#performance', '#network', '#anomalies', '#review']);
    expect(TAB_IDS).toEqual(['overview', 'findings', 'routes', 'performance', 'network', 'anomalies', 'review']);
    for (const id of TAB_IDS) {
      expect(count(html, `<section id="${id}" class="tab"`), id).toBe(1);
      expect(html).toContain(`<section id="${id}" class="tab" aria-labelledby="t-${id}"><p class="tab-title" id="t-${id}">`);
    }
    expect(html.indexOf('<nav class="tabs"')).toBeLessThan(html.indexOf('<main>'));
  });

  it('a tab shows its count and what it counts', () => {
    const html = renderHtml(report());
    expect(html).toContain('<a href="#findings">Findings <b>1</b><span class="vh"> gating</span></a>');
    expect(renderHtml(report([]))).toContain('Findings <b>0</b>');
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

  it('the tab of the routes counts distinct routes, not page passes', () => {
    const base = report([]);
    const pass = base.pages[0]!;
    const html = renderHtml({ ...base, pages: [pass, { ...pass, viewport: 1440 }, { ...pass, route: '/other' }] });
    expect(html).toContain('<a href="#routes">Routes <b>2</b><span class="vh"> routes</span></a>');
  });

  it('the tab of the performance counts the perf groups that are not suppressed', () => {
    const perf = (i: number, over: Partial<Finding> = {}): Finding => finding({ id: `perf${String(i).padStart(8, '0')}`, fingerprint: `${i}`.padEnd(64, 'a'), groupKey: `k${i}`.padEnd(64, 'a'), source: 'perf', gating: false, status: 'new', ...over });
    const html = renderHtml(report([perf(1), perf(2), perf(3, { status: 'suppressed' }), finding()]));
    expect(html).toContain('<a href="#performance">Performance <b>2</b><span class="vh"> findings</span></a>');
    expect(renderHtml(report([finding()]))).toContain('Performance <b>0</b>');
  });

  it('the tab of the review counts its findings and its judgments', () => {
    const review: NonNullable<Report['review']> = {
      reviewer: {}, ingestedAt: '2026-12-10T09:00:00.000Z', findings: [],
      judgments: [{ specId: 'a', route: '/a', invariant: 'i', verdict: 'pass', reason: 'r' }],
    };
    expect(renderHtml(report([], { review }))).toContain('<a href="#review">Review <b>1</b></a>');
    expect(renderHtml(report([]))).toContain('<a href="#review">Review</a>');
  });

  it('no tab section is hidden in the markup', () => {
    const html = renderHtml(report());
    const tags = html.match(/<section\b[^>]*>/g) ?? [];
    for (const t of tags) expect(t).not.toContain(' hidden');
    expect(count(html, 'class="tab"')).toBe(7);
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
      ['overview', '>Gating results <span>'],
      ['overview', '>Impact</h2>'],
      ['findings', '<tr id="finding-'],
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

  it('the network tab of a render with no extras says there is no request-log summary', () => {
    expect(tab(renderHtml(report()), 'network')).toContain('<p>No request-log summary is available for this report.</p>');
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

  it('panel is the old section, with an optional note', () => {
    expect(panel('Needs attention', '<p>x</p>')).toBe('<section aria-labelledby="h-needs-attention"><h2 id="h-needs-attention">Needs attention</h2><p>x</p></section>');
    expect(panel('Gating results', '<p>x</p>', '4 critical')).toBe('<section aria-labelledby="h-gating-results"><h2 id="h-gating-results">Gating results <span>4 critical</span></h2><p>x</p></section>');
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
