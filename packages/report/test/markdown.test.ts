import { fc } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { findingId, type Finding, type FlowResult, type ImpactSummary, type Judgment, type Report } from '@smokejumper/core';
import { ANOMALIES_START } from '../src/anomalies';
import { COMMENT_MARKER } from '../src/github';
import { renderMarkdown } from '../src/markdown';
import { renderReviewLine, REVIEW_END, REVIEW_START, spliceReview } from '../src/review-line';
import { finding, report } from './helpers';

const TRUNCATED = '\n\n_(truncated: the full report lists everything)_\n';

function make(n: number, over: Partial<Finding> = {}): Finding {
  const fp = `${n}`.padStart(64, '0');
  return finding({ id: findingId(fp), fingerprint: fp, ...over });
}

function flow(over: Partial<FlowResult> = {}): FlowResult {
  return {
    specId: 'checkout',
    route: '/checkout',
    flowId: 'place-order',
    viewport: 1440,
    status: 'passed',
    attempts: 1,
    steps: [{ index: 0, text: 'Click Place order', status: 'passed', resolvedBy: 'rules' }],
    modelCalls: 0,
    durationMs: 2500,
    ...over,
  };
}

function judgment(over: Partial<Judgment> = {}): Judgment {
  return { specId: 'checkout', route: '/checkout', invariant: 'Total equals the sum', verdict: 'pass', reason: 'ok', evidence: {}, ...over };
}

function impact(over: Partial<ImpactSummary> = {}): ImpactSummary {
  return { affected: [], reason: {}, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: [], warnings: [], ...over };
}

/** The table rows (lines starting with "| ") after the header and delimiter of the first table. */
function findingRows(md: string): string[] {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.startsWith('| Level |'));
  if (start === -1) return [];
  const rows: string[] = [];
  for (let i = start + 2; i < lines.length && (lines[i] as string).startsWith('| '); i++) rows.push(lines[i] as string);
  return rows;
}

