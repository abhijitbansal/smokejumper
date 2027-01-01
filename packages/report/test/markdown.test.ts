import { describe, expect, it } from 'vitest';
import { type Report } from '@smokejumper/core';
import { COMMENT_MARKER } from '../src/github';
import { renderHtml } from '../src/index';
import { renderMarkdown } from '../src/markdown';
import { finding, report, tab, textOf } from './helpers';
import { TRUNCATED, make, flow, judgment, impact, findingRows } from './markdown-shared';

/** A failing run of changed files, with a failed flow, a failed judgment, the impact, a new route and a warning. */
function failingChangedRun(): Report {
  const image = make(1, {
    source: 'failed-requests',
    route: '/products/[id]',
    viewports: [375, 1440],
    message: 'GET /images/missing-product.png answered 404',
    request: { method: 'GET', url: 'http://localhost:3100/images/missing-product.png', status: 404 },
  });
  delete image.selector;
  const label = make(2, { source: 'a11y', severity: 'medium', gating: false, route: '/checkout', message: 'Form elements must have labels', selector: '#email' });
  const known = make(3, { status: 'baseline', gating: false });
  const base = report([image, label, known]);
  const r: Report = {
    ...base,
    run: { ...base.run, mode: 'run', changed: { base: 'origin/main' } },
    summary: { ...base.summary, pages: 6, baseline: 1, flows: { passed: 1, healed: 0, failed: 1, skipped: 0 }, judgments: { pass: 0, fail: 1, unsure: 0, skipped: 0 }, modelCalls: 2, costUsd: 0.0042 },
    flows: [
      flow({ status: 'failed', steps: [{ index: 0, text: 'Fill Email with a@b.co', status: 'passed', resolvedBy: 'rules' }, { index: 1, text: 'Click Place order', status: 'failed', error: 'no element matches' }] }),
      flow({ route: '/deals', flowId: 'apply-coupon' }),
    ],
    judgments: [judgment({ invariant: 'Order total equals sum of line items plus shipping', verdict: 'fail', reason: 'Shipping is missing from the total' })],
    impact: impact({
      affected: ['checkout', 'products-id'],
      reason: { checkout: ['app/checkout/page.tsx'], 'products-id': ['components/ProductImage.tsx'] },
      changedFiles: [
        { path: 'app/checkout/page.tsx', status: 'M' },
        { path: 'components/ProductImage.tsx', status: 'M' },
        { path: 'README.md', status: 'M' },
      ],
      ignoredFiles: ['README.md'],
      newRoutes: ['/promo'],
    }),
    newRoutes: ['/promo'],
    warnings: ['/blog@375: network did not go idle within 5000 ms'],
  };
  return r;
}

