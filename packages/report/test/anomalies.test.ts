import { fc } from '@fast-check/vitest';
import type { Report, StoredAnomaly } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { ANOMALIES_END, ANOMALIES_START, escapeHtml, renderAnomaliesMarkdown, renderHtml, renderMarkdown, spliceAnomalies } from '../src/index';
import { finding, report } from './helpers';

type Analysis = NonNullable<Report['analysis']>;

const A: StoredAnomaly = {
  route: '/pricing', viewport: 1440, kind: 'n-plus-one', severity: 'medium', confidence: 'high', title: 'One request per plan',
  evidence: 'GET /api/plans is called 3 times', suggestion: 'Fetch all plans in one request.', cites: ['F2', 'requests/pricing@1440.json'],
};
const CITES_ROW = '<td class="review-text">F2 · <a href="requests/pricing@1440.json">requests/pricing@1440.json</a></td>';

const analysis = (anomalies: StoredAnomaly[] = [A], over: Partial<Analysis> = {}): Analysis => ({
  reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, ingestedAt: '2026-12-13T10:20:00.000Z', compare: 'pr-42/20261213-100000-a1b1', anomalies, ...over,
});
const html = (a: Analysis | undefined, over: Partial<Report> = {}) => renderHtml(report([], { ...(a === undefined ? {} : { analysis: a }), ...over }));
/** The anomalies section of a page: from its heading to the end of its section. */
const sectionOf = (page: string): string => {
  const start = page.indexOf('>Anomalies (advisory)</h2>');
  return page.slice(start, page.indexOf('</section>', start));
};
const many = (n: number, over: Partial<StoredAnomaly> = {}): StoredAnomaly[] => Array.from({ length: n }, (_, i) => ({ ...A, title: `Anomaly ${i}`, ...over }));

