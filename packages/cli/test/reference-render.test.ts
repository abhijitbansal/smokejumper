import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { countRun, findSecrets, fixCounts, ReportSchema, type Report } from '@smokejumper/core';
import { COPY, levelOf, renderHtml, TAG_CONTROL_PATTERN, type Level } from '@smokejumper/report';
import { TAG_PATTERN } from '@smokejumper/spec';
import { dataValues, panelHints, tab, textOf } from '../../report/test/helpers';
import {
  REFERENCE_APP,
  REFERENCE_DIR,
  REFERENCE_GIT,
  REFERENCE_NAMES,
  REFERENCE_RUN_ID,
  referenceReport,
  V02_RUN_ID,
  withUnreadDirty,
} from './reference-fixture';

/** The eight tabs, in order; each is also the id of its section. (The renderer's `TAB_IDS` is not exported by the package.) */
const TAB_IDS = ['overview', 'findings', 'compare', 'routes', 'performance', 'network', 'anomalies', 'review'] as const;

/** The page's one `<link>`: its own icon, a `data:` URL (D319). */
const ICON_LINK = /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,[^"]*">/;
// a placeholder standing alone as a cell's or an attribute's whole value; a console message may hold the word
const PLACEHOLDER = />\s*(undefined|NaN|null)\s*<|="(undefined|NaN)"|\[object Object\]/;

describe.each(REFERENCE_NAMES)('reference report %s', (name) => {
  const { report, extras } = referenceReport(name);
  const html = renderHtml(report, extras);

  it('has no key the report schema does not know', () => {
    // the schema strips unknown keys, so a round trip that changes nothing proves there were none
    expect(ReportSchema.parse(report)).toEqual(report);
  });
  it('renders the same bytes twice', () => expect(renderHtml(report, extras)).toBe(html));
  it('every reference report renders every tab without placeholder text', () => {
    for (const id of TAB_IDS) expect(html).toContain(`<section id="${id}" class="tab"`);
    expect(html).not.toMatch(PLACEHOLDER);
  });
  it('no reference report gives the page an element or link it did not write', () => {
    // the page's own icon is a data: link; it is taken out first, and the control shows the pattern would have caught it
    const page = html.replace(ICON_LINK, '');
    expect(html).toMatch(/href="data:/);
    expect(page).not.toMatch(/<script>alert|(href|src)="(javascript|data):|<img[^>]*src="data:/i);
  });
  it('every panel has a hint right under its heading', () => {
    // counted per panel: the verdict block of Performance writes a hint of its own outside any panel, so a count of every hint would be one too many
    const { panels, hinted } = panelHints(html);
    expect(panels).toBeGreaterThan(5);
    expect(hinted).toBe(panels);
  });
  it('is written to SJ_RENDER_DIR when the variable is set', () => {
    const dir = process.env.SJ_RENDER_DIR;
    if (dir === undefined || dir === '') return;
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, 'report.html'), html);
  });
});