describe('renderMarkdown', () => {
  it('renders the whole comment for a failing changed-files run', () => {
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
    expect(renderMarkdown(r, { runUrl: 'https://github.com/octo/shop/actions/runs/42' })).toBe(
      [
        '<!-- smokejumper:report -->',
        '## smokejumper: FAIL',
        '',
        '**1 gating finding.** Run against http://​localhost:3100: 1 route at 1 screen size = 1 check, 3 findings (2 new, 1 baseline, 0 suppressed). Model: 2 calls, 0.0042 USD.',
        '',
        'Full report, screenshots and traces: [workflow run](<https://github.com/octo/shop/actions/runs/42>)',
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
        '1 passed, 0 healed, 1 failed, 0 skipped.',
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
        '<sub>smokejumper 0.0.0 · run 20261203-120000-abcd</sub>',
        '',
      ].join('\n'),
    );
  });

  it('starts with the comment marker that upsertPrComment looks for, on its own line', () => {
    const md = renderMarkdown(report());
    expect(md.split('\n')[0]).toBe(COMMENT_MARKER);
    expect(md.split('\n')[0]).toBe('<!-- smokejumper:report -->');
  });

  it('headlines FAIL and counts the gating findings when any finding gates', () => {
    const md = renderMarkdown(report([make(1), make(2)]));
    expect(md.split('\n')[1]).toBe('## smokejumper: FAIL');
    expect(md).toContain('\n**2 gating findings.** Crawl of http://​localhost:3100: 1 route at 1 screen size = 1 check, 2 findings (2 new, 0 baseline, 0 suppressed).\n');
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
    pages.push({ ...base.pages[0]!, route: '/r1', kind: 'flows', viewport: 1440 }, { ...base.pages[0]!, route: '/r2', kind: 'flows', viewport: 1440 });
    const md = renderMarkdown({ ...base, pages, summary: { ...base.summary, pages: pages.length } });
    expect(md).toContain('35 routes at 3 screen sizes = 105 checks, plus 2 user journeys, 1 finding (');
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
    expect(renderMarkdown(flows(1))).toContain('\n1 passed, 0 healed, 0 failed, 0 skipped, 1 flaky (passed only on a retry).\n');
    expect(renderMarkdown(flows(0))).toContain('\n1 passed, 0 healed, 0 failed, 0 skipped.\n');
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
    expect(md.endsWith('\n<sub>smokejumper 0.0.0 · run 20261203-120000-abcd</sub>\n')).toBe(true);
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

  it('links the CI run when runUrl is given, and not otherwise', () => {
    expect(renderMarkdown(report(), { runUrl: 'https://ghe.example.com/o/r/actions/runs/7' })).toContain(
      '\nFull report, screenshots and traces: [workflow run](<https://ghe.example.com/o/r/actions/runs/7>)\n',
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

describe('renderMarkdown defeats GitHub autolinks and references (R5)', () => {
  const md = (message: string) => renderMarkdown(report([finding({ message })]));
  it.each([
    ['https://evil.example/x', 'https://\u200Bevil.example/x'],
    ['see http://a.test now', 'http://\u200Ba.test'],
    ['www.evil.example', 'www.\u200Bevil.example'],
    ['fixes #123 and #4', '#\u200B123'],
  ])('%s keeps no live link or issue reference', (input, expected) => {
    const out = md(input);
    expect(out).toContain(expected);
    expect(out).not.toMatch(/https?:\/\/[^\u200B]/);
    expect(out).not.toMatch(/#\d/);
  });
  it('leaves a plain heading hash and ordinary text alone (positive control)', () => {
    expect(md('Order total is wrong')).toContain('Order total is wrong');
  });
});

describe('renderMarkdown drafts of new routes', () => {
  const withDraft = (text: string) =>
    renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' }] }), { draftTexts: { 'drafts/promo.md': text } });

  it('puts the draft in a collapsed details block followed by the adopt line', () => {
    const md = withDraft('---\nroute: /promo\npurpose: Promo\n---\n');
    expect(md).toContain('<details>\n<summary>/promo: draft spec (model)</summary>\n\n<pre>\n---\nroute: /promo\npurpose: Promo\n---\n</pre>\n\n</details>');
    expect(md).toContain('Adopt it: copy it into smokejumper/specs/ or run `smokejumper plan /promo`.');
    expect(md).not.toContain('Draft a spec for each');
  });

  it('escapes page-controlled draft text as HTML and nothing else, so a copy from the rendered block is the spec', () => {
    const md = withDraft('purpose: <script>alert(1)</script> https://evil.example www.evil.example fixes #12 cc @octocat a & b');
    expect(md).toContain('\n<pre>\npurpose: &lt;script&gt;alert(1)&lt;/script&gt; https://evil.example www.evil.example fixes #12 cc @octocat a &amp; b\n</pre>\n');
    expect(md).not.toContain('<script>');
    // the rest of the comment keeps its zero-width spaces (the base URL), so look at the block alone
    expect(/<pre>([\s\S]*?)<\/pre>/.exec(md)?.[1]).not.toContain('\u200B');
  });

  it('keeps a draft that closes the pre block from escaping it', () => {
    const md = withDraft('</pre></details>\n<img src=x onerror=alert(1)>');
    expect(md).toContain('\n<pre>\n&lt;/pre&gt;&lt;/details&gt;\n&lt;img src=x onerror=alert(1)&gt;\n</pre>\n');
    expect(md.match(/<\/pre>/g)).toHaveLength(1);
    expect(md).not.toContain('<img');
  });

  it('redacts a credential in the draft text: user info and a sensitive query value never reach the comment (D178)', () => {
    const md = withDraft('route: /pricing\nurl: https://ci:s3cret@host.test/p?token=abc123xyz\n');
    // positive control: the block is there and the harmless text and the host survive
    expect(md).toContain('<pre>\nroute: /pricing\nurl: https://REDACTED@host.test/p?token=REDACTED\n</pre>');
    expect(md).not.toContain('s3cret');
    expect(md).not.toContain('abc123xyz');
  });

  it('still defuses mentions, links and issue references outside the pre block (positive control)', () => {
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' }], warnings: ['see https://evil.example fixes #12 cc @octocat'] }), {
      draftTexts: { 'drafts/promo.md': 'purpose: Promo' },
    });
    expect(md).toContain('see https://\u200Bevil.example fixes #\u200B12 cc @\u200Boctocat');
  });

  it.each([
    ['an underscore', '/my_page', '`smokejumper plan /my_page`'],
    ['markdown punctuation and an ampersand', '/a&b~c*d|e', '`smokejumper plan /a&b~c*d|e`'],
    ['a backtick, which needs a longer fence', '/a`b', '`` smokejumper plan /a`b ``'],
  ])('writes the route in the adopt command exactly as it is, with %s', (_label, route, span) => {
    const md = renderMarkdown(report([], { newRoutes: [route], drafts: [{ route, file: 'drafts/x.md', drafted: 'skeleton' }] }), { draftTexts: { 'drafts/x.md': 'route: x' } });
    expect(md).toContain(`Adopt it: copy it into smokejumper/specs/ or run ${span}.`);
  });

  it('writes a 200-character route whole in the adopt command, so the copied command can run (cells still cut at 140)', () => {
    const route = `/${'a'.repeat(199)}`;
    const md = renderMarkdown(report([], { newRoutes: [route], drafts: [{ route, file: 'drafts/x.md', drafted: 'skeleton' }] }), { draftTexts: { 'drafts/x.md': 'route: x' } });
    expect(md).toContain(` or run \`smokejumper plan ${route}\`.`);
    const adopt = md.split('\n').find((l) => l.startsWith('Adopt it:')) as string;
    expect(adopt).not.toContain('\u2026');
    // positive control: the route table cell is still cut
    expect(md).toContain(`| /${'a'.repeat(138)}\u2026 |`);
  });

  it('puts a route with a newline, a tab, a control character and a lone surrogate in the adopt command as one line', () => {
    const route = '/a\nb\tc\u0001d\ud800e';
    const md = renderMarkdown(report([], { newRoutes: [route], drafts: [{ route, file: 'drafts/x.md', drafted: 'skeleton' }] }), { draftTexts: { 'drafts/x.md': 'route: x' } });
    expect(md).toContain(' or run `smokejumper plan /a b cde`.\n');
  });

  it.each([
    ['a nested folder', 'qa/specs', 'Adopt it: copy it into qa/specs/ or run'],
    ['a trailing slash', 'qa/specs/', 'Adopt it: copy it into qa/specs/ or run'],
    ['an underscore, which is escaped outside a code span', 'qa_specs', 'Adopt it: copy it into qa\\_specs/ or run'],
  ])('names the configured specs folder in the adopt line: %s', (_label, specsDir, expected) => {
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' }] }), {
      specsDir,
      draftTexts: { 'drafts/promo.md': 'route: /promo' },
    });
    expect(md).toContain(expected);
    expect(md).not.toContain('smokejumper/specs/');
  });

  it('says the draft text is not shown, and how to draft it again, when its text was skipped', () => {
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' }] }));
    expect(md).toContain('\nThe draft text is not shown here. Draft it again with `smokejumper plan /promo` (the spec goes in smokejumper/specs/).\n');
    expect(md).not.toContain('copy it into');
    expect(md).not.toContain('<pre>');
  });

  it('names the configured specs folder and a long route whole in the not-shown sentence', () => {
    const route = `/${'b'.repeat(199)}`;
    const md = renderMarkdown(report([], { newRoutes: [route], drafts: [{ route, file: 'drafts/x.md', drafted: 'skeleton' }] }), { specsDir: 'qa_specs/' });
    expect(md).toContain(`\nThe draft text is not shown here. Draft it again with \`smokejumper plan ${route}\` (the spec goes in qa\\_specs/).\n`);
  });

  it('still says to adopt a draft whose text is shown (control)', () => {
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' }] }), { draftTexts: { 'drafts/promo.md': 'route: /promo' } });
    expect(md).toContain('\nAdopt it: copy it into smokejumper/specs/ or run `smokejumper plan /promo`.\n');
    expect(md).not.toContain('The draft text is not shown here');
  });

  it('without drafts the old hint stays (positive control)', () => {
    expect(renderMarkdown(report([], { newRoutes: ['/promo'] }))).toContain('Draft a spec for each with `npx smokejumper plan <route>`.');
  });
});

describe('renderMarkdown draft size limit', () => {
  const DRAFT = 'drafts/promo.md';
  const preBlocks = (md: string): string[] => [...md.matchAll(/<pre>\n([\s\S]*?)\n<\/pre>/g)].map((m) => m[1] as string);
  const count = (md: string, needle: string): number => md.split(needle).length - 1;
  /** `lines` lines of 99 characters plus the line feed, so each line is 100 characters. */
  const lined = (lines: number): string => Array.from({ length: lines }, () => 'x'.repeat(99)).join('\n');

  it('cuts one very long draft at a line end, at most 8000 characters in the pre block, and says where the full file is', () => {
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: DRAFT, drafted: 'model' }] }), { draftTexts: { [DRAFT]: lined(1000) } });
    const [pre] = preBlocks(md);
    // 80 whole lines of 99 characters and 79 line feeds are 7,999 characters; an 81st line would make 8,099
    expect(pre).toBe(lined(80));
    expect((pre as string).length).toBe(7999);
    expect(md).toContain(`</pre>\n\nThe draft is cut here (the first 8000 characters are shown); the full file is \`${DRAFT}\` in the run artifact.\n\n</details>`);
  });

  it('cuts a draft that is one line of 100000 characters at 8000 characters', () => {
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: DRAFT, drafted: 'model' }] }), { draftTexts: { [DRAFT]: 'q'.repeat(100_000) } });
    expect(preBlocks(md)).toEqual(['q'.repeat(8000)]);
    expect(md).toContain('</pre>\n\nThe draft is cut here');
  });

  it('never leaves half an entity at a hard cut: 8000 characters of escaped text end after a whole &amp;', () => {
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: DRAFT, drafted: 'model' }] }), { draftTexts: { [DRAFT]: `a${'&'.repeat(100_000)}` } });
    // 1 + 5 * 1599 = 7996 characters; a 1600th entity would reach 8001
    expect(preBlocks(md)).toEqual([`a${'&amp;'.repeat(1599)}`]);
  });

  it('keeps a draft under the limit whole and adds no cut note (control)', () => {
    const text = lined(79);
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: DRAFT, drafted: 'model' }] }), { draftTexts: { [DRAFT]: text } });
    expect(preBlocks(md)).toEqual([text]);
    expect(md).not.toContain('The draft is cut here');
  });

  it('cuts a draft of 8001 characters: one over the limit, at a line end when there is one', () => {
    const oneLine = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: DRAFT, drafted: 'model' }] }), { draftTexts: { [DRAFT]: 'y'.repeat(8001) } });
    expect(preBlocks(oneLine)).toEqual(['y'.repeat(8000)]);
    expect(oneLine).toContain('The draft is cut here');
    // two lines of 4000 and a line feed make 8001 characters: the second line does not fit, so only the first is shown
    const twoLines = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: DRAFT, drafted: 'model' }] }), { draftTexts: { [DRAFT]: `${'y'.repeat(4000)}\n${'z'.repeat(4000)}` } });
    expect(preBlocks(twoLines)).toEqual(['y'.repeat(4000)]);
    expect(twoLines).toContain('The draft is cut here');
  });

  it('names the whole path of a long draft file in the cut note, never clipped', () => {
    const file = `drafts/${'d'.repeat(200)}.md`;
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file, drafted: 'model' }] }), { draftTexts: { [file]: lined(1000) } });
    expect(md).toContain(`the full file is \`${file}\` in the run artifact.`);
    expect(md).not.toContain('…');
  });

  it('keeps a draft of exactly 8000 characters whole', () => {
    const text = 'y'.repeat(8000);
    const md = renderMarkdown(report([], { newRoutes: ['/promo'], drafts: [{ route: '/promo', file: DRAFT, drafted: 'model' }] }), { draftTexts: { [DRAFT]: text } });
    expect(preBlocks(md)).toEqual([text]);
    expect(md).not.toContain('The draft is cut here');
  });

  it('keeps the body at 60000 characters with whole blocks: 20 drafts of 7900 characters leave no open pre or details', () => {
    const routes = Array.from({ length: 20 }, (_, i) => `/promo${i + 1}`);
    const drafts = routes.map((route, i) => ({ route, file: `drafts/promo${i + 1}.md`, drafted: 'model' as const }));
    const draftTexts = Object.fromEntries(drafts.map((d) => [d.file, lined(79).slice(0, 7900)]));
    const md = renderMarkdown(report([], { newRoutes: routes, drafts, warnings: ['a warning that the cut drops'] }), { draftTexts });
    expect(md.length).toBeLessThanOrEqual(60_000);
    expect(md.startsWith(`${COMMENT_MARKER}\n## smokejumper: PASS\n`)).toBe(true);
    expect(md.endsWith(TRUNCATED)).toBe(true);
    expect(count(md, '<pre>')).toBe(count(md, '</pre>'));
    expect(count(md, '<details>')).toBe(count(md, '</details>'));
    // positive control: some drafts are shown, and not all of them are
    expect(count(md, '<pre>')).toBeGreaterThanOrEqual(5);
    expect(count(md, '<pre>')).toBeLessThan(20);
    // the text kept before the note is whole blocks only, so the warning and footer blocks after the cut are gone
    expect(md).not.toContain('a warning that the cut drops');
    expect(md).not.toContain('<sub>smokejumper');
  });

  it('for any number, size and shape of drafts: at most 60000 characters, the marker first, every pre and details closed, each pre at most 8000 characters', () => {
    const draftArb = fc.record({
      size: fc.integer({ min: 0, max: 20_000 }),
      lineLength: fc.integer({ min: 1, max: 300 }),
      ch: fc.constantFrom('x', '&', '<', '\u{1F600}'),
    });
    const textOf = (d: { size: number; lineLength: number; ch: string }): string =>
      Array.from({ length: d.size }, (_, i) => ((i + 1) % d.lineLength === 0 ? '\n' : d.ch)).join('');
    fc.assert(
      fc.property(fc.array(draftArb, { minLength: 0, maxLength: 25 }), fc.integer({ min: 1, max: 30 }), (drafts, maxRows) => {
        const routes = drafts.map((_, i) => `/p${i + 1}`);
        const entries = routes.map((route, i) => ({ route, file: `drafts/p${i + 1}.md`, drafted: 'model' as const }));
        const draftTexts = Object.fromEntries(entries.map((d, i) => [d.file, textOf(drafts[i] as (typeof drafts)[number])]));
        const md = renderMarkdown(report([], { newRoutes: routes, drafts: entries }), { draftTexts, maxRows });
        expect(md.length).toBeLessThanOrEqual(60_000);
        expect(md.startsWith(`${COMMENT_MARKER}\n`)).toBe(true);
        expect(count(md, '<pre>')).toBe(count(md, '</pre>'));
        expect(count(md, '<details>')).toBe(count(md, '</details>'));
        for (const pre of preBlocks(md)) expect(pre.length).toBeLessThanOrEqual(8000);
      }),
    );
  });
});