describe('the Anomalies (advisory) section of report.html', () => {
  it('renders no anomalies section for a report without an analysis', () => {
    expect(html(undefined)).not.toContain('Anomalies (advisory)');
    expect(html(analysis())).toContain('>Anomalies (advisory)</h2>');
  });

  it('says it is advisory, who analysed and what the run was compared with', () => {
    const body = sectionOf(html(analysis()));
    expect(body).toContain('<p class="muted">Advisory only; never gating.</p>');
    expect(body).toContain(
      'by claude-haiku-5-5 (claude-code), attached 2026-12-13T10:20:00.000Z; compared with <code>pr-42/20261213-100000-a1b1</code>.',
    );
  });

  it('names an agent and no compare run when the answer gave neither', () => {
    const body = sectionOf(html(analysis([A], { reviewer: {}, compare: null })));
    expect(body).toContain('by an agent, attached 2026-12-13T10:20:00.000Z; not compared with an earlier run.');
    expect(body).not.toContain('compared with <code>');
  });

  it('names only the model, or only the harness, without an empty parenthesis', () => {
    expect(sectionOf(html(analysis([A], { reviewer: { model: 'm1' } })))).toContain('by m1, attached');
    expect(sectionOf(html(analysis([A], { reviewer: { harness: 'h1' } })))).toContain('by h1, attached');
  });

  it('puts the section after the AI review and before the impact', () => {
    const page = html(analysis(), {
      review: { reviewer: {}, ingestedAt: '2026-12-10T09:00:00.000Z', findings: [] },
      impact: { affected: [], reason: {}, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: [], warnings: [] },
    });
    const review = page.indexOf('>AI review (advisory)</h2>');
    const anomalies = page.indexOf('>Anomalies (advisory)</h2>');
    const impact = page.indexOf('>Impact</h2>');
    expect(review).toBeGreaterThan(-1);
    expect(anomalies).toBeGreaterThan(review);
    expect(impact).toBeGreaterThan(anomalies);
  });

  it('renders one row per anomaly with its kind, evidence, suggestion and cites', () => {
    expect(sectionOf(html(analysis()))).toContain(
      `<td class="nowrap"><code>/pricing</code></td><td class="nowrap">n-plus-one · medium · high conf · 1440 px</td><td class="review-text">One request per plan</td><td class="review-text">GET /api/plans is called 3 times<p>Suggestion: Fetch all plans in one request.</p></td>${CITES_ROW}`,
    );
  });

  it('says all widths for an anomaly without a viewport', () => {
    const { viewport: _viewport, ...bare } = A;
    expect(sectionOf(html(analysis([bare])))).toContain('<td class="nowrap">n-plus-one · medium · high conf · all widths</td>');
  });

  it('puts the table in a scroll region and heads the five columns', () => {
    const body = sectionOf(html(analysis()));
    expect(body).toContain('<div class="scroll" role="region" aria-label="Anomalies table" tabindex="0">');
    expect(body).toContain(
      '<thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Evidence</th><th scope="col">Cites</th></tr></thead>',
    );
  });

  it('counts the anomalies in the caption', () => {
    expect(sectionOf(html(analysis(many(1))))).toContain('<caption>1 anomaly</caption>');
    expect(sectionOf(html(analysis(many(2))))).toContain('<caption>2 anomalies</caption>');
  });

  it('says so when the analysis found nothing', () => {
    const body = sectionOf(html(analysis([])));
    expect(body).toContain('<p>The analysis found no anomalies.</p>');
    expect(body).not.toContain('<table');
  });

  it('escapes text of the model', () => {
    const body = sectionOf(html(analysis([{ ...A, title: '<img src=x onerror=1>', evidence: '"><b>x</b>', suggestion: '<i>y</i>', route: '/<u>' }], { reviewer: { model: '<s>m</s>' } })));
    expect(body).toContain('&lt;img src=x onerror=1&gt;');
    for (const raw of ['<img src=x', '<b>x</b>', '<i>y</i>', '<u>', '<s>m']) expect(body).not.toContain(raw);
  });

  it.each(['javascript:alert(1)', '../../x', '/etc/passwd', '//evil.test/x', 'a\\b', 'F3', 'a/../b', 'C:/x'])('never links a cite that is not a relative file of the run: %s', (cite) => {
    const body = sectionOf(html(analysis([{ ...A, cites: [cite, 'requests/a.json'] }])));
    expect(body.match(/href="[^"]*"/g)).toEqual(['href="requests/a.json"']);
    expect(body).toContain(escapeHtml(cite));
  });

  it('links a nested relative file and encodes it', () => {
    expect(sectionOf(html(analysis([{ ...A, cites: ['requests/a b.json'] }])))).toContain('<a href="requests/a%20b.json">requests/a b.json</a>');
  });
});

describe('renderAnomaliesMarkdown', () => {
  it('writes the block exactly', () => {
    expect(renderAnomaliesMarkdown(analysis())).toBe(
      [
        '<!-- smokejumper:anomalies -->',
        '### Anomalies (advisory)',
        '',
        'An agent analysed the network and performance statistics of this run (claude-haiku-5-5, claude-code). Advisory: never gating.',
        '',
        '| Severity | Kind | Route | Anomaly | Evidence | Suggestion |',
        '| --- | --- | --- | --- | --- | --- |',
        '| medium | n-plus-one | /pricing | One request per plan | GET /api/plans is called 3 times | Fetch all plans in one request. |',
        '<!-- /smokejumper:anomalies -->',
      ].join('\n'),
    );
  });

  it('leaves the parenthesis out when the reviewer names neither a model nor a harness, and names one alone', () => {
    expect(renderAnomaliesMarkdown(analysis([A], { reviewer: {} }))).toContain('statistics of this run. Advisory: never gating.');
    expect(renderAnomaliesMarkdown(analysis([A], { reviewer: { harness: 'claude-code' } }))).toContain('of this run (claude-code). Advisory');
  });

  it('escapes the model and the harness name like any cell', () => {
    expect(renderAnomaliesMarkdown(analysis([A], { reviewer: { model: '<b>m</b>', harness: '@octocat' } }))).toContain('(&lt;b&gt;m&lt;/b&gt;, @\u200Boctocat)');
  });

  it('caps the table at maxRows and says how many more', () => {
    const block = renderAnomaliesMarkdown(analysis(many(21)));
    expect(block.match(/^\| medium \|/gm)).toHaveLength(20);
    const lines = block.split('\n');
    expect(lines.at(-2)).toBe('…and 1 more in report.json.');
    expect(lines.at(-1)).toBe(ANOMALIES_END);
    expect(renderAnomaliesMarkdown(analysis(many(20)))).not.toContain('more in report.json');
    expect(renderAnomaliesMarkdown(analysis(many(5)), 2).match(/^\| medium \|/gm)).toHaveLength(2);
    expect(renderAnomaliesMarkdown(analysis(many(5)), 2)).toContain('…and 3 more in report.json.');
  });

  it('says so when the analysis found nothing', () => {
    const block = renderAnomaliesMarkdown(analysis([]));
    expect(block).toContain('The analysis found no anomalies.');
    expect(block).not.toContain('| Severity |');
  });

  it("a marker in the model's text stays text", () => {
    const block = renderAnomaliesMarkdown(analysis([{ ...A, title: ANOMALIES_END, evidence: ANOMALIES_START }]));
    expect(block.split(ANOMALIES_END)).toHaveLength(2);
    expect(block.split(ANOMALIES_START)).toHaveLength(2);
    expect(block.endsWith(ANOMALIES_END)).toBe(true);
  });

  it('keeps a pipe or a newline of the model inside its cell', () => {
    const rows = renderAnomaliesMarkdown(analysis([{ ...A, title: 'a | b\n| c' }])).split('\n').filter((l) => l.startsWith('| medium'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('a \\| b \\| c');
  });
});

describe('renderMarkdown with an analysis', () => {
  const FOOTER = /^\n\n<sub>smokejumper .*<\/sub>\n$/;

  it('has no anomalies block without an analysis', () => {
    expect(renderMarkdown(report())).not.toContain(ANOMALIES_START);
    expect(renderMarkdown(report([], { analysis: analysis() }))).toContain(ANOMALIES_START);
  });

  it('puts the block right before the footer, after the warnings', () => {
    const md = renderMarkdown(report([], { warnings: ['a warning'], analysis: analysis() }));
    expect(md.slice(md.indexOf(ANOMALIES_END) + ANOMALIES_END.length)).toMatch(FOOTER);
    expect(md.indexOf('### Warnings')).toBeLessThan(md.indexOf(ANOMALIES_START));
  });

  it('passes maxRows to the block', () => {
    expect(renderMarkdown(report([], { analysis: analysis(many(5)) }), { maxRows: 2 })).toContain('…and 3 more in report.json.');
  });

  it('a size cut keeps both markers or neither', () => {
    // 150 findings fit; the 100-row block (about 50,000 characters) then does not, so it is dropped whole
    const findings = Array.from({ length: 150 }, (_, i) => finding({ id: `id${i}`, message: `Message ${i} ${'y'.repeat(120)}`, selector: `.sel-${i}`, route: `/r${i}` }));
    const long = many(100, { evidence: 'e'.repeat(140), suggestion: 's'.repeat(140), title: 't'.repeat(100) });
    const count = (text: string, marker: string) => text.split(marker).length - 1;
    const cut = renderMarkdown(report(findings, { analysis: analysis(long) }), { maxRows: 1000 });
    expect(cut.length).toBeLessThanOrEqual(60_000);
    expect(cut).toContain('(truncated: the full report lists everything)');
    expect(count(cut, ANOMALIES_START)).toBe(0);
    expect(count(cut, ANOMALIES_END)).toBe(0);
    // the same block, with room, is there once whole
    const kept = renderMarkdown(report([], { analysis: analysis(long) }), { maxRows: 1000 });
    expect(count(kept, ANOMALIES_START)).toBe(1);
    expect(count(kept, ANOMALIES_END)).toBe(1);
  });

  it('a size cut inside an earlier table with 5000 findings leaves the markers equal and the body within 60,000 characters', () => {
    const findings = Array.from({ length: 5000 }, (_, i) => finding({ id: `id${i}`, message: `Message ${i}`, selector: `.sel-${i}`, route: `/r${i}` }));
    const cut = renderMarkdown(report(findings, { analysis: analysis() }), { maxRows: 5000 });
    expect(cut.length).toBeLessThanOrEqual(60_000);
    expect(cut.split(ANOMALIES_START).length).toBe(cut.split(ANOMALIES_END).length);
  });
});

describe('spliceAnomalies', () => {
  const blockA = renderAnomaliesMarkdown(analysis());
  const blockB = renderAnomaliesMarkdown(analysis([{ ...A, title: 'Another' }], { reviewer: {} }));

  it('gives the summary renderMarkdown writes for the same report with the analysis', () => {
    const r = report();
    expect(spliceAnomalies(renderMarkdown(r), blockA)).toBe(renderMarkdown({ ...r, analysis: analysis() }));
  });

  it('gives the same summary with warnings and an empty analysis', () => {
    const r = report([], { warnings: ['w'] });
    expect(spliceAnomalies(renderMarkdown(r), renderAnomaliesMarkdown(analysis([])))).toBe(renderMarkdown({ ...r, analysis: analysis([]) }));
  });

  it('replaces an earlier block and leaves the rest as it was', () => {
    const md = renderMarkdown(report([], { warnings: ['w'] }));
    const footerAt = md.indexOf('<sub>smokejumper ');
    const once = spliceAnomalies(md, blockB);
    const twice = spliceAnomalies(spliceAnomalies(md, blockA), blockB);
    expect(twice).toBe(once);
    expect(twice.slice(0, twice.indexOf(ANOMALIES_START))).toBe(md.slice(0, footerAt));
    expect(twice.slice(twice.indexOf(ANOMALIES_END) + ANOMALIES_END.length)).toBe(`\n\n${md.slice(footerAt)}`);
  });

  it('replaces only the first block, from its start to the next end marker', () => {
    const text = `head\n${ANOMALIES_START}\nold\n${ANOMALIES_END}\ntail\n${ANOMALIES_END}\n<sub>smokejumper 1 · run x</sub>\n`;
    expect(spliceAnomalies(text, 'NEW')).toBe(`head\nNEW\ntail\n${ANOMALIES_END}\n<sub>smokejumper 1 · run x</sub>\n`);
  });

  it('puts the block before the last footer line only when the footer is a line of its own', () => {
    expect(spliceAnomalies('body <sub>smokejumper 1</sub>\n', 'B')).toBe('body <sub>smokejumper 1</sub>\n\nB\n');
    expect(spliceAnomalies('x\n\n<sub>smokejumper 1</sub>\n', 'B')).toBe('x\n\nB\n\n<sub>smokejumper 1</sub>\n');
    expect(spliceAnomalies('<sub>smokejumper 1</sub>\n', 'B')).toBe('B\n\n<sub>smokejumper 1</sub>\n');
  });

  it('appends to a summary that has no footer', () => {
    expect(spliceAnomalies('<!-- the PR comment body -->\n', blockA)).toBe(`<!-- the PR comment body -->\n\n${blockA}\n`);
  });

  it('treats an end marker before the start marker as no block', () => {
    expect(spliceAnomalies(`${ANOMALIES_END}\nx\n${ANOMALIES_START}\n`, 'B')).toBe(`${ANOMALIES_END}\nx\n${ANOMALIES_START}\n\nB\n`);
  });

  it('keeps a draft block byte for byte', () => {
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' }] }), {
      draftTexts: { 'drafts/promo.md': 'route: /promo\nflows:\n  - <b>&amp; $1 `x`\n' },
    });
    const span = (text: string) => text.slice(text.indexOf('<details>'), text.lastIndexOf('</details>') + '</details>'.length);
    expect(span(md)).toContain('<pre>');
    expect(span(spliceAnomalies(md, blockA))).toBe(span(md));
    expect(spliceAnomalies(md, blockA)).toContain(blockA);
  });

  it('inserts a block that holds $ patterns byte for byte', () => {
    const block = `${ANOMALIES_START}\n$& $1 $\`\n${ANOMALIES_END}`;
    expect(spliceAnomalies(`a\n${ANOMALIES_START}\nold\n${ANOMALIES_END}\n`, block)).toBe(`a\n${block}\n`);
  });

  const text = fc.string().filter((s) => !s.includes(ANOMALIES_START) && !s.includes(ANOMALIES_END));
  const list = fc.array(
    fc.record({ title: fc.string(), evidence: fc.string(), suggestion: fc.string(), route: fc.string(), cites: fc.array(fc.string(), { minLength: 1, maxLength: 3 }) }).map(
      (r): StoredAnomaly => ({ ...A, ...r }),
    ),
    { maxLength: 4 },
  );

  it('replacing a block is the same as writing it once', () => {
    fc.assert(
      fc.property(text, list, list, (s, a, b) => {
        const blockOf = (l: StoredAnomaly[]) => renderAnomaliesMarkdown(analysis(l));
        expect(spliceAnomalies(spliceAnomalies(s, blockOf(a)), blockOf(b))).toBe(spliceAnomalies(s, blockOf(b)));
      }),
    );
  });

  it('replacing a block is the same as writing it once, with a footer line in the text', () => {
    fc.assert(
      fc.property(text, list, list, (s, a, b) => {
        const withFooter = `${s}\n<sub>smokejumper 0 · run x</sub>\n`;
        const blockOf = (l: StoredAnomaly[]) => renderAnomaliesMarkdown(analysis(l));
        expect(spliceAnomalies(spliceAnomalies(withFooter, blockOf(a)), blockOf(b))).toBe(spliceAnomalies(withFooter, blockOf(b)));
      }),
    );
  });
});