/** The comment of `failingChangedRun()`, with the link to the run `https://github.com/octo/shop/actions/runs/42`. */
const FAILING_CHANGED_COMMENT = [
  '<!-- smokejumper:report -->',
  '## smokejumper: FAIL',
  '',
  '**1 problem must be fixed (1 finding).** Run against http://​localhost:3100: 1 of 1 page checked; 1 route at 1 screen size = 1 check, plus 2 user journeys (1 passed, 1 failed), 3 findings (2 new, 1 baseline, 0 suppressed). Model: 2 calls, 0.0042 USD.',
  '',
  'Gate: 2 user journeys, judge off.',
  '',
  'Full report and screenshots, when the run was uploaded: [workflow run](<https://github.com/octo/shop/actions/runs/42>)',
  '',
  '<!-- smokejumper:fixes:start -->',
  '### Fix these first',
  '',
  '1. **A request failed** (Must fix) on `/products/[id]`, 404 GET /images/missing-product.png. Fix the address, the server error or the missing file that caused it, or allow the failure in the spec if it is expected.',
  '2. **Content does not fit the screen** (Should fix) on `/products`, .card. Make the content fit the screen width. Let a wide table scroll inside its own box and give long text or images a maximum width.',
  '<!-- smokejumper:fixes:end -->',
  '',
  '| Level | Severity | Check | Route | Screen sizes | Finding | Element or request |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| Must fix | high | failed-requests | /products/\\[id\\] | 375, 1440 | GET /images/missing-product.png answered 404 | GET http://​localhost:3100/images/missing-product.png 404 |',
  '| Should fix | medium | a11y | /checkout | 375 | Form elements must have labels | #email |',
  '',
  'Not listed: 1 baseline finding.',
  '',
  '### Flows',
  '',
  '1 passed, 1 failed, 0 skipped.',
  '',
  '| Route | Flow | Status | Detail |',
  '| --- | --- | --- | --- |',
  '| /checkout | place-order | failed | step 2 "Click Place order": no element matches |',
  '',
  '### Advisory judgments',
  '',
  "The model's verdicts on spec invariants are advisory and never gate.",
  '',
  '| Verdict | Route | Invariant | Reason |',
  '| --- | --- | --- | --- |',
  '| fail | /checkout | Order total equals sum of line items plus shipping | Shipping is missing from the total |',
  '',
  '### Impact',
  '',
  'Compared with origin/main: 3 changed files, 1 ignored.',
  '',
  '2 specs affected.',
  '',
  '| Spec | Changed files |',
  '| --- | --- |',
  '| checkout | app/checkout/page.tsx |',
  '| products-id | components/ProductImage.tsx |',
  '',
  '### New routes without a spec',
  '',
  '| Route |',
  '| --- |',
  '| /promo |',
  '',
  'Draft a spec for each with `npx smokejumper plan <route>`.',
  '',
  '### Warnings',
  '',
  '| Warning |',
  '| --- |',
  '| /blog@375: network did not go idle within 5000 ms |',
  '',
  '<sub>smokejumper 0.0.0 · run 20261203-120000-abcd · [Guide](https://abhijitbansal.github.io/smokejumper/) · [GitHub](https://github.com/abhijitbansal/smokejumper)</sub>',
  '',
].join('\n');