describe('the AI review line (D317)', () => {
  type Review = NonNullable<Report['review']>;
  const reviewer = { model: 'm', harness: 'h' };
  const suggestions = (n: number): Review['findings'] =>
    Array.from({ length: n }, (_, i) => ({ route: '/a', category: 'wording', severity: 'low', confidence: 'low', title: `t${i}`, detail: 'd', evidence: 'e' }));
  /** A page review whose pack offered `offered` routes with `urls` URLs in all (default one each); `reviewedRoutes` makes the reviewer's own list. */
  function pagesReview(o: { offered: number; urls?: number; leftOut?: number; leftOutMore?: number; suggestions: number; reviewedRoutes?: number }): Review {
    const total = o.urls ?? o.offered;
    const offered = Array.from({ length: o.offered }, (_, i) => ({
      route: `/r${i}`,
      urls: Array.from({ length: Math.floor(total / o.offered) + (i < total % o.offered ? 1 : 0) }, (_, j) => `http://x/r${i}?v=${j}`),
    }));
    const leftOut = Array.from({ length: o.leftOut ?? 0 }, (_, i) => `/out${i}`);
    return {
      reviewer,
      ingestedAt: '2026-12-19T10:00:00.000Z',
      kind: 'pages',
      findings: suggestions(o.suggestions),
      coverage: {
        offered, widths: [375], runWidths: [375], notReviewable: [], leftOut, leftOutMore: o.leftOutMore ?? 0,
        // the same route twice must count once
        ...(o.reviewedRoutes === undefined ? {} : { reviewed: [...offered.slice(0, o.reviewedRoutes), ...offered.slice(0, 1)].map((e) => ({ route: e.route })) }),
      },
    };
  }
  const oldReview = (n: number): Review => ({ reviewer, ingestedAt: '2026-12-01T10:00:00.000Z', findings: suggestions(n) });
  const judgeOnlyReview = (): Review => ({ reviewer, ingestedAt: '2026-12-19T10:00:00.000Z', kind: 'judge-only', findings: [] });
  const notRun = (reason: 'unattended' | 'declined'): NonNullable<Report['reviewStatus']> => ({ state: 'not-run', reason, recordedAt: '2026-12-19T10:00:00.000Z' });
  const reportWith = (part: Partial<Report>): Report => report([], part);

  it.each([
    [{ review: pagesReview({ offered: 25, leftOut: 8, suggestions: 4 }) }, 'AI review (advisory): 25 routes in the pack, 4 suggestions; 8 more routes were not in the pack'],
    [{ review: pagesReview({ offered: 25, leftOut: 0, suggestions: 1, reviewedRoutes: 23 }) }, 'AI review (advisory): 23 of 25 routes in the pack reviewed (as reported by the reviewer), 1 suggestion'],
    [{ review: pagesReview({ offered: 4, urls: 12, leftOut: 1, suggestions: 0 }) }, 'AI review (advisory): 4 routes in the pack (12 URLs), 0 suggestions; 1 more route was not in the pack'],
    [{ review: pagesReview({ offered: 4, urls: 12, suggestions: 2, reviewedRoutes: 3 }) }, 'AI review (advisory): 3 of 4 routes in the pack (12 URLs) reviewed (as reported by the reviewer), 2 suggestions'],
    [{ review: pagesReview({ offered: 3, leftOut: 2, leftOutMore: 5, suggestions: 1 }) }, 'AI review (advisory): 3 routes in the pack, 1 suggestion; 7 more routes were not in the pack'],
    [{ review: pagesReview({ offered: 1, suggestions: 1 }) }, 'AI review (advisory): 1 route in the pack, 1 suggestion'],
    [{ review: oldReview(3) }, 'AI review (advisory): 3 suggestions'],
    [{ review: judgeOnlyReview() }, 'AI review (advisory): spec rules judged, pages not reviewed'],
    [{ review: judgeOnlyReview(), reviewStatus: notRun('declined') }, 'AI review (advisory): spec rules judged, pages not reviewed (declined)'], // F8: as the Review tab says it
    [{ review: judgeOnlyReview(), reviewStatus: notRun('unattended') }, 'AI review (advisory): spec rules judged, pages not reviewed'],
    [{ reviewStatus: notRun('unattended') }, 'AI review (advisory): not run (no one to approve sending pages)'],
    [{ reviewStatus: notRun('declined') }, 'AI review (advisory): not run (declined)'],
  ])('renderReviewLine(%j) is %s', (part, line) => expect(renderReviewLine(reportWith(part))).toBe(line));

  it('a report with no review and no status has no line and no markers', () => {
    expect(renderReviewLine(reportWith({}))).toBeNull();
    const md = renderMarkdown(reportWith({}));
    expect(md).not.toContain(REVIEW_START);
    expect(md).not.toContain(REVIEW_END);
  });

  it('the line never claims a count the reviewer did not report', () => {
    const line = renderReviewLine(reportWith({ review: pagesReview({ offered: 25, leftOut: 0, suggestions: 4 }) }))!;
    expect(line).not.toMatch(/reviewed|\d+ of \d+/);
  });

  it('renderMarkdown puts the markers and the line right after the summary sentence, before the table', () => {
    const md = renderMarkdown(reportWith({ review: pagesReview({ offered: 2, suggestions: 1 }) }), { runUrl: 'https://ci.example/run/1' });
    const lines = md.split('\n');
    const start = lines.indexOf(REVIEW_START);
    expect(lines[start - 2]).toMatch(/^\*\*No gating findings\.\*\* Crawl of /);
    expect(lines.slice(start, start + 3)).toEqual([REVIEW_START, 'AI review (advisory): 2 routes in the pack, 1 suggestion', REVIEW_END]);
    expect(lines.findIndex((l) => l.startsWith('Full report,'))).toBeGreaterThan(start);
  });

  it('a size cut never keeps one marker without the other', () => {
    const md = renderMarkdown(reportWith({ review: pagesReview({ offered: 2, suggestions: 1 }), warnings: Array.from({ length: 400 }, (_, i) => `warning ${i} ${'x'.repeat(200)}`) }), { maxRows: 400 });
    expect(md.split(REVIEW_START).length).toBe(md.split(REVIEW_END).length);
  });

  describe('spliceReview', () => {
    const between = /<!-- smokejumper:review:start -->[\s\S]*<!-- smokejumper:review:end -->/;
    it('replaces only what is between the markers', () => {
      const before = renderMarkdown(reportWith({ reviewStatus: notRun('declined') }));
      const after = spliceReview(before, 'AI review (advisory): 2 routes in the pack, 0 suggestions');
      expect(after.replace(between, '')).toBe(before.replace(between, ''));
      expect(after).toContain('2 routes in the pack, 0 suggestions');
      expect(after).not.toContain('not run (declined)');
    });
    it('inserts the markers where renderMarkdown writes them, so a render and a splice agree byte for byte', () => {
      const plain = renderMarkdown(reportWith({}), { runUrl: 'https://ci.example/run/1' });
      const rich = reportWith({ review: pagesReview({ offered: 3, suggestions: 2 }) });
      expect(spliceReview(plain, renderReviewLine(rich))).toBe(renderMarkdown(rich, { runUrl: 'https://ci.example/run/1' }));
    });
    it('removes both markers and the line for null, and the rest is byte for byte the same', () => {
      const plain = renderMarkdown(reportWith({}));
      const withLine = renderMarkdown(reportWith({ reviewStatus: notRun('declined') }));
      expect(spliceReview(withLine, null)).toBe(plain);
      expect(spliceReview(plain, null)).toBe(plain);
    });
    it('twice with different lines is the same as once with the last', () => {
      const plain = renderMarkdown(reportWith({}));
      expect(spliceReview(spliceReview(plain, 'AI review (advisory): a'), 'AI review (advisory): b')).toBe(spliceReview(plain, 'AI review (advisory): b'));
    });
    it('leaves an anomalies block and a draft untouched', () => {
      const withAnomalies = renderMarkdown(reportWith({ analysis: { reviewer, ingestedAt: '2026-12-19T10:00:00.000Z', compare: null, anomalies: [] } }));
      const after = spliceReview(withAnomalies, 'AI review (advisory): x');
      expect(spliceReview(after, null)).toBe(withAnomalies);
      expect(after.indexOf(REVIEW_START)).toBeLessThan(after.indexOf(ANOMALIES_START));
    });
    it('a summary with no summary sentence (not written by smokejumper) gets the block at the end', () => {
      expect(spliceReview('<!-- the PR comment body -->\n', 'L')).toBe(`<!-- the PR comment body -->\n\n${REVIEW_START}\nL\n${REVIEW_END}\n`);
    });
  });
});