it.each([
  ['in run', (run: Report['run']) => ({ ...run, madeUp: 1 })],
  ['inside run.git', (run: Report['run']) => ({ ...run, git: { ...run.git, madeUp: 1 } })], // buggy-shop holds REFERENCE_GIT
  ['inside run.app', (run: Report['run']) => ({ ...run, app: { ...run.app, madeUp: 1 } })],
] as const)('the schema check catches a key the schema does not know %s (control)', (_where, change) => {
  const { report } = referenceReport('buggy-shop');
  const withExtra = { ...report, run: change(report.run) };
  // stripped (the parsed value differs) or refused (no parsed value): either way the round trip of the test above would fail.
  // The same report without the made-up key passes that round trip, so this is not false for another reason.
  const parsed = ReportSchema.safeParse(withExtra);
  expect(parsed.success ? parsed.data : null).not.toEqual(withExtra);
});
it('the catch-all report has one route, 60 URLs, 2 widths, and a finding grouped over several URLs', () => {
  const { report } = referenceReport('catch-all');
  expect(countRun(report)).toMatchObject({ routes: 1, urls: 60, widths: [375, 1440], pageChecks: 120 });
  expect(report.findings.some((f) => (f.urls?.length ?? 0) >= 3)).toBe(true);
  expect(report.review?.coverage?.offered[0]?.urls.length).toBeGreaterThan(1);
  expect(report.pages.every((p) => p.screenshot === undefined)).toBe(true);
});
it('the 4-width report has 4 widths, a recorded reason and no review', () => {
  const { report } = referenceReport('catch-all-4-widths');
  expect(countRun(report).widths).toEqual([320, 375, 768, 1440]);
  expect(report.review).toBeUndefined();
  expect(report.reviewStatus?.reason).toBe('unattended');
});
it('the 0.2 report has none of the 0.3 fields', () => {
  const { report } = referenceReport('v02');
  expect(report.run).not.toHaveProperty('safety');
  expect(report).not.toHaveProperty('analysisStats');
  expect(report.findings.every((f) => f.urls === undefined)).toBe(true);
});
it('the pass report passes and still holds the leaked secret', () => {
  const { report } = referenceReport('buggy-shop-pass');
  expect(report.summary.exitCode).toBe(0);
  expect(report.findings.filter((f) => f.details?.ruleId === 'secret-in-page')).toHaveLength(1);
});
it.each(['buggy-shop.report.json', 'buggy-shop.extras.json', 'buggy-shop-pass.report.json', 'v02.report.json'])(
  'the committed file %s holds no secret shape and no home folder',
  (file) => {
    const text = readFileSync(join(REFERENCE_DIR, file), 'utf8');
    expect(findSecrets(text)).toEqual([]);
    expect(text).not.toMatch(/\/Users\/|\/home\/|[A-Z]:\\\\Users\\\\/);
  },
);
it('the secret-shape check finds a planted shape (control)', () => {
  const planted = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join(''); // built from parts at run time (D283)
  expect(findSecrets(`"key": "${planted}"`).length).toBeGreaterThan(0);
});

// the spec fields (p5)
it('the buggy-shop extras carry every case of the spec fields', () => {
  const { report, extras } = referenceReport('buggy-shop');
  const facts = extras.specs ?? [];
  const high = facts.filter((f) => f.criticality === 'high');
  // two: /checkout, with every field, and /slow, the page that did not load, which stands first in the fix list
  expect(high.map((f) => f.route)).toEqual(['/checkout', '/slow']);
  expect(high[0]).toMatchObject({ tags: ['checkout', 'payments'], reviewed: { at: '2026-06-01', model: 'reference-model' } });
  expect(report.findings.some((f) => f.gating && f.route === high[0]!.route)).toBe(true); // the first screen shows its chip (Task 10)
  expect(facts.filter((f) => f.criticality === 'low')).toHaveLength(1);
  expect(facts.filter((f) => f.summary !== undefined)).toHaveLength(2);
  expect(facts.filter((f) => f.reviewed !== undefined)).toHaveLength(2);
  expect(facts.some((f) => f.criticality === undefined && f.tags === undefined && f.summary === undefined && f.reviewed === undefined)).toBe(true);
});
it('the catch-all extras hold spec fields at their limits, with markup in the free text', () => {
  const fact = referenceReport('catch-all').extras.specs![0]!;
  expect(fact.tags).toHaveLength(10);
  expect(fact.summary).toHaveLength(1000);
  expect(fact.summary!.startsWith('<img src=x onerror=alert(1)>')).toBe(true);
  // p5's SpecReviewed has `model` and `harness`; the page shows one of them (Task 12). Both hold the text the page-wide test looks for
  // (`<script>alert`), built from parts as the other hostile strings are, so a page that prints either one unescaped fails that test.
  const hostile = ['<script>', 'alert(1)', '</script>'].join('');
  expect(fact.reviewed!.model).toContain(hostile);
  expect(fact.reviewed!.harness).toContain(hostile);
});