describe('renderMarkdown', () => {
  it('renders the whole comment for a failing changed-files run', () => {
    expect(renderMarkdown(failingChangedRun(), { runUrl: 'https://github.com/octo/shop/actions/runs/42' })).toBe(FAILING_CHANGED_COMMENT);
  });

  it('starts with the comment marker that upsertPrComment looks for, on its own line', () => {
    const md = renderMarkdown(report());
    expect(md.split('\n')[0]).toBe(COMMENT_MARKER);
    expect(md.split('\n')[0]).toBe('<!-- smokejumper:report -->');
  });

  it('headlines FAIL and counts the gating findings when any finding gates', () => {
    const md = renderMarkdown(report([make(1), make(2)]));
    expect(md.split('\n')[1]).toBe('## smokejumper: FAIL');
    expect(md).toContain('\n**2 problems must be fixed (2 findings).** Crawl of http://​localhost:3100: 1 of 1 page checked; 1 route at 1 screen size = 1 check, 2 findings (2 new, 0 baseline, 0 suppressed).\n');
  });

  // the page says a route that could not be checked beside the problems, not among them: one run must have one number
  it('counts a page that did not load as the verdict sentence of report.html does', () => {
    const down = make(3, { source: 'page', route: '/down', selector: undefined, message: 'Page did not load', details: { kind: 'unreachable' } });
    const r = report([make(1), make(2), down]);
    expect(renderMarkdown(r)).toContain('\n**2 problems must be fixed (2 findings); 1 route could not be checked.** Crawl of ');
    expect(textOf(tab(renderHtml(r), 'overview'))).toContain('2 problems must be fixed; 1 route could not be checked');
  });

  it('says only the routes that could not be checked when that is all that fails', () => {
    const down = make(1, { source: 'page', route: '/down', selector: undefined, message: 'Page did not load', details: { kind: 'unreachable' } });
    expect(renderMarkdown(report([down]))).toContain('\n**1 route could not be checked.** Crawl of ');
  });

  it('headlines PASS when nothing gates, and still lists new findings that do not gate', () => {
    const r = report([make(1, { gating: false, severity: 'low', source: 'a11y', message: 'Minor' }), make(2, { status: 'suppressed', gating: false })]);
    const md = renderMarkdown(r);
    expect(md.split('\n')[1]).toBe('## smokejumper: PASS');
    expect(md).toContain('\n**No gating findings.** ');
    expect(findingRows(md)).toEqual(['| Worth a look | low | a11y | /products | 375 | Minor | .card |']);
    expect(md).toContain('\nNot listed: 1 suppressed finding.\n');
  });

  it('headlines INCOMPLETE when the budget ran out (exit code 3)', () => {
    const base = report([]);
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 3, budgetExhausted: true } });
    expect(md.split('\n')[1]).toBe('## smokejumper: INCOMPLETE');
    expect(md).toContain('\n**No gating findings, but the budget ran out before the run completed.** ');
  });

  it('headlines INCOMPLETE and says the run stopped early after a crash (exit code 2), without claiming the budget ran out', () => {
    const base = report([]);
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 2 }, warnings: ['run stopped early: browser has been closed'] });
    expect(md.split('\n')[1]).toBe('## smokejumper: INCOMPLETE');
    expect(md).toContain('\n**No gating findings, but the run stopped early after an error: browser has been closed.** ');
    expect(md).not.toContain('budget ran out');
  });

  it('puts the crash message in the lead even when more than maxRows warnings push its warning row out of the table', () => {
    const base = report([]);
    const noise = Array.from({ length: 25 }, (_, i) => `noise warning ${i}`);
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 2 }, warnings: [...noise, 'run stopped early: browser has been closed'] });
    expect(md).not.toContain('| run stopped early');
    expect(md).toContain('\n**No gating findings, but the run stopped early after an error: browser has been closed.** ');
  });

  it('escapes and cuts the crash message in the lead like any other cell', () => {
    const base = report([]);
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 2 }, warnings: [`run stopped early: **bold** @team ${'x'.repeat(300)}`] });
    const lead = md.split('\n').find((l) => l.startsWith('**No gating findings')) as string;
    expect(lead).toContain('\\*\\*bold\\*\\* @​team');
    expect(lead).toContain('…');
    expect(lead).not.toContain('x'.repeat(200));
  });

  it('falls back to a pointer at the warnings when a crash has no stop-early warning', () => {
    const base = report([]);
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 2 } });
    expect(md).toContain('\n**No gating findings, but the run stopped early after an error (see the warnings).** ');
  });

  it('counts the run in the one phrase: routes, screen sizes, checks and user journeys, never "page passes" (D310)', () => {
    const base = report([finding({ gating: true })]);
    const pages: Report['pages'] = [];
    for (let r = 1; r <= 35; r++) {
      for (const viewport of [375, 768, 1440]) pages.push({ ...base.pages[0]!, route: `/r${r}`, url: `http://localhost:3100/r${r}`, viewport });
    }
    pages.push({ ...base.pages[0]!, route: '/r1', kind: 'flows', viewport: 1440 });
    const journey = { specId: 'r1', route: '/r1', viewport: 1440, status: 'passed' as const, attempts: 1, steps: [], modelCalls: 0, durationMs: 1 };
    // two journeys, one pass
    const flows = [{ ...journey, flowId: 'buy' }, { ...journey, flowId: 'return' }];
    const md = renderMarkdown({ ...base, pages, flows, summary: { ...base.summary, pages: pages.length } });
    expect(md).toContain('35 routes at 3 screen sizes = 105 checks, plus 2 user journeys (2 passed), 1 finding (');
    expect(md).not.toContain('page passes');
    expect(md).not.toContain('107');
  });

  it('a crash outranks a gating finding in the headline, since the verdict is not complete', () => {
    const base = report([finding({ gating: true })]);
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 2 } });
    expect(md.split('\n')[1]).toBe('## smokejumper: INCOMPLETE');
  });

  it('headlines INCOMPLETE and names the checks that did not complete, without claiming the budget ran out (D140)', () => {
    const base = report([]);
    const md = renderMarkdown({
      ...base,
      summary: { ...base.summary, exitCode: 3 },
      pages: [
        { ...base.pages[0]!, route: '/cart', viewport: 375, incomplete: ['console', 'a11y'] },
        { ...base.pages[0]!, route: '/cart', viewport: 1440, incomplete: ['console'] },
        { ...base.pages[0]!, route: '/ok', viewport: 375 },
      ],
    });
    expect(md.split('\n')[1]).toBe('## smokejumper: INCOMPLETE');
    expect(md).toContain('\n**No gating findings, but 2 page passes had a check that did not complete.** ');
    expect(md).not.toContain('budget ran out');
    expect(md).toContain('### Checks that did not complete');
    expect(md).toContain('A check that threw, or whose page stopped answering, never counts as passed. The warnings below say why.');
    expect(md).toContain('| Route | Screen size | Checks |');
    expect(md).toContain('| /cart | 375 | console, a11y |');
    expect(md).toContain('| /cart | 1440 | console |');
    expect(md).not.toContain('| /ok |');
  });

  it('says that the links of a crawl start page were not read, and lists them as no check', () => {
    const base = report([]);
    const md = (incomplete: string[]) => renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 3 }, pages: [{ ...base.pages[0]!, route: '/', viewport: 1440, incomplete }] });
    const only = md(['links']);
    expect(only).toContain('**No gating findings, but the links of the start page of a crawl could not be read.**');
    expect(only).not.toContain('### Checks that did not complete');
    expect(md(['console', 'links'])).toContain('| / | 1440 | console |');
  });

  it('says that the sign-in may be lost when every link of a signed-in crawl left the site, and lists it as no check', () => {
    const base = report([]);
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 3 }, pages: [{ ...base.pages[0]!, route: '/', viewport: 1440, incomplete: ['sign-in'] }] });
    expect(md).toContain('**No gating findings, but every link of a signed-in crawl was sent to another origin, so the sign-in may be lost.**');
    expect(md).not.toContain('### Checks that did not complete');
  });

  it('names both causes when the budget ran out and a check did not complete', () => {
    const base = report([]);
    const md = renderMarkdown({
      ...base,
      summary: { ...base.summary, exitCode: 3, budgetExhausted: true },
      pages: [{ ...base.pages[0]!, incomplete: ['console'] }],
    });
    expect(md).toContain('\n**No gating findings, but the budget ran out before the run completed and 1 page pass had a check that did not complete.** ');
  });

  it('headlines INCOMPLETE and says flows need a model or a cached action, without claiming the budget ran out (D143)', () => {
    const base = report([]);
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 3, flows: { ...base.summary.flows, skipped: 2, needModel: 2 } } });
    expect(md.split('\n')[1]).toBe('## smokejumper: INCOMPLETE');
    expect(md).toContain('\n**No gating findings, but 2 flows need a model or a cached action.** ');
    expect(md).not.toContain('budget ran out');
  });

  it('lists every cause of an incomplete run, singular for one flow', () => {
    const base = report([]);
    const md = renderMarkdown({
      ...base,
      summary: { ...base.summary, exitCode: 3, budgetExhausted: true, flows: { ...base.summary.flows, needModel: 1 } },
      pages: [{ ...base.pages[0]!, incomplete: ['console'] }],
    });
    expect(md).toContain(
      '\n**No gating findings, but the budget ran out before the run completed, 1 page pass had a check that did not complete and 1 flow needs a model or a cached action.** ',
    );
  });

  it.each([
    [4, '…and 2 more page passes in the full report.'],
    [3, '…and 1 more page pass in the full report.'],
  ])('writes "pass" and "passes" right in the line that cuts the incomplete table: %i incomplete pages, maxRows 2', (count, line) => {
    const base = report([]);
    const pages = Array.from({ length: count }, (_, i) => ({ ...base.pages[0]!, route: `/p${i + 1}`, incomplete: ['console'] }));
    const md = renderMarkdown({ ...base, summary: { ...base.summary, exitCode: 3 }, pages }, { maxRows: 2 });
    expect(md).toContain(`\n| /p2 | 375 | console |\n\n${line}\n`);
    expect(md).not.toContain('| /p3 |');
    expect(md).not.toContain('passs');
  });

  it('counts flaky flows in the flows line only when there are some', () => {
    const base = report([]);
    const one = { specId: 'cart', route: '/cart', flowId: 'buy', viewport: 1440, status: 'passed' as const, attempts: 2, flaky: true, steps: [], modelCalls: 0, durationMs: 1 };
    const flows = (flaky: number) => ({ ...base, flows: [one], summary: { ...base.summary, flows: { passed: 1, healed: 0, failed: 0, skipped: 0, flaky } } });
    expect(renderMarkdown(flows(1))).toContain('\n1 passed, 0 failed, 0 skipped, 1 flaky (passed only on a retry).\n');
    expect(renderMarkdown(flows(0))).toContain('\n1 passed, 0 failed, 0 skipped.\n');
  });

  it('counts a healed flow as passed in the lead line and in the Flows section alike', () => {
    const base = report([]);
    const ran = (flowId: string, status: 'passed' | 'healed') => ({ specId: 'cart', route: '/cart', flowId, viewport: 1440, status, attempts: 1, steps: [], modelCalls: 0, durationMs: 1 });
    const md = renderMarkdown({ ...base, flows: [ran('buy', 'passed'), ran('pay', 'healed')], summary: { ...base.summary, flows: { passed: 1, healed: 1, failed: 0, skipped: 0 } } });
    expect(md).toContain('plus 2 user journeys (2 passed)');
    expect(md).toContain('\n2 passed (1 healed), 0 failed, 0 skipped.\n');
  });

  // Task 15 (F39): the names of the report page, not a bare yes or no, so a reader of the comment and of report.html sees one set of words
  it('names the level of each row with the words of the report page', () => {
    const md = renderMarkdown(report([
      make(1, { gating: true, message: 'one' }),
      make(2, { gating: false, severity: 'critical', message: 'two' }),
      make(3, { gating: false, severity: 'low', message: 'three' }),
    ]));
    expect(findingRows(md).map((row) => row.split(' | ')[0])).toEqual(['| Must fix', '| Should fix', '| Worth a look']);
    expect(md).not.toMatch(/^\| (yes|no) \|/m);
  });

  it('says so when there is no new finding', () => {
    const md = renderMarkdown(report([make(1, { status: 'baseline', gating: false }), make(2, { status: 'baseline', gating: false })]));
    expect(md).toContain('\nNo new findings.\n');
    expect(md).toContain('\nNot listed: 2 baseline findings.\n');
    expect(md).not.toContain('| Level |');
  });

  it('lists gating findings before the other new ones and counts baseline and suppressed ones instead of listing them', () => {
    const md = renderMarkdown(
      report([
        make(1, { gating: false, message: 'report only' }),
        make(2, { status: 'baseline', gating: false, message: 'known' }),
        make(3, { gating: true, message: 'blocks' }),
        make(4, { status: 'suppressed', gating: false, message: 'accepted' }),
      ]),
    );
    expect(findingRows(md).map((row) => row.split(' | ')[5])).toEqual(['blocks', 'report only']);
    expect(md).toContain('\nNot listed: 1 baseline finding, 1 suppressed finding.\n');
  });

  it('escapes | and HTML such as <img> in table cells', () => {
    const md = renderMarkdown(report([make(1, { message: 'a | b <img src=x onerror=alert(1)>', selector: 'td > a[href="x"]' })]));
    expect(findingRows(md)).toEqual(['| Must fix | high | overflow | /products | 375 | a \\| b &lt;img src=x onerror=alert(1)&gt; | td &gt; a\\[href="x"\\] |']);
    expect(md).not.toContain('<img');
  });

  it('escapes backticks, backslashes, emphasis, links, $ and &, and folds newlines into spaces', () => {
    const md = renderMarkdown(report([make(1, { message: 'run `x` \\ [a](http://e.st) *b* _c_ ~d~ $5 & co\r\nline two\nthree\tend' })]));
    expect(findingRows(md)[0]?.split(' | ')[5]).toBe('run \\`x\\` \\\\ \\[a\\](http://​e.st) \\*b\\* \\_c\\_ \\~d\\~ \\$5 &amp; co line two three end');
  });

  it('breaks @mentions so a finding never pings anyone, and leaves e-mail addresses alone', () => {
    const md = renderMarkdown(report([make(1, { message: '@octocat (@org/team) mail a@b.co' })]));
    expect(findingRows(md)[0]?.split(' | ')[5]).toBe('@\u200Boctocat (@\u200Borg/team) mail a@b.co');
  });

  it('drops control characters and lone surrogates from cells', () => {
    const md = renderMarkdown(report([make(1, { message: 'a\u0000b\u001bc\ud800d \u{1F600}' })]));
    expect(findingRows(md)[0]?.split(' | ')[5]).toBe('abcd \u{1F600}');
  });

  it.each([
    ['140 characters stay whole', 'x'.repeat(140), 'x'.repeat(140)],
    ['141 characters are cut to 139 plus an ellipsis', 'x'.repeat(141), `${'x'.repeat(139)}…`],
    ['the cut counts code points, never splitting a surrogate pair', '\u{1F600}'.repeat(150), `${'\u{1F600}'.repeat(139)}…`],
    ['the cut happens before escaping, so an entity is never split', '<'.repeat(200), `${'&lt;'.repeat(139)}…`],
  ])('cuts cells at 140 characters: %s', (_label, message, cell) => {
    expect(findingRows(renderMarkdown(report([make(1, { message })])))[0]?.split(' | ')[5]).toBe(cell);
  });

  it.each([
    [20, 20, null],
    [21, 20, '…and 1 more new finding in the full report.'],
    [25, 20, '…and 5 more new findings in the full report.'],
  ])('caps the findings table at 20 rows: %i new findings give %i rows', (count, rows, more) => {
    const md = renderMarkdown(report(Array.from({ length: count }, (_, i) => make(i + 1, { message: `finding ${i + 1}` }))));
    expect(findingRows(md).map((row) => row.split(' | ')[5])).toEqual(Array.from({ length: rows }, (_, i) => `finding ${i + 1}`));
    const line = md.split('\n').find((l) => l.startsWith('…and'));
    expect(line ?? null).toBe(more);
  });

  it('honours maxRows', () => {
    const md = renderMarkdown(report(Array.from({ length: 5 }, (_, i) => make(i + 1))), { maxRows: 3 });
    expect(findingRows(md)).toHaveLength(3);
    expect(md).toContain('\n…and 2 more new findings in the full report.\n');
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects maxRows %s', (maxRows) => {
    expect(() => renderMarkdown(report(), { maxRows })).toThrow(RangeError);
    expect(() => renderMarkdown(report(), { maxRows })).toThrow(`maxRows must be a positive integer, got ${maxRows}`);
  });

  it('stays under 60000 characters for 5000 findings', () => {
    const many = Array.from({ length: 5000 }, (_, i) => make(i + 1, { message: `m${i} ${'long text '.repeat(40)}`, selector: `#a${'b'.repeat(300)}` }));
    const md = renderMarkdown(report(many));
    expect(md.length).toBeLessThan(60_000);
    expect(findingRows(md)).toHaveLength(20);
    expect(md).toContain('\n…and 4980 more new findings in the full report.\n');
  });

  it('caps the body at 60000 characters at a line boundary and says it was truncated', () => {
    const many = Array.from({ length: 5000 }, (_, i) => make(i + 1, { message: `m${i} ${'long text '.repeat(40)}` }));
    const md = renderMarkdown(report(many), { maxRows: 5000 });
    expect(md.length).toBeLessThanOrEqual(60_000);
    expect(md.length).toBeGreaterThan(59_000);
    expect(md.startsWith(`${COMMENT_MARKER}\n## smokejumper: FAIL\n`)).toBe(true);
    expect(md.endsWith(TRUNCATED)).toBe(true);
    const last = md.slice(0, -TRUNCATED.length).split('\n').at(-1) as string;
    expect(last).toMatch(/^\| Must fix \| high \| overflow \| \/products \| 375 \| m\d+ long text .*… \| \.card \|$/);
    expect(Array.from(last.split(' | ')[5] as string)).toHaveLength(140);
  });

  it('adds no truncation note to a comment that fits', () => {
    const md = renderMarkdown(report());
    expect(md.includes('truncated')).toBe(false);
    expect(md.endsWith('\n<sub>smokejumper 0.0.0 · run 20261203-120000-abcd · [Guide](https://abhijitbansal.github.io/smokejumper/) · [GitHub](https://github.com/abhijitbansal/smokejumper)</sub>\n')).toBe(true);
  });

  it('lists new routes when the report has some, and has no such section otherwise', () => {
    const md = renderMarkdown(report([], { newRoutes: ['/blog/[slug]', '/promo'] }));
    expect(md).toContain('\n### New routes without a spec\n\n| Route |\n| --- |\n| /blog/\\[slug\\] |\n| /promo |\n\n- /blog/\\[slug\\]: needs a concrete url (a dynamic route cannot be visited), so it has no draft. Run `smokejumper plan <url>` with a real path.\n\nDraft a spec for each with `npx smokejumper plan <route>`.\n');
    expect(renderMarkdown(report([]))).not.toContain('New routes');
  });

  it('caps the other tables at maxRows too, with their own "and N more" line', () => {
    const routes = Array.from({ length: 22 }, (_, i) => `/r${i + 1}`);
    const md = renderMarkdown(report([], { newRoutes: routes }));
    expect(md).toContain('\n| /r20 |\n\n…and 2 more routes.\n\nDraft a spec for each');
    expect(md).not.toContain('| /r21 |');
  });

  it('lists a warning that the report and the impact share once', () => {
    const md = renderMarkdown(report([], { warnings: ['same', 'run only'], impact: impact({ warnings: ['same', 'impact only'] }) }));
    expect(md).toContain('\n### Warnings\n\n| Warning |\n| --- |\n| same |\n| run only |\n| impact only |\n');
  });

  it('summarises an escalated impact with its escalations', () => {
    const base = report([]);
    const md = renderMarkdown({
      ...base,
      run: { ...base.run, changed: { base: 'main' } },
      impact: impact({
        affected: ['cart', 'index'],
        reason: { cart: ['package.json'], index: ['package.json'] },
        escalated: true,
        escalations: [
          { file: 'package.json', rule: 'global', detail: 'matches the global pattern "package.json"' },
          { file: '', rule: 'git-error', detail: 'git diff failed' },
        ],
        changedFiles: [{ path: 'package.json', status: 'M' }],
      }),
    });
    expect(md).toContain(
      '\n### Impact\n\nCompared with main: 1 changed file, 0 ignored.\n\nEscalated: all 2 specs ran.\n\n| Rule | File | Detail |\n| --- | --- | --- |\n| global | package.json | matches the global pattern "package.json" |\n| git-error | (git) | git diff failed |\n',
    );
  });

  it('says when a change affects no spec', () => {
    const md = renderMarkdown(report([], { impact: impact({ changedFiles: [{ path: 'README.md', status: 'M' }], ignoredFiles: ['README.md'] }) }));
    expect(md).toContain('\n### Impact\n\n1 changed file, 1 ignored.\n\nNo spec is affected.\n');
  });

  it('lists at most five changed files per affected spec', () => {
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts'];
    const md = renderMarkdown(report([], { impact: impact({ affected: ['cart'], reason: { cart: files } }) }));
    expect(md).toContain('\n| cart | a.ts, b.ts, c.ts, d.ts, e.ts and 2 more |\n');
  });

  it('has an impact section only when the report has an impact', () => {
    expect(renderMarkdown(report([]))).not.toContain('### Impact');
    expect(renderMarkdown(report([], { impact: impact() }))).toContain('\n### Impact\n');
  });

  it('puts judgments in their own advisory section, failures first, and never lets them change the verdict', () => {
    const md = renderMarkdown(
      report([], {
        judgments: [
          judgment({ invariant: 'Shows a total', verdict: 'pass', reason: 'shown' }),
          judgment({ invariant: 'Total adds shipping', verdict: 'fail', reason: 'it does not' }),
          judgment({ invariant: 'Button disabled until valid', verdict: 'unsure', reason: 'cannot tell' }),
        ],
      }),
    );
    expect(md.split('\n')[1]).toBe('## smokejumper: PASS');
    expect(md).toContain(
      "\n### Advisory judgments\n\nThe model's verdicts on spec invariants are advisory and never gate.\n\n| Verdict | Route | Invariant | Reason |\n| --- | --- | --- | --- |\n| fail | /checkout | Total adds shipping | it does not |\n| unsure | /checkout | Button disabled until valid | cannot tell |\n| pass | /checkout | Shows a total | shown |\n",
    );
    expect(renderMarkdown(report([]))).not.toContain('judgments');
  });

  it('lists the flows that did not simply pass, with why', () => {
    const md = renderMarkdown(
      report([], {
        flows: [
          flow({ flowId: 'a', status: 'healed', steps: [{ index: 0, text: 'x', status: 'passed' }, { index: 1, text: 'Click Pay', status: 'healed', resolvedBy: 'model' }] }),
          flow({ flowId: 'b', status: 'skipped-no-model' }),
          flow({ flowId: 'c', status: 'error', error: 'page crashed' }),
          flow({ flowId: 'd' }),
          flow({ flowId: 'e', status: 'failed', expect: { text: 'Shows an order number', status: 'failed', error: 'text not found' } }),
          flow({ flowId: 'f', status: 'skipped-budget' }),
        ],
      }),
    );
    expect(md).toContain(
      [
        '| Route | Flow | Status | Detail |',
        '| --- | --- | --- | --- |',
        '| /checkout | c | error | page crashed |',
        '| /checkout | e | failed | expect "Shows an order number": text not found |',
        '| /checkout | b | skipped-no-model | a step needs a model and none is configured |',
        '| /checkout | f | skipped-budget | the model or time budget ran out |',
        '| /checkout | a | healed | healed step 2; commit the updated cache |',
        '',
      ].join('\n'),
    );
  });

  it('names the skipped step and says why, on one table line whatever the page text holds', () => {
    const md = renderMarkdown(
      report([], {
        flows: [
          flow({
            flowId: 'b',
            status: 'skipped-no-model',
            steps: [
              { index: 0, text: 'Click Help', status: 'passed' },
              { index: 1, text: 'Click "api"', status: 'skipped-no-model', reason: '"api" matches 2 visible elements (link "api", link "a|b")' },
            ],
          }),
        ],
      }),
    );
    expect(md).toContain('\n| /checkout | b | skipped-no-model | step 2 "Click "api"" needs a model: "api" matches 2 visible elements (link "api", link "a\\|b") |\n');
  });

  it('does not say that a step needs a model when several elements have its name', () => {
    const reason = '"api" matches 2 visible elements (link "api", link "API")';
    const md = renderMarkdown(
      report([], { flows: [flow({ flowId: 'b', status: 'skipped-no-model', steps: [{ index: 0, text: 'Click "api"', status: 'skipped-no-model', reason, cause: 'ambiguous' }] })] }),
    );
    expect(md).toContain(`\n| /checkout | b | skipped-ambiguous | step 1 "Click "api"" names more than one element: ${reason} |\n`);
  });


  it('links the CI run when runUrl is given, and not otherwise', () => {
    expect(renderMarkdown(report(), { runUrl: 'https://ghe.example.com/o/r/actions/runs/7' })).toContain(
      '\nFull report and screenshots, when the run was uploaded: [workflow run](<https://ghe.example.com/o/r/actions/runs/7>)\n',
    );
    expect(renderMarkdown(report())).not.toContain('workflow run');
  });

  it.each(['javascript:alert(1)', 'not a url', 'ftp://example.com/x'])('rejects runUrl %s', (runUrl) => {
    expect(() => renderMarkdown(report(), { runUrl })).toThrow(RangeError);
  });

  it('shows the model line only when the model was called', () => {
    const base = report();
    expect(renderMarkdown(base)).not.toContain('Model:');
    expect(renderMarkdown({ ...base, summary: { ...base.summary, modelCalls: 3, costUsd: 0.5 } })).toContain(' Model: 3 calls, 0.5000 USD.\n');
  });
});