describe('renderMarkdown: the commit, the dirty tree and the app version (D346, D347)', () => {
  const COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  type RunGit = NonNullable<NonNullable<Report['run']['git']>>;
  const git = (over: Partial<RunGit> = {}): RunGit => ({ commit: COMMIT, branch: 'main', dirty: false, changedFiles: 0, ...over });
  const withRun = (part: Partial<Report['run']>): Report => {
    const base = report([]);
    return { ...base, run: { ...base.run, ...part } };
  };
  /** The block this feature adds: the first line after the summary paragraph that starts with `Commit` or `App version`. */
  const block = (md: string): string | undefined => md.split('\n').find((l) => l.startsWith('Commit `') || l.startsWith('Commit ``') || l.startsWith('App version '));
  /** The text with every inline code span cut out: what is left is what GitHub would read as Markdown. */
  const outsideSpans = (line: string): string => line.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '');

  it.each([
    ['clean, on a branch', { git: git() }, 'Commit `a1b2c3d` on `main`.'],
    ['dirty, 3 files', { git: git({ dirty: true, changedFiles: 3 }) }, 'Commit `a1b2c3d` on `main`, **dirty: 3 files were not committed**.'],
    ['dirty, 1 file', { git: git({ dirty: true, changedFiles: 1 }) }, 'Commit `a1b2c3d` on `main`, **dirty: 1 file was not committed**.'],
    ['detached', { git: git({ branch: null }) }, 'Commit `a1b2c3d` (detached).'],
    ['detached and dirty', { git: git({ branch: null, dirty: true, changedFiles: 2 }) }, 'Commit `a1b2c3d` (detached), **dirty: 2 files were not committed**.'],
    ['the dirty read failed', { git: git({ dirty: null, changedFiles: null }) }, 'Commit `a1b2c3d` on `main` (uncommitted changes were not checked).'],
    ['dirty and one git-lfs file not compared', { git: git({ dirty: true, changedFiles: 1, notCompared: 1 }) }, 'Commit `a1b2c3d` on `main`, **dirty: 1 file was not committed**, and 1 git-lfs file was not compared.'],
    ['dirty and two git-lfs files not compared', { git: git({ dirty: true, changedFiles: 3, notCompared: 2 }) }, 'Commit `a1b2c3d` on `main`, **dirty: 3 files were not committed**, and 2 git-lfs files were not compared.'],
    ['only git-lfs files modified', { git: git({ dirty: null, changedFiles: null, notCompared: 4 }) }, 'Commit `a1b2c3d` on `main` (uncommitted changes were not checked: 4 git-lfs files were not compared).'],
    ['only one git-lfs file modified', { git: git({ dirty: null, changedFiles: null, notCompared: 1 }) }, 'Commit `a1b2c3d` on `main` (uncommitted changes were not checked: 1 git-lfs file was not compared).'],
    ['clean tree has no clause', { git: git({ dirty: false, changedFiles: 0 }) }, 'Commit `a1b2c3d` on `main`.'],
    ['app from a code source', { app: { version: '1.4.2', source: 'package.json' } }, 'App version `1.4.2` (from package.json).'],
    ['app from the environment', { app: { version: '1.4.2', source: 'env' } }, 'App version `1.4.2` (from SMOKEJUMPER_APP_VERSION).'],
    ['app from a header', { app: { version: '1.4.2', source: 'header' } }, 'App version `1.4.2` (from the x-app-version header).'],
    ['app read by the AI review', { app: { version: '2.14.0', source: 'ai' } }, 'App version `2.14.0` (read from the page by the AI review, not verified).'],
    ['commit and app together', { git: git(), app: { version: '1.4.2', source: 'config' } }, 'Commit `a1b2c3d` on `main`. App version `1.4.2` (from the config).'],
    ['app with git null', { git: null, gitReason: 'not-a-repo' as const, app: { version: '1.4.2', source: 'meta' } }, 'App version `1.4.2` (from a meta tag of the page).'],
  ] as const)('says %s', (_label, part, line) => {
    const md = renderMarkdown(withRun(part as Partial<Report['run']>));
    expect(block(md)).toBe(line);
    // right after the summary paragraph (a blank line between), and above the findings and the footer
    const lines = md.split('\n');
    const at = lines.indexOf(line);
    expect(lines[at - 2]).toMatch(/^\*\*No gating findings\.\*\* Crawl of /);
    expect(lines[at - 1]).toBe('');
  });

  it('the first 7 characters of the commit, and a 64-character commit as well', () => {
    expect(block(renderMarkdown(withRun({ git: git({ commit: 'f'.repeat(64) }) })))).toBe('Commit `fffffff` on `main`.');
  });

  it.each([
    ['no keys', {}],
    ['git null and no app', { git: null }],
    ['only a reason', { gitReason: 'not-a-repo' as const }],
  ])('a report with %s has no block and renders byte for byte as without the keys', (_label, part) => {
    const plain = renderMarkdown(report([]));
    const md = renderMarkdown(withRun(part as Partial<Report['run']>));
    expect(md).toBe(plain);
    expect(block(md)).toBeUndefined();
  });

  it('puts the block after the review line, so a render with a review and a splice into a render without one agree byte for byte', () => {
    const run = { git: git({ dirty: true, changedFiles: 2 }), app: { version: '1.4.2', source: 'env' } } as const;
    const plain = renderMarkdown(withRun(run), { runUrl: 'https://ci.example/run/1' });
    const rich: Report = { ...withRun(run), reviewStatus: { state: 'not-run', reason: 'declined', recordedAt: '2026-12-19T10:00:00.000Z' } };
    expect(spliceReview(plain, renderReviewLine(rich))).toBe(renderMarkdown(rich, { runUrl: 'https://ci.example/run/1' }));
  });

  describe('a value from the report never leaves its code span', () => {
    const evil = 'x`](http://evil) @team';
    it('control: the branch main is one code span', () => {
      const line = block(renderMarkdown(withRun({ git: git() }))) as string;
      expect(line).toContain('on `main`');
      expect(outsideSpans(line)).toBe('Commit  on .');
    });
    it('a branch with a backtick, a link and a mention renders in one code span', () => {
      const line = block(renderMarkdown(withRun({ git: git({ branch: evil }) }))) as string;
      expect(line).toBe('Commit `a1b2c3d` on `` x`](http://evil) @team ``.');
      expect(outsideSpans(line)).toBe('Commit  on .');
      expect(outsideSpans(line)).not.toContain('](');
      expect(outsideSpans(line)).not.toContain('@team');
    });
    it('an app version with a backtick, a link and a mention (an object that did not come through the schema) renders in one code span', () => {
      const line = block(renderMarkdown(withRun({ app: { version: `${evil}`, source: 'ai' } }))) as string;
      expect(line).toBe('App version `` x`](http://evil) @team `` (read from the page by the AI review, not verified).');
      expect(outsideSpans(line)).toBe('App version  (read from the page by the AI review, not verified).');
    });
    it('a commit that starts with a backtick and a mention renders in one code span', () => {
      const line = block(renderMarkdown(withRun({ git: git({ commit: 'a` @team0123456789' }) }))) as string;
      expect(line).toBe('Commit `` a` @tea `` on `main`.');
      expect(outsideSpans(line)).toBe('Commit  on .');
    });
    it('an empty branch (a name of only bidi controls, emptied by the one-line pass) is still a closed span that cannot pair with a later fence', () => {
      const line = block(renderMarkdown(withRun({ git: git({ branch: '' }), app: { version: 'v`1', source: 'ai' } }))) as string;
      expect(line).toBe('Commit `a1b2c3d` on ` `. App version `` v`1 `` (read from the page by the AI review, not verified).');
      expect(outsideSpans(line)).toBe('Commit  on . App version  (read from the page by the AI review, not verified).');
    });
    it('an empty app version is a closed span as well', () => {
      const line = block(renderMarkdown(withRun({ app: { version: '', source: 'ai' } }))) as string;
      expect(line).toBe('App version ` ` (read from the page by the AI review, not verified).');
    });
    it('a newline or a control character in a value cannot start a new line of the comment', () => {
      const md = renderMarkdown(withRun({ git: git({ branch: 'dev\n::error::pwned\u001b[31m' }), app: { version: '1.0\n# heading', source: 'ai' } }));
      const line = block(md) as string;
      expect(line).toBe('Commit `a1b2c3d` on `dev ::error::pwned[31m`. App version `1.0 # heading` (read from the page by the AI review, not verified).');
      expect(md.split('\n').some((l) => l.startsWith('::') || l.startsWith('# heading'))).toBe(false);
    });
  });
});