// the Routes tab (Task 12)
it('the report\'s copy of the tag pattern is the tag pattern of the spec package', () => {
  expect(TAG_CONTROL_PATTERN.source).toBe(TAG_PATTERN.source); // `report` cannot import `spec` (D14), so it holds a copy; this is the one place both are imported
  expect(TAG_CONTROL_PATTERN.flags).toBe(TAG_PATTERN.flags);
});
it.each([['catch-all', [375, 1440]], ['catch-all-4-widths', [320, 375, 768, 1440]]] as const)(
  'a route row has one width mark per width of the run (%s)', (name, widths) => {
    const { report, extras } = referenceReport(name);
    const routes = tab(renderHtml(report, extras), 'routes');
    expect(dataValues(routes, 'width-mark')).toEqual(widths.map(String));
    expect(textOf(routes)).not.toMatch(/phone|tablet|desktop/i);
    expect(textOf(routes)).toContain('60 URLs');
  },
);
it('the Routes tab of catch-all shows the summary of its spec as text, cut, and the tags that match as filter controls', () => {
  const { report, extras } = referenceReport('catch-all');
  const routes = tab(renderHtml(report, extras), 'routes');
  expect(routes).not.toContain('<img src=x'); // the summary starts with this markup (Task 7)
  expect(textOf(routes)).toContain('<img src=x onerror=alert(1)>'); // control: it is on the page, as text
  expect(dataValues(routes, 'tag')).toHaveLength(10);
  expect(dataValues(routes, 'criticality')).toEqual(['high']);
});
it('the Routes tab of buggy-shop orders the high-criticality route first among its state and carries its tags', () => {
  const { report, extras } = referenceReport('buggy-shop');
  const routes = tab(renderHtml(report, extras), 'routes');
  const high = (extras.specs ?? []).find((f) => f.criticality === 'high')!;
  const rows = dataValues(routes, 'route-row');
  const states = dataValues(routes, 'route-state');
  expect(rows[states.indexOf('problem')]).toBe(high.route); // it has a Must fix finding (the first screen shows its chip)
  expect(dataValues(routes, 'tag')).toEqual(expect.arrayContaining(['checkout', 'payments']));
});

// no computer or user name in a committed file
const ID_SHAPED = /\b\d{8}-\d{6}-(?:[a-z0-9-]+-)?[0-9a-f]{4}\b/g;
it.each([
  ['buggy-shop.report.json', [REFERENCE_RUN_ID]],
  ['buggy-shop.extras.json', []], // the extras hold request counts, spec facts and limits: no run id
  ['buggy-shop-pass.report.json', [REFERENCE_RUN_ID]],
  ['v02.report.json', [V02_RUN_ID]],
] as const)('the committed file %s names only its pinned run id', (file, ids) => {
  const text = readFileSync(join(REFERENCE_DIR, file), 'utf8');
  expect([...new Set(text.match(ID_SHAPED) ?? [])].sort()).toEqual([...ids].sort());
});
it('the id pattern finds an id with a computer name and one without (control)', () => {
  expect('run 20261219-221500-build-box-7-a1b2 and 20261213-101500-c3d4'.match(ID_SHAPED)).toEqual(['20261219-221500-build-box-7-a1b2', '20261213-101500-c3d4']);
});
it('the committed extras hold no previous run', () => {
  expect(JSON.parse(readFileSync(join(REFERENCE_DIR, 'buggy-shop.extras.json'), 'utf8'))).not.toHaveProperty('previous');
});

