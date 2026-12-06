import { describe, expect, it } from 'vitest';
import { buildReport, type Report, type ReportMeta, type RunOutcome } from '@smokejumper/core';
import { renderHtml, renderJson, renderMarkdown } from '../src/index';
import { finding, report } from './helpers';

const meta: ReportMeta = {
  toolVersion: '0.0.0',
  runId: 'r1',
  mode: 'crawl',
  baseURL: 'http://localhost:3100',
  devServer: false,
  judge: 'off',
  modelCalls: 0,
  costUsd: 0,
};

type Raw = RunOutcome['findings'][number];
const raw = (route: string, over: Partial<Raw> = {}): Raw => ({
  checkId: 'overflow',
  severity: 'high',
  gating: true,
  message: 'Text is clipped horizontally by footer .legal',
  target: 'clip:footer .legal',
  selector: 'footer .legal',
  route,
  url: `http://localhost:3100${route}`,
  viewport: 375,
  evidence: {},
  ...over,
});
const build = (findings: Raw[]): Report =>
  buildReport(
    { pages: [], findings, flows: [], judgments: [], warnings: [], startedAt: '2026-12-03T12:00:00.000Z', durationMs: 5, budgetExhausted: false },
    meta,
    { baseline: null, specs: [] },
  );

const routes = Array.from({ length: 20 }, (_, i) => `/p${i + 1}`);
const footerOn20 = () => build(routes.map((route) => raw(route)));

/** The data rows (not the header or the separator) of the findings table of a PR comment. */
function findingRows(markdown: string): string[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => l.startsWith('| Gates |'));
  if (start === -1) return [];
  const rows: string[] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('| ')) break;
    rows.push(line);
  }
  return rows;
}

const htmlRows = (html: string): string[] => html.match(/<tr id="finding-[^"]*">/g) ?? [];

describe('one footer defect on 20 routes renders as one row', () => {
  it('in the HTML report: one row that says seen on 20 routes and lists every route and finding id', () => {
    const r = footerOn20();
    const html = renderHtml(r);
    expect(htmlRows(html)).toHaveLength(1);
    expect(html).toContain('seen on 20 routes');
    expect(html).toContain('<details>');
    for (const route of routes) expect(html).toContain(`<code>${route}</code>`);
    for (const f of r.findings) expect(html).toContain(f.id);
    expect(html).toContain('20 findings in 1 row');
  });

  it('in the PR comment: one table row that says seen on 20 routes and lists every route', () => {
    const md = renderMarkdown(footerOn20());
    const rows = findingRows(md);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('seen on 20 routes');
    for (const route of routes) expect(rows[0]).toContain(route);
    expect(md).toContain('20 findings (20 new, 0 baseline, 0 suppressed)');
    expect(md).not.toContain('more new finding');
  });

  it('the JSON report keeps all 20 findings', () => {
    const parsed = JSON.parse(renderJson(footerOn20())) as Report;
    expect(parsed.findings).toHaveLength(20);
    expect(parsed.summary.findings).toBe(20);
    expect(new Set(parsed.findings.map((f) => f.route)).size).toBe(20);
  });

  it('a defect on a single route shows no route list', () => {
    const r = build([raw('/p1')]);
    expect(renderHtml(r)).not.toContain('seen on');
    const rows = findingRows(renderMarkdown(r));
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toContain('seen on');
    expect(rows[0]).not.toContain('<details>');
  });

  it('different defects stay in different rows, each with its own route count, and the PR comment caps rows, not findings', () => {
    const many: Raw[] = [];
    for (let d = 0; d < 25; d++) {
      for (const route of ['/a', '/b']) many.push(raw(route, { target: `clip:.defect-${String.fromCharCode(97 + d)}`, message: `defect ${String.fromCharCode(97 + d)}` }));
    }
    const r = build(many);
    expect(r.findings).toHaveLength(50);
    expect(htmlRows(renderHtml(r))).toHaveLength(25);
    const md = renderMarkdown(r);
    expect(findingRows(md)).toHaveLength(20);
    expect(md).toContain('…and 5 more new findings in the full report.');
    expect(findingRows(md)[0]).toContain('seen on 2 routes');
  });

  it('a row gates when any of its findings gates, and lists the union of their viewports', () => {
    const r = build([
      raw('/a', { viewport: 375, gating: false, severity: 'medium' }),
      raw('/b', { viewport: 1440, gating: true, severity: 'high' }),
    ]);
    const md = renderMarkdown(r);
    const [row] = findingRows(md);
    expect(findingRows(md)).toHaveLength(1);
    expect(row).toMatch(/^\| yes \| high \| overflow \|/);
    expect(row).toContain('375, 1440');
    expect(md).toContain('1 gating finding');
  });

  it('escapes a hostile route in the route list, in both formats', () => {
    const hostile = '/<img src=x onerror=alert(1)>';
    const r = build([raw(hostile), raw('/ok')]);
    const html = renderHtml(r);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    const [row] = findingRows(renderMarkdown(r));
    expect(row).not.toContain('<img');
    expect(row).toContain('&lt;img');
  });

  it('a report without groupKey (written before it existed) still lists one row per finding', () => {
    const rows = [finding({ id: 'aaaaaaaaaaaa', route: '/a' }), finding({ id: 'bbbbbbbbbbbb', route: '/b' })];
    expect(htmlRows(renderHtml(report(rows)))).toHaveLength(2);
    expect(findingRows(renderMarkdown(report(rows)))).toHaveLength(2);
  });
});
