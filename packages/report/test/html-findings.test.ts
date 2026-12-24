import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { buildCtx, type PageCtx } from '../src/html/context';
import { COPY, titleOf, whatToDo } from '../src/html/copy';
import { findingItem, findingRows, urlList, type FindingRow } from '../src/html/tab-findings';
import { groupFindings, type FindingGroup } from '../src/groups';
import { dataValues, finding, pageScripts, report, tab, textOf } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const GROUP = 'g'.repeat(64);
const REASON = { pattern: '.legal', reason: 'accepted by the design team' };
const THREE_WIDTHS = [375, 768, 1440];

const findingsOf = (r: Report): string => tab(renderHtml(r), 'findings');
const ctxOf = (r: Report): PageCtx => buildCtx(r, {});
/** The one group of a single finding: what `findingItem` renders. */
const rowOf = (f: Finding): FindingGroup => groupFindings([f])[0]!;
/** A run of `widths`: one page pass at each. */
const runAt = (widths: readonly number[], screenshots: Record<number, string> = {}): Partial<Report> => ({
  pages: widths.map((viewport): PageResult => ({
    route: '/products', url: 'http://localhost:3100/products', viewport, kind: 'page', status: 200, durationMs: 900,
    metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 }, screenshot: screenshots[viewport] ?? `screenshots/p@${viewport}.png`,
  })),
});
const itemOf = (f: Finding, over: Partial<Report> = runAt(THREE_WIDTHS)): string => findingItem(ctxOf(report([f], over)), rowOf(f));
const sameDefect = (over: Partial<Finding>): Finding => finding({ groupKey: GROUP, ...over });
const advisory = (over: Partial<Finding> = {}): Finding => finding({ gating: false, severity: 'low', ...over });
/** An axe finding of impact "moderate": medium and not gating, so Should fix. */
const a11yFinding = (details: Record<string, unknown> = {}, over: Partial<Finding> = {}): Finding =>
  finding({
    source: 'a11y', gating: false, severity: 'medium', selector: 'img.hero',
    details: { ruleId: 'image-alt', impact: 'moderate', help: 'Images must have alternate text', helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/image-alt', html: '<img class="hero" src="a.png">', ...details },
    ...over,
  });
/** A finding of 0.2: a page that was not checked, with no `details.kind`; its kind is only in the words the message starts with. */
const v02PageFinding = (): Finding =>
  finding({ source: 'page', gating: true, message: 'Page was redirected to the login page /login', details: undefined });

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
    expect(dataValues(html, 'finding')).toEqual(['id0000000000']);
  });

  it('a row is gating when any member gates, and suppressed only when all are', () => {
    const suppressed = sameDefect({ id: 'sup000000001', route: '/a', status: 'suppressed', gating: false, suppression: REASON });
    const fresh = sameDefect({ id: 'new000000002', route: '/b', status: 'new', gating: true });
    const mixed = findingRows(buildCtx(report([suppressed, fresh]), {}));
    expect(mixed.map((r) => [r.gate, r.sup])).toEqual([['gating', false]]);
    const advisoryRows = findingRows(buildCtx(report([suppressed, { ...fresh, gating: false }]), {}));
    expect(advisoryRows.map((r) => [r.gate, r.sup])).toEqual([['advisory', false]]);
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

describe('the Findings tab: the findings by level', () => {
  it('findings are grouped by level, in order, and each is listed once', () => {
    const html = findingsOf(report([advisory({ id: 'l' }), finding({ id: 'm', gating: true }), finding({ id: 's', gating: false, severity: 'high' })]));
    expect(dataValues(html, 'finding')).toEqual(['m', 's', 'l']);
    expect(dataValues(html, 'level-group')).toEqual(['must', 'should', 'look']);
    expect(dataValues(html, 'level')).toEqual(['must', 'must', 'should', 'should', 'look', 'look']); // the heading chip of each group, then its finding
  });

  it('inside a level the findings are grouped by category, in the order of the classifier, whatever the report order', () => {
    const layout = finding({ id: 'lay', source: 'overflow' });
    const a11y = finding({ id: 'axe', source: 'a11y', details: { ruleId: 'image-alt' } });
    const errors = finding({ id: 'con', source: 'console' });
    const html = findingsOf(report([layout, errors, a11y]));
    expect(dataValues(html, 'category-group')).toEqual(['a11y', 'layout', 'errors']);
    expect(dataValues(html, 'finding')).toEqual(['axe', 'lay', 'con']);
  });

  it('a group of the same defect on three routes is listed once', () => {
    const members = ['/a', '/b', '/c'].map((route, i) => sameDefect({ id: `m${i}`, route }));
    expect(dataValues(findingsOf(report(members)), 'finding')).toEqual(['m0']);
  });

  it('each finding carries its level and category, and the id its links point at', () => {
    const html = findingsOf(report([advisory({ id: 'p1', source: 'perf', details: { ruleId: 'large-js' } })]));
    expect(html).toMatch(/<article id="finding-p1" data-finding="p1" data-level="look" data-category="performance">/);
  });

  it('an ignored finding is in the page, marked ignored, and folded in a closed details, so with scripts off a reader opens it', () => {
    const html = findingsOf(report([finding({ id: 'sup', status: 'suppressed', suppression: REASON })]));
    expect(dataValues(html, 'level')).toContain('ignored');
    expect(dataValues(html, 'finding')).toEqual(['sup']);
    expect(html).not.toMatch(/<article[^>]* hidden/);
    expect(html).not.toMatch(/data-level-group="ignored"[^>]* hidden/);
    const fold = /<details data-fold="ignored"([^>]*)>([\s\S]*?)<\/details><\/section>/.exec(html);
    expect(fold, 'the ignored cards sit in a details of their own').not.toBeNull();
    expect(fold![1]).not.toContain('open'); // closed: with scripts off a reader opens it, and no card shows at full length before
    expect(fold![2]).toContain('data-finding="sup"');
    expect(textOf(/<summary>[\s\S]*?<\/summary>/.exec(fold![2])![0])).toBe(COPY.findings.ignoredFold(1));
  });

  it('only the ignored level is folded: the cards of the other levels are in no details of their own', () => {
    const html = findingsOf(report([finding({ id: 'm' }), advisory({ id: 'l' })]));
    expect(html).not.toContain('data-fold');
  });

  it('a card says whether its finding is new or baseline, so two Should fix cards can be told apart', () => {
    const fresh = itemOf(advisory({ id: 'n1', severity: 'high', status: 'new' }));
    const old = itemOf(advisory({ id: 'b1', severity: 'high', status: 'baseline' }));
    expect(textOf(fresh)).toContain(`${COPY.findings.status} new`);
    expect(textOf(fresh)).not.toContain('baseline');
    expect(textOf(old)).toContain(`${COPY.findings.status} baseline`);
    expect(textOf(old)).not.toContain(`${COPY.findings.status} new`);
    // the two cards differ only in the status row and the ids, which is the point
    expect(dataValues(fresh, 'level')).toEqual(dataValues(old, 'level'));
  });

  it('a group of both new and baseline members says new, as the group is a regression while one member is', () => {
    const a = sameDefect({ id: 'old000000001', route: '/a', status: 'baseline', gating: false });
    const b = sameDefect({ id: 'new000000002', route: '/b', status: 'new', gating: false });
    expect(textOf(findingItem(ctxOf(report([a, b])), groupFindings([a, b])[0]!))).toContain(`${COPY.findings.status} new`);
  });

  it('the ignored toggle counts the ignored findings and is offered only when there are some', () => {
    const some = findingsOf(report([finding({ id: 'a' }), finding({ id: 'b', status: 'suppressed', suppression: REASON })]));
    expect(some).toContain('id="f-sup"');
    expect(textOf(some)).toContain(COPY.findings.ignoredToggle(1));
    const none = findingsOf(report([finding()]));
    expect(none).not.toContain('f-sup');
    expect(textOf(none)).not.toContain('ignored');
  });

  it('the accessibility view is linked from the top of the tab, once, and only when there is an accessibility finding', () => {
    // two pictures of two components on two pages: two groups that are built alike, or of one rule on one page, would be one card
    const html = findingsOf(report([a11yFinding({}, { id: 'a1' }), a11yFinding({ html: '<img class="logo" src="b.png">' }, { id: 'a2', groupKey: 'h'.repeat(64), route: '/other' })]));
    expect(html.match(/href="#findings\?cat=a11y"/g)).toHaveLength(1);
    expect(html.indexOf('href="#findings?cat=a11y"')).toBeLessThan(html.indexOf('data-level-group'));
    expect(textOf(html)).toContain(`${COPY.a11y.title} (2)`);
    expect(findingsOf(report([finding()]))).not.toContain('cat=a11y');
  });

  it('every row of the script data has the finding it filters, by id', () => {
    const r = report([advisory({ id: 'l' }), finding({ id: 'm' }), finding({ id: 's', gating: false, severity: 'high' })]);
    const rows = JSON.parse(pageScripts(renderHtml(r)).data['sj-findings']!) as Array<{ id: string }>;
    expect(rows.map((row) => row.id).sort()).toEqual(dataValues(findingsOf(r), 'finding').sort());
  });

  it('the filter controls wait for the script, list what the findings hold and come before them', () => {
    const r = report([
      finding({ id: 'a11y00000001', source: 'a11y', severity: 'critical', route: '/b' }),
      finding({ id: 'over00000002', route: '/a', severity: 'medium' }),
      finding({ id: 'cons00000003', source: 'console', route: '/c', severity: 'high', gating: false, status: 'baseline' }),
      finding({ id: 'supp00000004', source: 'console', route: '/a', severity: 'low', gating: false, status: 'suppressed', suppression: REASON }),
    ]);
    const html = findingsOf(r);
    const optionValues = (id: string): string[] => {
      const select = new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`).exec(html)?.[1] ?? '';
      return [...select.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1] as string);
    };
    expect(html).toContain('<div class="filters" hidden>');
    expect(optionValues('f-route')).toEqual(['', '/a', '/b', '/c']);
    expect(optionValues('f-sev')).toEqual(['', 'critical', 'high', 'medium', 'low']);
    expect(optionValues('f-check')).toEqual(['', 'a11y', 'console', 'overflow']);
    expect(optionValues('f-gate')).toEqual(['', 'gating', 'advisory']);
    expect(optionValues('f-sort')).toEqual(['level', 'route', 'width', 'check']);
    for (const id of ['f-route', 'f-sev', 'f-check', 'f-gate', 'f-sort']) expect(html).toMatch(new RegExp(`<label[^>]*for="${id}"`));
    expect(html).toContain('<button type="button" id="f-clear">Clear filters</button>');
    expect(html).toContain('<p id="f-status" role="status"></p>');
    expect(html.indexOf('class="filters"')).toBeLessThan(html.indexOf('data-level-group'));
    expect(html.indexOf('data-level-group')).toBeLessThan(html.indexOf('id="sj-findings"'));
  });

  it('a report with no finding has no group, no controls and no data block', () => {
    const none = renderHtml(report([], { summary: { ...report([]).summary, exitCode: 0 } }));
    const html = tab(none, 'findings');
    expect(html).toContain('<p>No findings.</p>');
    expect(html).not.toContain('data-level-group');
    expect(html).not.toContain('class="filters"');
    expect(pageScripts(none).data['sj-findings']).toBeUndefined();
    // control: with one finding the block is there
    expect(typeof pageScripts(renderHtml(report([finding()]))).data['sj-findings']).toBe('string');
  });
});

describe('findingItem: what a finding says', () => {
  it('a finding reads title, where, why, what to do', () => {
    const html = itemOf(finding({ source: 'overflow', message: 'h1 is 412 px wide in a 375 px page' }));
    expect(dataValues(html, 'field').slice(0, 4)).toEqual(['title', 'where', 'why', 'todo']);
    expect(textOf(html)).toContain(titleOf('overflow'));
    expect(textOf(html)).toContain('h1 is 412 px wide in a 375 px page');
    expect(textOf(html)).toContain(whatToDo('overflow'));
  });

  it('the title and the sentence of a finding with a rule are the rule\'s own', () => {
    const html = itemOf(advisory({ source: 'perf', details: { ruleId: 'large-js' } }));
    expect(textOf(html)).toContain(titleOf('perf', 'large-js'));
    expect(textOf(html)).toContain(whatToDo('perf', 'large-js'));
    expect(textOf(html)).not.toContain(titleOf('perf'));
  });

  it('the stored message is shown once, so the page says it once', () => {
    const html = itemOf(finding({ message: 'unique-message-9f3' }));
    expect(html.split('unique-message-9f3')).toHaveLength(2);
  });

  it.each([
    ['one width of the three of the run', 'on phone', [375], THREE_WIDTHS],
    ['two of the three', 'on phone, desktop', [375, 1440], THREE_WIDTHS],
    ['one width of a run with other widths', 'at 375 px', [375], [375, 1440]],
    ['every width of a run with four', 'at every screen size', [320, 375, 768, 1440], [320, 375, 768, 1440]],
  ] as const)('the where of a finding at %s says "%s"', (_label, words, at, runWidths) => {
    const f = finding({ viewports: [...at] });
    expect(textOf(/<p data-field="where">[\s\S]*?<\/p>/.exec(itemOf(f, runAt(runWidths)))![0])).toContain(words);
  });

  it('the where names the route, and says how many routes a group stands on', () => {
    const members = ['/a', '/b', '/c'].map((route, i) => sameDefect({ id: `m${i}`, route }));
    const html = findingItem(ctxOf(report(members)), groupFindings(members)[0]!);
    const where = /<p data-field="where">[\s\S]*?<\/p>/.exec(html)![0];
    expect(textOf(where)).toContain('/a');
    expect(textOf(where)).toContain('seen on 3 routes');
    // control: the one-route finding says no such thing
    expect(textOf(/<p data-field="where">[\s\S]*?<\/p>/.exec(itemOf(finding()))![0])).not.toContain('routes');
  });

  it('the fold lists every route of a group with its widths and id', () => {
    const a = sameDefect({ id: 'a00000000001', route: '/a', viewports: [375, 768] });
    const b = sameDefect({ id: 'b00000000002', route: '/b', viewports: [1440] });
    const text = textOf(findingItem(ctxOf(report([a, b])), groupFindings([a, b])[0]!));
    expect(text).toContain('/a 375, 768 px, id a00000000001');
    expect(text).toContain('/b 1440 px, id b00000000002');
  });

  it('a page finding reads its kind from details, and a 0.2 finding from the words of its message', () => {
    const now = itemOf(finding({ source: 'page', details: { kind: 'redirected-to-login' } }));
    const old = itemOf(v02PageFinding());
    expect(textOf(now)).toContain(titleOf('page', 'redirected-to-login'));
    expect(textOf(old)).toContain(titleOf('page', 'redirected-to-login'));
    expect(textOf(old)).toContain(whatToDo('page', 'redirected-to-login'));
    // control: a page finding with no kind to read gets the sentence of its source
    expect(textOf(itemOf(finding({ source: 'page', message: 'something else', details: undefined })))).toContain(titleOf('page'));
  });

  it('the suppression note shows on a finding that is ignored, with its reason', () => {
    const ignored = itemOf(finding({ status: 'suppressed', gating: false, suppression: REASON }));
    expect(textOf(ignored)).toContain('suppressed: accepted by the design team');
    expect(textOf(itemOf(finding()))).not.toContain('suppressed:');
  });

  it.each([
    ['a spec file', undefined, 'a spec file'],
    ['the ignore file', 'file', 'smokejumper/ignore.json'],
    ['the config', 'config', 'the config'],
  ] as const)('the note says that the suppression was written in %s', (_name, by, where) => {
    const ignored = itemOf(finding({ status: 'suppressed', gating: false, suppression: { ...REASON, ...(by ? { by } : {}) } }));
    expect(textOf(ignored)).toContain(`suppressed: accepted by the design team (written in ${where})`);
  });

  it('a group that is only partly suppressed shows no note, as its status is not suppressed', () => {
    const a = sameDefect({ id: 'sup000000001', route: '/a', status: 'suppressed', gating: false, suppression: REASON });
    const b = sameDefect({ id: 'new000000002', route: '/b', status: 'new', gating: false });
    expect(textOf(findingItem(ctxOf(report([a, b])), groupFindings([a, b])[0]!))).not.toContain('accepted by the design team');
  });
});

describe('findingItem: an accessibility finding', () => {
  it('shows impact, element, HTML and the help link, at the level of its severity', () => {
    const html = itemOf(a11yFinding());
    expect(dataValues(html, 'field')).toEqual(expect.arrayContaining(['impact', 'element', 'html', 'help']));
    expect(dataValues(html, 'level')).toEqual(['should']);
    expect(html).toContain('href="https://dequeuniversity.com/rules/axe/4.10/image-alt"');
    const text = textOf(html);
    expect(text).toContain(COPY.a11y.impact.moderate);
    expect(text).toContain('img.hero');
    expect(text).toContain('<img class="hero" src="a.png">');
    expect(text).toContain('Images must have alternate text');
    expect(text).toContain(COPY.a11y.helpLink('image-alt'));
  });

  it('a help address that is not https is text, not a link', () => {
    const html = itemOf(a11yFinding({ helpUrl: 'javascript:alert(1)' }));
    expect(html).not.toContain('href="javascript:');
    // control: the help sentence is still there, and an https address is a link
    expect(textOf(html)).toContain('Images must have alternate text');
    expect(itemOf(a11yFinding({ helpUrl: 'https://example.test/x' }))).toContain('href="https://example.test/x"');
  });

  it('an impact the page has no words for is shown as written, and a missing one is left out', () => {
    expect(textOf(itemOf(a11yFinding({ impact: 'weird' })))).toContain('weird');
    expect(dataValues(itemOf(a11yFinding({ impact: null })), 'field')).not.toContain('impact');
  });

  it('a finding of 0.2 with no help sentence still has an element and no empty help', () => {
    const html = itemOf(a11yFinding({ help: undefined, helpUrl: undefined, html: undefined, impact: undefined }));
    expect(dataValues(html, 'field')).toEqual(expect.arrayContaining(['element']));
    expect(dataValues(html, 'field')).not.toContain('help');
    expect(html).not.toMatch(/undefined|NaN|\[object/);
  });

  it('a finding of another check has none of these fields', () => {
    expect(dataValues(itemOf(finding()), 'field')).not.toEqual(expect.arrayContaining(['impact']));
  });

  it('the HTML of the element is only text', () => {
    const html = itemOf(a11yFinding({ html: '<img src=x onerror=alert(1)>' }));
    expect(html).not.toContain('<img src=x');
    expect(textOf(html)).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('findingItem: the URLs', () => {
  it('a grouped finding lists its URLs as text with a Copy control each', () => {
    const html = itemOf(finding({ urls: ['http://localhost:3100/p/001', 'http://localhost:3100/p/002'] }));
    expect(dataValues(html, 'url')).toEqual(['http://localhost:3100/p/001', 'http://localhost:3100/p/002']);
    expect(html.match(/data-copy/g)).toHaveLength(2);
    expect(html).toContain(`>${COPY.findings.copy}</button>`);
  });

  it('a finding at one URL lists it when the URL says more than the route does, so it can be copied', () => {
    const html = itemOf(finding({ route: '/p/[id]', url: 'http://localhost:3100/p/5?tab=2' }));
    expect(dataValues(html, 'url')).toEqual(['http://localhost:3100/p/5?tab=2']);
    expect(textOf(html)).toContain(COPY.findings.urls(1));
  });

  it('a finding at the plain URL of its route lists none: the route already says it', () => {
    const html = itemOf(finding({ route: '/products', url: 'http://localhost:3100/products' }));
    expect(dataValues(html, 'url')).toEqual([]);
    expect(html).not.toContain('data-copy');
    expect(textOf(html)).not.toContain('URL');
  });

  it('a hostile URL in urls is text only', () => {
    const html = itemOf(finding({ urls: ['javascript:alert(1)', '"><img src=x onerror=alert(1)>'] }));
    expect(html).not.toMatch(/href="javascript:|<img src=x/);
    expect(textOf(html)).toContain('javascript:alert(1)');
    expect(textOf(html)).toContain('"><img src=x onerror=alert(1)>');
  });

  it('the Copy controls wait for the script, which shows them', () => {
    expect(itemOf(finding({ urls: ['http://localhost:3100/p/1', 'http://localhost:3100/p/2'] }))).toContain('<button type="button" data-copy hidden>');
  });

  it('urlList holds one code and one button per URL, and nothing for no URL', () => {
    expect(urlList(['http://a/x', 'http://a/y'])).toBe(
      '<ul data-part="urls"><li><code data-url="http://a/x">http://a/x</code> <button type="button" data-copy hidden>Copy</button></li><li><code data-url="http://a/y">http://a/y</code> <button type="button" data-copy hidden>Copy</button></li></ul>',
    );
    expect(urlList([])).toBe('');
  });

  it('a group of 25 URLs lists 20 and says how many there are, a group of 20 says nothing', () => {
    const urlsOf = (n: number, from: number): string[] => Array.from({ length: n }, (_, i) => `http://localhost:3100/p/${String(from + i).padStart(3, '0')}`);
    // two routes' findings, each with its own 20 (the report keeps 20 per finding), 10 shared in neither: 25 distinct in the group
    const a = sameDefect({ id: 'a00000000001', route: '/a', urls: urlsOf(20, 0) });
    const b = sameDefect({ id: 'b00000000002', route: '/b', urls: urlsOf(20, 5) });
    const many = findingItem(ctxOf(report([a, b])), groupFindings([a, b])[0]!);
    expect(dataValues(many, 'url')).toEqual(urlsOf(20, 0));
    expect(textOf(many)).toContain(COPY.findings.urlsMore(25));
    const exactly = itemOf(sameDefect({ urls: urlsOf(20, 0) }));
    expect(dataValues(exactly, 'url')).toHaveLength(20);
    expect(textOf(exactly)).not.toContain('Showing 20 of');
  });

  it('the where says on how many URLs a route stands, only when that is more than its routes', () => {
    const where = (f: Finding): string => textOf(/<p data-field="where">[\s\S]*?<\/p>/.exec(itemOf(f))![0]);
    expect(where(finding({ urls: ['http://x/1', 'http://x/2', 'http://x/3'] }))).toContain(COPY.findings.onUrls(3));
    expect(where(finding())).not.toContain('URL');
  });
});

describe('findingItem: the evidence', () => {
  it('the screenshot of a finding is the one at its own smallest width, though the first width it lists is another', () => {
    const f = finding({ viewports: [1440, 375], evidence: { screenshot: 'screenshots/own@1440.png' } });
    const html = itemOf(f, runAt(THREE_WIDTHS, { 375: 'screenshots/a@375.png', 1440: 'screenshots/a@1440.png' }));
    expect(html).toContain('screenshots/a@375.png');
    expect(html).not.toContain('screenshots/own@1440.png');
    // the page at its other size is offered folded (D410), the narrowest one is first and in the link
    expect(html.indexOf('screenshots/a@375.png')).toBeLessThan(html.indexOf('screenshots/a@1440.png'));
    expect(html).toContain('<summary>Show the picture at 1440 px</summary>');
  });

  it('with no page pass at that width the screenshot the finding itself names is shown', () => {
    const f = finding({ viewports: [375], evidence: { screenshot: 'screenshots/own@375.png' } });
    expect(itemOf(f, { pages: [] })).toContain('screenshots/own@375.png');
  });

  it('the full page of the same pass is linked', () => {
    const base = runAt(THREE_WIDTHS);
    const withFull = { pages: base.pages!.map((p) => ({ ...p, screenshotFull: `screenshots/full@${p.viewport}.png` })) };
    const html = itemOf(finding({ viewports: [375] }), withFull);
    expect(html).toContain('<a href="screenshots/full@375.png">full page</a>');
    expect(itemOf(finding({ viewports: [375] }))).not.toContain('full page');
  });

  it('the trace, the request log and the spec line come through isRunPath', () => {
    const html = itemOf(finding({ evidence: { screenshot: '../x.png', trace: '/abs.zip', requestLog: 'http://h/r.json', specFile: 'smokejumper/specs/p.md', specLine: 2 } }), { pages: [] });
    expect(html).not.toMatch(/href="(\.\.|\/|http)/);
    expect(textOf(html)).toContain('smokejumper/specs/p.md:2');
    // control: plain paths of the run are links
    expect(itemOf(finding())).toContain('href="traces/products@375.zip"');
  });

  describe('the preview', () => {
    it.each(['../x.png', '/abs.png', 'javascript:alert(1)', 'http://h/x.png', 'data:image/png;base64,AAAA'])('is not offered for the screenshot %s', (path) => {
      const html = itemOf(finding({ evidence: { screenshot: path } }), { pages: [] });
      expect(html).not.toContain('<details class="shot">');
      expect(html).not.toContain('<img');
    });

    it('is offered for a screenshot inside the run, lazy and relative, folded, and says that nothing is marked', () => {
      const html = itemOf(finding({ source: 'console', evidence: { screenshot: 'screenshots/a b@375.png' } }), { pages: [] });
      expect(html).toContain('<details class="shot"><summary>Show the picture</summary><figure><a href="screenshots/a%20b@375.png"><img loading="lazy" alt="Screenshot of /products at 375 px" src="screenshots/a%20b@375.png"></a><figcaption>Taken at 375 px. Nothing is marked on this picture.</figcaption></figure></details>');
    });
  });

  describe('the picture with marks (D410)', () => {
    const marked = (over: Partial<Finding>, pictures: NonNullable<Finding['evidence']['pictures']>): Finding =>
      finding({ evidence: { screenshot: pictures[0]?.path ?? 'screenshots/x.png', pictures }, ...over });
    const at = (viewport: number, over: { box?: boolean; edge?: number } = {}) => ({ path: `screenshots/own@${viewport}.png`, viewport, box: true, ...over });
    const captions = (html: string): string[] => [...html.matchAll(/<figcaption>([\s\S]*?)<\/figcaption>/g)].map((m) => textOf(m[1]!));
    const open = (html: string): string => html.replace(/<details class="shot">[\s\S]*?<\/details>/g, '');

    it('a layout finding shows its own picture without a click, and not the screenshot of the page', () => {
      const html = itemOf(marked({ viewports: [375] }, [at(375, { edge: 375 })]));
      expect(open(html)).toContain('<img loading="lazy" alt="/products at 375 px: a box round the element and a dashed line at the right edge of the screen" src="screenshots/own@375.png">');
      expect(html).not.toContain('<img loading="lazy" alt="Screenshot');
      expect(captions(html)).toEqual(['The box marks the element. The dashed line is the right edge of the 375 px screen.']);
    });

    it('another finding keeps its picture folded under "Show the picture"', () => {
      const html = itemOf(marked({ source: 'a11y', details: { ruleId: 'r' } }, [at(375)]));
      expect(open(html)).not.toContain('<img');
      expect(html).toContain('<details class="shot"><summary>Show the picture</summary><figure><a href="screenshots/own@375.png">');
      expect(captions(html)).toEqual(['The box marks the element. Screen width: 375 px.']);
    });

    it.each([
      ['a box and the line', at(375, { edge: 375 }), 'The box marks the element. The dashed line is the right edge of the 375 px screen.'],
      ['only the line', at(375, { box: false, edge: 375 }), 'The dashed line is the right edge of the 375 px screen.'],
      ['only a box', at(1440), 'The box marks the element. Screen width: 1440 px.'],
    ])('the caption of a picture with %s says what is on it', (_name, picture, caption) => {
      expect(captions(itemOf(marked({}, [picture])))).toEqual([caption]);
    });

    it('several widths show the narrowest, with each of the others one click away', () => {
      const html = itemOf(marked({ viewports: THREE_WIDTHS }, [at(375, { edge: 375 }), at(768), at(1440)]));
      expect(open(html)).toContain('screenshots/own@375.png');
      expect(open(html)).not.toContain('screenshots/own@768.png');
      expect([...html.matchAll(/<details class="shot"><summary>([^<]*)<\/summary>/g)].map((m) => m[1])).toEqual(['Show the picture at 768 px', 'Show the picture at 1440 px']);
    });

    it('a path that is not well-formed text is neither shown nor linked, and the screenshot of the page stands in', () => {
      // half of a surrogate pair: a hand-edited report.json can hold it, and it cannot be written into a link
      const broken = 'screenshots/\ud800.png';
      const html = itemOf(finding({ viewports: [375], evidence: { screenshot: broken, trace: broken, requestLog: broken, pictures: [{ ...at(375), path: broken }] } }));
      expect(html).not.toMatch(/(href|src)="[^"]*\ud800/);
      expect(captions(html)).toEqual(['Taken at 375 px. Nothing is marked on this picture.']);
    });

    it('a page screenshot path that is not well-formed text does not stop the whole report from rendering', () => {
      const base = report([finding()]);
      const broken = 'screenshots/\ud800.png';
      const html = renderHtml({ ...base, pages: base.pages.map((p) => ({ ...p, screenshot: broken, screenshotFull: broken })) });
      expect(html).not.toMatch(/(href|src)="[^"]*\ud800/);
    });

    it('a picture path that leaves the run is neither shown nor linked, and the screenshot of the page stands in', () => {
      const html = itemOf(finding({ viewports: [375], evidence: { pictures: [at(375), at(768)].map((p) => ({ ...p, path: `../${p.path}` })) } }));
      expect(html).not.toContain('own@');
      expect(captions(html)).toEqual(['Taken at 375 px. Nothing is marked on this picture.']);
    });

    it('a picture of a hand-edited report cannot add markup or a number that is none', () => {
      const bad = { path: 'screenshots/"><script>x</script>.png', viewport: '375"><b>' as unknown as number, box: true, edge: Number.NaN };
      // the same path with a good width, so that the path and the line's width are really on the page
      const html = itemOf(finding({ viewports: [375], evidence: { pictures: [bad, { ...bad, viewport: 768 }] } }));
      expect(captions(html)).toEqual(['The box marks the element. Screen width: 768 px.']);
      expect(html).not.toMatch(/<script>|<b>375|NaN/);
    });

    it('a finding with no marked picture that was seen at two sizes offers the page of each, folded and sized, so that the size filter can put its size first', () => {
      const html = itemOf(finding({ source: 'console', viewports: [375, 1728] }), runAt([375, 1728]));
      expect([...html.matchAll(/<figure data-w="(\d+)"><a href="([^"]*)"/g)].map((m) => [m[1], m[2]])).toEqual([['375', 'screenshots/p@375.png'], ['1728', 'screenshots/p@1728.png']]);
      expect([...html.matchAll(/<details class="shot"><summary>([^<]*)<\/summary>/g)].map((m) => m[1])).toEqual(['Show the picture', 'Show the picture at 1728 px']);
    });

    it('a finding with no marked picture that was seen at one size has no size mark on its picture, as before', () => {
      expect(itemOf(finding({ viewports: [375] }), runAt([375]))).not.toContain('data-w=');
    });

    it('a layout finding with no marked picture, as in an older report, shows the page open and claims no box', () => {
      const html = itemOf(finding({ viewports: [375] }));
      expect(open(html)).toContain('screenshots/p@375.png');
      expect(captions(html)).toEqual(['Taken at 375 px. Nothing is marked on this picture.']);
    });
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
    expect(html.match(/ data-finding="/g)).toHaveLength(200); // control: every group is there
  });
});
