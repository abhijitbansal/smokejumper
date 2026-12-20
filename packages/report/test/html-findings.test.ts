import { describe, expect, it } from 'vitest';
import type { Finding, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { buildCtx } from '../src/html/context';
import { findingRows, type FindingRow } from '../src/html/tab-findings';
import { finding, pageScripts, report, tab } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const FLAG_C = '<span class="flag flag-c" title="gating"><span aria-hidden="true">C</span><span class="vh">gating</span></span>';
const FLAG_B = '<span class="flag flag-b" title="advisory"><span aria-hidden="true">B</span><span class="vh">advisory</span></span>';
const GROUP = 'g'.repeat(64);
const REASON = { pattern: '.legal', reason: 'accepted by the design team' };

const findingsOf = (r: Report): string => tab(renderHtml(r), 'findings');
/** The `<tr>` of one finding row, and its `<td>` contents in order. */
const rowOf = (html: string, id: string): string => new RegExp(`<tr id="finding-${id}">[\\s\\S]*?</tr>`).exec(html)?.[0] ?? '';
const cellsOf = (row: string): string[] => [...row.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1] as string);
/** The values of the `<option>`s of the `<select id="...">` of the page. */
const optionValues = (html: string, id: string): string[] => {
  const select = new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`).exec(html)?.[1] ?? '';
  return [...select.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1] as string);
};
const sameDefect = (over: Partial<Finding>): Finding => finding({ groupKey: GROUP, ...over });

describe('findingRows', () => {
  it('gives the script one row per group, with a searchable text', () => {
    const f = finding({ source: 'a11y', severity: 'critical', message: 'Images must have alternative text (image-alt) at .Hero', details: { ruleId: 'image-alt' }, request: { method: 'GET', url: 'http://localhost:3100/API/x' } });
    const expected: FindingRow[] = [{
      id: 'abc123def456', routes: ['/products'], widths: [375], sev: 'critical', check: 'a11y', rule: 'image-alt', gate: 'gating', level: 'must', cat: 'a11y', sup: false,
      text: '/products a11y image-alt images must have alternative text (image-alt) at .hero http://localhost:3100/products http://localhost:3100/api/x',
    }];
    expect(findingRows(buildCtx(report([f]), {}))).toEqual(expected);
  });

  it('leaves an empty rule and an empty part out of the text', () => {
    const rows = findingRows(buildCtx(report([finding({ route: '/a', url: '' })]), {}));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.rule).toBe('');
    expect(rows[0]!.text).toBe('/a overflow text is clipped horizontally');
  });

  it('a defect on 20 routes is one row, and its script row holds every route', () => {
    const routes = Array.from({ length: 20 }, (_, i) => `/p${i + 1}`);
    const members = routes.map((route, i) => sameDefect({ id: `id${String(i).padStart(10, '0')}`, route }));
    const r = report(members);
    const rows = findingRows(buildCtx(r, {}));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.routes).toEqual(routes);
    expect(rows[0]!.id).toBe('id0000000000');
    const html = findingsOf(r);
    for (const route of routes) expect(html).toContain(`<code>${route}</code>`);
    for (const m of members) expect(html).toContain(m.id);
    expect(html.match(/<tr id="finding-/g)).toHaveLength(1);
  });

  it('a row is gating when any member gates, and suppressed only when all are', () => {
    const suppressed = sameDefect({ id: 'sup000000001', route: '/a', status: 'suppressed', gating: false, suppression: REASON });
    const fresh = sameDefect({ id: 'new000000002', route: '/b', status: 'new', gating: true });
    const mixed = findingRows(buildCtx(report([suppressed, fresh]), {}));
    expect(mixed.map((r) => [r.gate, r.sup])).toEqual([['gating', false]]);
    const advisory = findingRows(buildCtx(report([suppressed, { ...fresh, gating: false }]), {}));
    expect(advisory.map((r) => [r.gate, r.sup])).toEqual([['advisory', false]]);
    const none = findingRows(buildCtx(report([suppressed, { ...suppressed, id: 'sup000000002', route: '/b' }]), {}));
    expect(none.map((r) => [r.gate, r.sup])).toEqual([['advisory', true]]);
  });

  it.each([
    ['a gating finding', { gating: true }, 'must'],
    ['a high one that does not gate', { gating: false, severity: 'high' }, 'should'],
    ['a low one that does not gate', { gating: false, severity: 'low' }, 'look'],
    ['a suppressed one, even when it gates', { gating: true, status: 'suppressed', suppression: REASON }, 'ignored'],
  ] as const)('the script row of %s has the level %s', (_label, over, level) => {
    const [row] = findingRows(buildCtx(report([finding(over)]), {}));
    expect(row!.level).toBe(level);
  });

  it.each([
    ['overflow', 'layout'], ['console', 'errors'], ['failed-requests', 'network'], ['a11y', 'a11y'], ['broken-links', 'links'], ['perf', 'performance'], ['security', 'security'], ['page', 'unchecked'],
  ] as const)('the script row of a %s finding has the category %s', (source, cat) => {
    const [row] = findingRows(buildCtx(report([finding({ source })]), {}));
    expect(row!.cat).toBe(cat);
  });

  it('puts every distinct message of the group in the text once, so a search finds a member that words the defect differently', () => {
    const a = sameDefect({ id: 'a00000000001', route: '/a', message: 'Clipped by 12px' });
    const b = sameDefect({ id: 'b00000000002', route: '/b', message: 'Clipped by 40px' });
    const c = sameDefect({ id: 'c00000000003', route: '/c', message: 'Clipped by 40px' });
    const [row] = findingRows(buildCtx(report([a, b, c]), {}));
    expect(row!.text).toContain(' clipped by 12px clipped by 40px http://');
    expect(row!.text.match(/clipped by 40px/g)).toHaveLength(1);
  });

  it('puts every distinct URL of the group in the text once', () => {
    const a = sameDefect({ id: 'a00000000001', route: '/a', url: 'http://localhost:3100/a' });
    const b = sameDefect({ id: 'b00000000002', route: '/b', url: 'http://localhost:3100/a' });
    const [row] = findingRows(buildCtx(report([a, b]), {}));
    expect(row!.text.match(/http:\/\/localhost:3100\/a/g)).toHaveLength(1);
    expect(row!.text.startsWith('/a /b overflow ')).toBe(true);
  });
});

describe('the Findings tab markup', () => {
  it('the flag cell tells gating, advisory and suppressed apart', () => {
    const r = report([
      finding({ id: 'gate00000001', route: '/g' }),
      finding({ id: 'base00000002', route: '/b', gating: false, status: 'baseline', severity: 'low' }),
      finding({ id: 'supp00000003', route: '/s', gating: false, status: 'suppressed', severity: 'low', suppression: REASON }),
    ]);
    const html = findingsOf(r);
    expect(cellsOf(rowOf(html, 'gate00000001'))[0]).toBe(`${FLAG_C}<small>high · gates</small>`);
    expect(cellsOf(rowOf(html, 'base00000002'))[0]).toBe(`${FLAG_B}<small>low · baseline</small>`);
    const suppressed = cellsOf(rowOf(html, 'supp00000003'))[0];
    expect(suppressed).toBe('<small>low · suppressed</small>');
    expect(suppressed).not.toContain('class="flag');
  });

  it('a row names its check and rule, its target and its id', () => {
    const r = report([
      finding({ id: 'axe000000001', source: 'a11y', details: { ruleId: 'image-alt' } }),
      finding({ id: 'req000000002', source: 'failed-requests', selector: undefined, route: '/r', request: { method: 'GET', url: 'http://localhost:3100/api/x', status: 404 } }),
    ]);
    const html = findingsOf(r);
    const axe = cellsOf(rowOf(html, 'axe000000001'));
    expect(axe[3]).toBe('<code>a11y</code> <code>image-alt</code>');
    expect(axe[4]).toContain('<small><code>.card</code></small>');
    expect(axe[4]).toContain('<small>id <code>axe000000001</code></small>');
    const req = cellsOf(rowOf(html, 'req000000002'));
    expect(req[3]).toBe('<code>failed-requests</code>');
    expect(req[4]).toContain('<small><code>GET http://localhost:3100/api/x 404</code></small>');
  });

  it('shows the route cell as the old one: one route as code, several as a list with widths and ids', () => {
    const single = cellsOf(rowOf(findingsOf(report([finding({ id: 'one000000001' })])), 'one000000001'));
    expect(single[1]).toBe('<code>/products</code>');
    expect(single[2]).toBe('375 px');
    const a = sameDefect({ id: 'a00000000001', route: '/a', viewports: [375, 768] });
    const b = sameDefect({ id: 'b00000000002', route: '/b', viewports: [1440] });
    const wide = cellsOf(rowOf(findingsOf(report([a, b])), 'a00000000001'));
    expect(wide[1]).toBe('<details><summary>seen on 2 routes</summary><ul><li><code>/a</code> <span class="muted">375, 768 px, id <code>a00000000001</code></span></li><li><code>/b</code> <span class="muted">1440 px, id <code>b00000000002</code></span></li></ul></details>');
    expect(wide[2]).toBe('375, 768, 1440 px');
  });

  it('links the axe rule help for an https URL only', () => {
    const url = 'https://dequeuniversity.com/rules/axe/4.10/image-alt';
    const linked = cellsOf(rowOf(findingsOf(report([finding({ details: { helpUrl: url } })])), 'abc123def456'))[4];
    expect(linked).toContain(` <a href="${url}" rel="noopener noreferrer">rule help</a>`);
    const unsafe = cellsOf(rowOf(findingsOf(report([finding({ details: { helpUrl: 'javascript:alert(1)' } })])), 'abc123def456'))[4];
    expect(unsafe).not.toContain('rule help');
  });

  describe('the suppression note', () => {
    const members = (second: Finding['status']): Finding[] => [
      sameDefect({ id: 'sup000000001', route: '/a', status: 'suppressed', gating: false, suppression: REASON }),
      sameDefect({ id: 'new000000002', route: '/b', status: second, gating: false, ...(second === 'suppressed' ? { suppression: REASON } : {}) }),
    ];

    it('shows only on a row whose status is suppressed', () => {
      const partly = findingsOf(report(members('new')));
      expect(partly).not.toContain('suppressed:');
      expect(partly).not.toContain('accepted by the design team');
      expect(cellsOf(rowOf(partly, 'sup000000001'))[0]).toContain('<small>high · new</small>');
      const all = findingsOf(report(members('suppressed')));
      expect(all).toContain('<span class="muted">suppressed: accepted by the design team</span>');
      expect(cellsOf(rowOf(all, 'sup000000001'))[0]).toBe('<small>high · suppressed</small>');
    });
  });

  it('evidence names the full page of the pass the finding was found on', () => {
    const base = report([finding({ route: '/products', viewports: [375] })]);
    const withFull = { ...base, pages: [{ ...base.pages[0]!, screenshotFull: 'screenshots/products@375-full.png' }] };
    const cell = cellsOf(rowOf(findingsOf(withFull), 'abc123def456'))[5];
    expect(cell).toContain('<a href="screenshots/products@375-full.png">full page</a>');
    expect(cellsOf(rowOf(findingsOf(base), 'abc123def456'))[5]).not.toContain('full page');
    // a pass of another route or width does not lend its full page
    const elsewhere = { ...base, pages: [{ ...base.pages[0]!, route: '/other', screenshotFull: 'screenshots/o-full.png' }, { ...base.pages[0]!, viewport: 1440, screenshotFull: 'screenshots/w-full.png' }] };
    expect(cellsOf(rowOf(findingsOf(elsewhere), 'abc123def456'))[5]).not.toContain('full page');
    // a report with no page pass at all still renders
    expect(cellsOf(rowOf(findingsOf({ ...base, pages: [] }), 'abc123def456'))[5]).toContain('screenshot</a>');
  });

  describe('the preview', () => {
    it.each(['../x.png', '/abs.png', 'javascript:alert(1)', 'http://h/x.png'])('is not offered for the screenshot %s', (path) => {
      const html = findingsOf(report([finding({ evidence: { screenshot: path } })]));
      expect(html).not.toContain('<details class="shot">');
      expect(html).not.toContain('<img');
    });

    it('is offered for a screenshot inside the run, lazy and relative', () => {
      const html = findingsOf(report([finding({ evidence: { screenshot: 'screenshots/a b@375.png' } })]));
      const cell = cellsOf(rowOf(html, 'abc123def456'))[5];
      expect(cell).toContain('<details class="shot"><summary>preview</summary><a href="screenshots/a%20b@375.png"><img loading="lazy" alt="Screenshot of /products at 375 px" src="screenshots/a%20b@375.png"></a></details>');
      expect(html.match(/<details class="shot">/g)).toHaveLength(1);
    });
  });

  it('the filter controls wait for the script and list what the rows hold', () => {
    const r = report([
      finding({ id: 'a11y00000001', source: 'a11y', severity: 'critical', route: '/b' }),
      finding({ id: 'over00000002', route: '/a', severity: 'medium' }),
      finding({ id: 'cons00000003', source: 'console', route: '/c', severity: 'high', gating: false, status: 'baseline' }),
      finding({ id: 'supp00000004', source: 'console', route: '/a', severity: 'low', gating: false, status: 'suppressed', suppression: REASON }),
    ]);
    const html = findingsOf(r);
    expect(html).toContain('<div class="filters" hidden>');
    expect(optionValues(html, 'f-route')).toEqual(['', '/a', '/b', '/c']);
    expect(optionValues(html, 'f-sev')).toEqual(['', 'critical', 'high', 'medium', 'low']);
    expect(optionValues(html, 'f-check')).toEqual(['', 'a11y', 'console', 'overflow']);
    expect(optionValues(html, 'f-gate')).toEqual(['', 'gating', 'advisory']);
    expect(html).toContain('<option value="">All routes</option>');
    expect(html).toContain('<option value="">All severities</option>');
    expect(html).toContain('<option value="">All checks</option>');
    expect(html).toContain('<option value="">Gating and advisory</option>');
    for (const id of ['f-route', 'f-sev', 'f-check', 'f-gate']) expect(html).toMatch(new RegExp(`<label[^>]*for="${id}"`));
    expect(html).toContain('id="f-sup"');
    expect(html).toContain('Show suppressed (1)');
    expect(html).toContain('<button type="button" id="f-clear">Clear filters</button>');
    expect(html).toContain('<p id="f-status" role="status"></p>');
    // the controls come before the table, the data after it
    expect(html.indexOf('class="filters"')).toBeLessThan(html.indexOf('<table>'));
    expect(html.indexOf('<table>')).toBeLessThan(html.indexOf('id="sj-findings"'));
  });

  it('offers the suppressed toggle only when a row is suppressed (control)', () => {
    const html = findingsOf(report([finding()]));
    expect(html).toContain('id="f-route"');
    expect(html).not.toContain('f-sup');
    expect(html).not.toContain('Show suppressed');
  });

  it('a report with no finding has no table, no controls and no data block', () => {
    const none = renderHtml(report([], { summary: { ...report([]).summary, exitCode: 0 } }));
    const html = tab(none, 'findings');
    expect(html).toContain('<p>No findings.</p>');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('class="filters"');
    expect(pageScripts(none).data['sj-findings']).toBeUndefined();
    // control: with one finding the block is there
    expect(typeof pageScripts(renderHtml(report([finding()]))).data['sj-findings']).toBe('string');
  });

  it('the head marks the four sortable columns', () => {
    const html = findingsOf(report([finding()]));
    expect([...html.matchAll(/<th scope="col" data-sort="([a-z]+)">/g)].map((m) => m[1])).toEqual(['flag', 'route', 'width', 'check']);
    expect(html).toContain('<th scope="col" data-sort="flag">Flag</th><th scope="col" data-sort="route">Route</th><th scope="col" data-sort="width">Width</th><th scope="col" data-sort="check">Check and rule</th><th scope="col">Message</th><th scope="col">Evidence</th>');
  });

  it('keeps the old caption, and rows carry no attribute but their id', () => {
    const html = findingsOf(report([finding()]));
    expect(html).toContain('<table><caption>1 findings in 1 row, gating first (a defect that repeats on several routes is one row; report.json lists every finding)</caption>');
    expect(html.match(/<tr[^>]*>/g)).toEqual(['<tr>', '<tr id="finding-abc123def456">']);
  });

  it('hides no row in the markup: suppressed rows are visible without the script', () => {
    const html = findingsOf(report([finding({ gating: false, status: 'suppressed', suppression: REASON })]));
    expect(rowOf(html, 'abc123def456')).not.toContain('hidden');
  });
});

describe('the data block holds page text', () => {
  it('page text in the embedded rows cannot end the script element', () => {
    const separator = String.fromCharCode(0x2028);
    const hostile = finding({ message: '</script><script>alert(1)</script>', route: '/<!--x', url: `http://localhost:3100/a${separator}b` });
    const { data, rest } = pageScripts(renderHtml(report([hostile])));
    expect(data['sj-findings']).not.toMatch(new RegExp(`[<>${separator}]`));
    expect(JSON.parse(data['sj-findings']!)[0].routes).toEqual(['/<!--x']);
    expect(rest).not.toContain('<script>alert(1)');
    expect(rest).toContain('&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('a hostile route is only text in the route option', () => {
    const html = findingsOf(report([finding({ route: '/"><img src=x onerror=alert(1)>' })]));
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('the size of the Findings tab', () => {
  it('of a 300-route crawl stays within its share', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'findings')).toBeLessThan(TAB_BUDGET_KB.findings);
    expect(html.match(/<tr id="finding-/g)).toHaveLength(200); // control: every row is there
  });
});