// the change since the previous run (D337): the references the close-out looks at hold the section
it.each([
  ['buggy-shop', ['/checkout@375', '/cart@1440']],
  ['catch-all', [`/p/${['<img src=x ', 'onerror=alert(1)>'].join('')}@375`, '/p/007@1440']],
] as const)('the %s reference has its two worse pages on the Performance tab', (name, rows) => {
  const { report, extras } = referenceReport(name);
  const html = tab(renderHtml(report, extras), 'performance');
  expect(dataValues(html, 'part')).toContain('perf-previous');
  // each value is as the page wrote it: `&lt;` for the markup of the catch-all path
  expect(dataValues(html, 'previous-page').map((v) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>'))).toEqual([...rows]);
  expect(html).not.toContain('<img src=x');
});
it('the buggy-shop-pass reference says there is no earlier run', () => {
  const { report, extras } = referenceReport('buggy-shop-pass');
  const html = tab(renderHtml(report, extras), 'performance');
  expect(dataValues(html, 'part')).toContain('perf-previous-none');
  expect(textOf(html)).toContain(COPY.performance.previousNone['no-earlier-run']);
});

// the run's provenance (p6): pinned values, never those of the computer that made the files
it.each(['buggy-shop.report.json', 'buggy-shop-pass.report.json'])('the committed file %s holds the pinned commit, branch and app version', (file) => {
  const run = JSON.parse(readFileSync(join(REFERENCE_DIR, file), 'utf8')).run;
  expect(run.git).toEqual(REFERENCE_GIT);
  expect(run.app).toEqual(REFERENCE_APP);
  expect(run).not.toHaveProperty('gitReason'); // a fresh run made under GIT_CEILING_DIRECTORIES wrote 'not-a-repo': it is deleted with the copy
});
it('the 0.2 file has no git and no app key', () => {
  const run = JSON.parse(readFileSync(join(REFERENCE_DIR, 'v02.report.json'), 'utf8')).run;
  expect(run).not.toHaveProperty('git');
  expect(run).not.toHaveProperty('gitReason');
  expect(run).not.toHaveProperty('app');
});
it('every committed report of the reference folder has no git facts, an unknown tree, or the pinned ones', () => {
  // the parsed value, not a scan of the text for 40 hex characters: the source uses sha1 in places, so another value of that shape may be in a report
  for (const file of readdirSync(REFERENCE_DIR).filter((f) => f.endsWith('.report.json'))) {
    const run = JSON.parse(readFileSync(join(REFERENCE_DIR, file), 'utf8')).run;
    if (run.git === undefined || run.git === null) continue;
    expect(run.git, file).toEqual(REFERENCE_GIT);
  }
});
it('a report with another commit would fail that rule (control)', () => {
  expect({ ...REFERENCE_GIT, commit: 'ab'.repeat(20) }).not.toEqual(REFERENCE_GIT);
});
it('the catch-all reports hold the unknown-git case, the AI-read version and a hostile branch name', () => {
  expect(referenceReport('catch-all').report.run).toMatchObject({ git: null, gitReason: 'not-a-repo', app: { version: '2.14.0', source: 'ai' } });
  const clean = referenceReport('catch-all-4-widths').report.run;
  expect(clean.git).toEqual({ commit: REFERENCE_GIT.commit, branch: ['<img src=x ', 'onerror=1>'].join(''), dirty: false, changedFiles: 0 });
  expect(clean).not.toHaveProperty('gitReason');
  expect(clean).not.toHaveProperty('app');
});

// a commit whose uncommitted changes were not read (p6 round 2)
describe('the report whose uncommitted changes were not read', () => {
  const { report: base, extras } = referenceReport('buggy-shop-pass');
  const unread = withUnreadDirty(base);
  it('holds the pinned commit, dirty null, changedFiles null and the reason timeout, and changes no other key', () => {
    expect(unread.run.git).toEqual({ commit: '0123456789abcdef0123456789abcdef01234567', branch: 'main', dirty: null, changedFiles: null });
    expect(unread.run.gitReason).toBe('timeout');
    expect({ ...unread, run: { ...unread.run, git: REFERENCE_GIT, gitReason: undefined } }).toEqual(base);
    expect(base.run.git).toEqual(REFERENCE_GIT); // the reference report it was built from is not changed
  });
  it('has no key the report schema does not know', () => expect(ReportSchema.parse(unread)).toEqual(unread));
  it('renders every tab without placeholder text', () => {
    const html = renderHtml(unread, extras);
    for (const id of TAB_IDS) expect(html).toContain(`<section id="${id}" class="tab"`);
    expect(html).not.toMatch(PLACEHOLDER);
  });
});

// the facts of "How this run was set up" (Task 10, v0.4): which provenance facts each reference report shows
const PROVENANCE = ['commit', 'branch', 'dirty', 'git-unknown', 'app-version'];
it.each([
  ['buggy-shop', ['commit', 'app-version']], // the branch is in the commit fact, and the dirty sentence under the expander (v0.4)
  ['buggy-shop-pass', ['commit', 'app-version']],
  ['v02', []],
  ['catch-all', ['git-unknown', 'app-version']],
  ['catch-all-4-widths', ['commit']], // a clean tree with a hostile branch name, no app version
] as const)('the run facts of the reference report %s hold exactly the provenance facts %j', (name, want) => {
  const { report, extras } = referenceReport(name);
  const overview = tab(renderHtml(report, extras), 'overview'); // `data-fact` stands only inside that block, so the tab is enough
  expect(dataValues(overview, 'fact').filter((f) => PROVENANCE.includes(f))).toEqual(want);
  // the mark of a dirty tree: buggy-shop and buggy-shop-pass only
  expect(dataValues(overview, 'part').includes('dirty')).toBe(name === 'buggy-shop' || name === 'buggy-shop-pass');
});
it('the reference report whose uncommitted changes were not read has the commit fact, the "not checked" sentence under the expander and no mark', () => {
  const { report: base, extras } = referenceReport('buggy-shop-pass');
  const html = renderHtml(withUnreadDirty(base), extras);
  const overview = tab(html, 'overview');
  expect(dataValues(overview, 'fact').filter((f) => PROVENANCE.includes(f))).toEqual(['commit', 'app-version']);
  expect(textOf(overview.slice(overview.indexOf('<details class="rs-all"'), overview.indexOf('<div class="rs-print"')))).toContain(COPY.run.dirtyUnknown('timeout'));
  expect(dataValues(overview, 'part')).not.toContain('dirty');
  expect(dataValues(overview, 'level')).not.toContain('must'); // still a green run: nothing reads Must fix
  expect(dataValues(tab(renderHtml(base, extras), 'overview'), 'part')).toContain('dirty'); // control: the report it was built from is dirty and has the mark
});
it('the first fix of the buggy-shop report carries the high-criticality chip', () => {
  const { report, extras } = referenceReport('buggy-shop');
  const overview = tab(renderHtml(report, extras), 'overview');
  const first = overview.slice(overview.indexOf('data-fix='), overview.indexOf('data-fix=', overview.indexOf('data-fix=') + 1));
  expect(first).toContain('data-criticality="high"');
  expect(overview.slice(overview.indexOf('data-fix=') + 1)).toContain('data-fix='); // control: the slice ends at the second fix, so it is not the whole page
});

// the terminal's box (fixCounts of core, p6 Task 11) and the page (levelOf) count alike
const countOf = (report: Report, level: Level): number => report.findings.filter((f) => levelOf(f) === level).length;
it.each(REFERENCE_NAMES)('fixCounts and levelOf count the same Must fix and Should fix findings in %s', (name) => {
  const { report } = referenceReport(name);
  expect(fixCounts(report)).toEqual({ mustFix: countOf(report, 'must'), shouldFix: countOf(report, 'should') });
});
it('the buggy-shop report gives that test something to count (control)', () => {
  const { report } = referenceReport('buggy-shop');
  expect(countOf(report, 'must')).toBeGreaterThan(0);
  expect(countOf(report, 'should')).toBeGreaterThan(0);
});
it('a suppressed finding that gates is Ignored on the page and counts in neither number of the box', () => {
  // no reference report need hold such a finding, so one is made from the first gating finding of buggy-shop
  const { report } = referenceReport('buggy-shop');
  const gating = report.findings.find((f) => f.gating && f.status !== 'suppressed')!;
  const one = { ...report, findings: [gating] };
  const suppressed = { ...report, findings: [{ ...gating, status: 'suppressed' as const }] };
  expect([levelOf(one.findings[0]!), fixCounts(one)]).toEqual(['must', { mustFix: 1, shouldFix: 0 }]); // control: the same finding, not suppressed
  expect([levelOf(suppressed.findings[0]!), fixCounts(suppressed)]).toEqual(['ignored', { mustFix: 0, shouldFix: 0 }]);
});
