import { describe, expect, it } from 'vitest';
import { ReportSchema, type Finding, type ReviewFinding, type StoredReviewJudgment } from '@smokejumper/core';
import { renderHtml, renderJson } from '../src/index';
import { finding, pageScripts, report } from './helpers';

describe('renderJson', () => {
  it('produces 2-space JSON with a trailing newline that parses with ReportSchema', () => {
    const text = renderJson(report());
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toContain('\n  "schemaVersion": 1');
    expect(ReportSchema.safeParse(JSON.parse(text)).success).toBe(true);
  });
  it('refuses an invalid report', () => {
    const bad = { ...report(), schemaVersion: 2 } as never;
    expect(() => renderJson(bad)).toThrow();
  });
});

describe('renderHtml', () => {
  it('escapes dynamic strings in text and attributes', () => {
    const html = renderHtml(
      report([
        finding({
          message: '<script>alert(1)</script>',
          selector: 'a[href="x"]"><img src=x onerror=alert(1)>',
          route: '/<b>bold</b>',
          evidence: { screenshot: 'screenshots/"><svg onload=alert(1)>.png' },
        }),
      ]),
    );
    expect(pageScripts(html).rest).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<b>bold');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;');
  });

  /** The page loads nothing from the network; a plain `<a href>` to an https page (the axe rule help) is a link, not a load. */
  function expectNoRemoteResource(html: string): void {
    expect(html).not.toMatch(/(?:src|action|poster|srcset)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
  }

  it('loads no remote resource: no src, stylesheet, script, import or form target', () => {
    const html = renderHtml(report([finding(), finding({ id: 'x2', fingerprint: 'x2'.padEnd(64, '1'), request: { method: 'GET', url: 'http://localhost:3100/api/x', status: 404 } })]));
    expectNoRemoteResource(html);
  });

  // Real a11y findings carry details.helpUrl, so a real report has an https <a href>. That link is allowed; the
  // invariant above is about resources the page loads.
  it('still loads no remote resource when an a11y finding brings an https rule-help link', () => {
    const url = 'https://dequeuniversity.com/rules/axe/4.10/image-alt';
    const html = renderHtml(report([finding({ source: 'a11y', details: { helpUrl: url } })]));
    expect(html).toContain(`<a href="${url}" rel="noopener noreferrer">rule help</a>`);
    expectNoRemoteResource(html);
  });

  // The narrowed check must still catch what it names (a check that nothing can fail proves nothing).
  it.each([
    ['an image', '<img src="https://cdn.example/a.png">'],
    ['a protocol-relative script source', '<script src="//cdn.example/a.js"></script>'],
    ['a form target', '<form action="http://collector.example/x">'],
    ['a video poster', '<video poster="https://cdn.example/p.png">'],
    ['a stylesheet link', '<link rel="stylesheet" href="https://cdn.example/a.css">'],
    ['a css url()', '<style>a{background:url(https://cdn.example/a.png)}</style>'],
    ['a css @import', '<style>@import "a.css";</style>'],
  ])('the invariant fails for %s', (_label, fragment) => {
    expect(() => expectNoRemoteResource(`<body>${fragment}</body>`)).toThrow();
  });

  it('lists every finding', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      finding({ id: `id${String(i).padStart(10, '0')}`, fingerprint: `${i}`.padEnd(64, 'f'), message: `message number ${i}` }),
    );
    const html = renderHtml(report(many));
    for (const f of many) {
      expect(html).toContain(f.id);
      expect(html).toContain(f.message);
    }
  });

  it('links evidence relatively', () => {
    const html = renderHtml(report([finding({ evidence: { screenshot: 'screenshots/a b@375.png', trace: 'traces/t.zip', requestLog: 'requests/r.json' } })]));
    expect(html).toContain('href="screenshots/a%20b@375.png"');
    expect(html).toContain('href="traces/t.zip"');
    expect(html).toContain('href="requests/r.json"');
    expect(html).not.toMatch(/href="\//);
  });

  it('is a labelled, accessible document with the verdict in text', () => {
    const fail = renderHtml(report());
    expect(fail).toContain('<html lang="en">');
    expect(fail).toContain('<main');
    expect((fail.match(/<h1\b/g) ?? []).length).toBe(1);
    expect(fail).toContain('FAIL');
    expect(fail).toContain('<caption>');
    expect(fail).toContain('scope="col"');
    expect(renderHtml(report([], { summary: { ...report([]).summary, exitCode: 0 } }))).toContain('PASS');
    expect(renderHtml(report([], { summary: { ...report([]).summary, exitCode: 3 } }))).toContain('INCOMPLETE');
  });

  it('a crashed run (exit code 2) reads INCOMPLETE, never PASS, even when a finding gates', () => {
    const base = report();
    const crashed = renderHtml({ ...base, summary: { ...base.summary, exitCode: 2 } });
    expect(crashed).toContain('INCOMPLETE');
    expect(crashed).not.toContain('>PASS<');
    expect(crashed).not.toContain('>FAIL<');
  });

  it('shows which checks did not complete on a page row (D140)', () => {
    const base = report([]);
    const html = renderHtml({
      ...base,
      summary: { ...base.summary, exitCode: 3 },
      pages: [{ ...base.pages[0]!, incomplete: ['console', 'a11y'] }],
    });
    expect(html).toContain('incomplete: console, a11y');
    expect(renderHtml(base)).not.toContain('incomplete:');
  });

  it('links the full-page screenshot on a page row, relative and escaped, and none when the page has none', () => {
    const base = report([]);
    const withFull = renderHtml({ ...base, pages: [{ ...base.pages[0]!, screenshot: 'screenshots/a b@375.png', screenshotFull: 'screenshots/a b@375-full.png' }] });
    expect(withFull).toContain('<a href="screenshots/a%20b@375.png">screenshot</a> · <a href="screenshots/a%20b@375-full.png">full page</a>');
    const without = renderHtml({ ...base, pages: [{ ...base.pages[0]!, screenshot: 'screenshots/a@375.png' }] });
    expect(without).toContain('>screenshot</a>');
    expect(without).not.toContain('full page');
  });

  it('shows a Lighthouse (advisory) section with the scores as 0 to 100 only when a page has a Lighthouse run', () => {
    const base = report([]);
    const lighthouse = {
      formFactor: 'mobile' as const,
      scores: { performance: 0.61, accessibility: 1, bestPractices: null, seo: 0.9 },
      opportunities: [{ id: 'render-blocking-resources', title: 'Eliminate <b>render-blocking</b> resources', savingsMs: 900 }],
      report: 'lighthouse/a b@375.json',
    };
    const html = renderHtml({ ...base, pages: [{ ...base.pages[0]!, route: '/shop', lighthouse }] });
    expect(html).toContain('Lighthouse (advisory)');
    expect(html).toContain('<td>61</td><td>100</td><td>n/a</td><td>90</td>');
    expect(html).toContain('Eliminate &lt;b&gt;render-blocking&lt;/b&gt; resources (900 ms)');
    expect(html).toContain('<a href="lighthouse/a%20b@375.json">report</a>');
    expect(html).toContain('One Lighthouse run per route, not a median: scores vary between runs. Never gating.');
    // control: the same report without a Lighthouse entry has no such section
    const without = renderHtml(base);
    expect(without).not.toContain('Lighthouse');
  });

  it('prints the model cost with four decimals, never a raw float', () => {
    const base = report([]);
    const html = renderHtml({ ...base, summary: { ...base.summary, modelCalls: 3, costUsd: 0.1 + 0.2 } });
    expect(html).toContain('$0.3000');
    expect(html).not.toContain('0.30000000000000004');
  });

  it('prints vitals with their units and says not measured for a null one', () => {
    const html = renderHtml(report());
    expect(html).toContain('LCP 120 ms');
    expect(html).toContain('CLS 0');
    expect(html).toContain('INP not measured');
    expect(html).toContain('TTFB 5 ms');
    const { rest } = pageScripts(html);
    expect(rest).not.toContain('n/a');
    expect(rest).not.toContain('null');
  });

  it('lists new routes and the drafts written for them, linked relative to the run directory', () => {
    const html = renderHtml(
      report([], {
        newRoutes: ['/pricing', '/about'],
        drafts: [{ route: '/pricing', file: 'drafts/pricing.md', drafted: 'skeleton' }],
      }),
    );
    expect(html).toContain('<code>/pricing</code>');
    expect(html).toContain('<code>/about</code>');
    expect(html).toContain('href="drafts/pricing.md"');
    expect(html).toContain('skeleton');
    const none = renderHtml(report([]));
    expect(none).not.toContain('New routes');
    expect(none).not.toContain('Drafts');
  });

  it('shows the proposed expectation and an expectation error of a flow, escaped', () => {
    const html = renderHtml(
      report([], {
        flows: [
          {
            specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 375, status: 'failed', attempts: 1,
            steps: [], modelCalls: 1, durationMs: 10,
            expect: { text: 'Order confirmed', status: 'failed', proposed: { selector: '<h1>', text: 'Thanks' }, error: 'No heading matched' },
          },
        ],
      }),
    );
    expect(html).toContain('Proposed expectation');
    expect(html).toContain('&quot;text&quot;: &quot;Thanks&quot;');
    expect(html).toContain('&lt;h1&gt;');
    expect(html).not.toContain('<h1>"');
    expect(html).toContain('No heading matched');
  });

  it('links a judgment screenshot', () => {
    const html = renderHtml(
      report([], {
        judgments: [{ specId: 'a', route: '/a', invariant: 'Looks right', verdict: 'unsure', reason: 'Hard to tell', evidence: { screenshot: 'judge/a b.png' } }],
      }),
    );
    expect(html).toContain('href="judge/a%20b.png"');
  });

  it('links the axe rule help for an https helpUrl and ignores any other scheme', () => {
    const url = 'https://dequeuniversity.com/rules/axe/4.10/image-alt';
    const linked = renderHtml(report([finding({ source: 'a11y', details: { helpUrl: url } })]));
    expect(linked).toContain(`href="${url}"`);
    expect(linked).toContain('rel="noopener noreferrer"');
    const unsafe = renderHtml(report([finding({ source: 'a11y', details: { helpUrl: 'javascript:alert(1)' } })]));
    expect(unsafe).not.toContain('javascript:');
    expect(renderHtml(report([finding({ details: { helpUrl: 42 } })]))).not.toContain('rule help');
  });

  it('gives every trace a show-trace command to copy, with a note that it runs from the run folder', () => {
    const html = renderHtml(report());
    expect(html).toContain('<span class="muted">From the run folder (the one that holds report.html):</span><br><code>npx playwright show-trace traces/products@375.zip</code>');
  });

  it('gives evidence without a trace no show-trace hint and no run-folder note (control)', () => {
    const html = renderHtml(report([finding({ evidence: { screenshot: 'screenshots/a.png' } })], { pages: [] }));
    expect(html).toContain('href="screenshots/a.png"');
    expect(html).not.toContain('show-trace');
    expect(html).not.toContain('From the run folder');
  });

  it('shows the gating findings as cards before the full table, and only those', () => {
    const html = renderHtml(
      report([
        finding({ id: 'gate000000001', message: 'gating message one', gating: true }),
        finding({ id: 'base000000002', fingerprint: 'b'.repeat(64), message: 'baseline message two', gating: false, status: 'baseline' }),
      ]),
    );
    const tableAt = html.indexOf('<table><caption>2 findings');
    expect(tableAt).toBeGreaterThan(-1);
    const before = html.slice(0, tableAt);
    expect(before).toContain('gating message one');
    expect(before).not.toContain('baseline message two');
    expect(html.slice(tableAt)).toContain('baseline message two');
  });

  it('says there is nothing gating when no finding gates', () => {
    const html = renderHtml(report([finding({ gating: false, status: 'baseline' })]));
    expect(html).toContain('No gating findings.');
  });

  /** The "Needs attention" section: what the first screen says before the summary. */
  const attention = (html: string): string => /<section aria-labelledby="h-needs-attention">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';

  it('names the cause on the first screen of an incomplete run (exit 3): a flow that needs a model', () => {
    const base = report([]);
    const html = renderHtml({ ...base, summary: { ...base.summary, exitCode: 3, flows: { ...base.summary.flows, skipped: 1, needModel: 1 } } });
    expect(attention(html)).toContain('<p>No gating findings, but 1 flow needs a model or a cached action.</p>');
  });

  it('joins several causes of an incomplete run like the PR comment does', () => {
    const base = report([]);
    const html = renderHtml({
      ...base,
      summary: { ...base.summary, exitCode: 3, budgetExhausted: true, flows: { ...base.summary.flows, needModel: 2 } },
      pages: [{ ...base.pages[0]!, incomplete: ['console'] }],
    });
    expect(attention(html)).toContain(
      '<p>No gating findings, but the budget ran out before the run completed, 1 page pass had a check that did not complete and 2 flows need a model or a cached action.</p>',
    );
  });

  it('names the crash on the first screen of a crashed run (exit 2), escaped, before any gating card', () => {
    const base = report([finding({ message: 'gating card text' })]);
    const html = renderHtml({
      ...base,
      summary: { ...base.summary, exitCode: 2 },
      warnings: ['run stopped early: browser <b>closed</b>'],
    });
    const text = attention(html);
    expect(text).toContain('<p>The run stopped early after an error: browser &lt;b&gt;closed&lt;/b&gt;.</p>');
    expect(text.indexOf('The run stopped early')).toBeLessThan(text.indexOf('gating card text'));
    expect(text).not.toContain('<b>');
  });

  it('points a crashed run without a crash warning at the warnings', () => {
    const base = report([]);
    expect(attention(renderHtml({ ...base, summary: { ...base.summary, exitCode: 2 } }))).toContain('<p>The run stopped early after an error: see the warnings.</p>');
  });

  it.each([
    ['exit 0 with nothing found', report([])],
    ['exit 0 with a baseline finding', report([finding({ gating: false, status: 'baseline' })])],
  ])('keeps exactly "No gating findings." for %s', (_label, r) => {
    expect(attention(renderHtml(r))).toBe('<h2 id="h-needs-attention">Needs attention</h2><p>No gating findings.</p>');
  });

  it('counts failed flows and failed judgments in the header', () => {
    const base = report([]);
    const html = renderHtml({
      ...base,
      summary: { ...base.summary, flows: { passed: 1, healed: 0, failed: 2, skipped: 0 }, judgments: { pass: 0, fail: 3, unsure: 0, skipped: 0 } },
    });
    const counts = /<ul class="counts"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
    expect(counts).toContain('<li><strong>2</strong> flows failed</li>');
    expect(counts).toContain('<li><strong>3</strong> judgments failed (advisory)</li>');
    // the old counts are still there
    expect(counts).toContain('<li><strong>0</strong> gating</li>');
    expect(counts).toContain('<li><strong>1</strong> pages</li>');
  });

  describe('a flow that passed only on a retry', () => {
    const passedFlow = (flaky?: boolean) => ({
      specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 1440, status: 'passed' as const, attempts: flaky ? 2 : 1,
      ...(flaky === undefined ? {} : { flaky }), steps: [], modelCalls: 0, durationMs: 10,
    });
    const flowRow = (html: string): string => /<tr><td><code>\/checkout<\/code><\/td>[\s\S]*?<\/tr>/.exec(html)?.[0] ?? '';

    it('shows the flaky marker next to the status', () => {
      expect(flowRow(renderHtml(report([], { flows: [passedFlow(true)] })))).toContain('<td>passed <span class="muted">(flaky: passed on a retry)</span></td>');
    });

    it.each([['no flaky field', undefined], ['flaky false', false]])('shows a plain status with %s (control)', (_label, flaky) => {
      const row = flowRow(renderHtml(report([], { flows: [passedFlow(flaky)] })));
      expect(row).toContain('<td>passed</td>');
      expect(row).not.toContain('flaky');
    });
  });

  describe('a finding group whose members differ in status', () => {
    const group = (over: Partial<Finding>) => finding({ groupKey: 'g'.repeat(64), gating: false, ...over });
    const reason = { pattern: '.legal', reason: 'accepted by the design team' };

    it('does not show the first member suppression note on a row whose status is new', () => {
      const html = renderHtml(
        report([
          group({ id: 'sup000000001', route: '/a', status: 'suppressed', suppression: reason }),
          group({ id: 'new000000002', route: '/b', status: 'new' }),
        ]),
      );
      expect(html).toContain('<tr id="finding-sup000000001"><td>high</td><td>new</td>');
      expect(html).not.toContain('suppressed:');
      expect(html).not.toContain('accepted by the design team');
    });

    it('still shows the note when every member of the group is suppressed (control)', () => {
      const html = renderHtml(
        report([
          group({ id: 'sup000000001', route: '/a', status: 'suppressed', suppression: reason }),
          group({ id: 'sup000000002', route: '/b', status: 'suppressed', suppression: reason }),
        ]),
      );
      expect(html).toContain('<td>suppressed</td>');
      expect(html).toContain('<span class="muted">suppressed: accepted by the design team</span>');
    });
  });

  describe('the AI review section', () => {
    const reviewed = (findings: ReviewFinding[]) =>
      renderHtml(report([], { review: { reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, ingestedAt: '2026-12-10T09:00:00.000Z', findings } }));
    const typo: ReviewFinding = {
      route: '/pricing',
      viewport: 375,
      category: 'wording',
      severity: 'medium',
      confidence: 'high',
      title: 'Typo in the heading',
      detail: 'The h1 reads "Pricng"',
      evidence: 'heading "Pricng that scales"',
      suggestion: 'Write "Pricing"',
    };

    it('renders no review section for a report without a review', () => {
      const html = renderHtml(report([]));
      expect(html).not.toContain('AI review');
    });

    it('titles the section, says it is advisory and names the reviewer', () => {
      const html = reviewed([typo]);
      expect(html).toContain('>AI review (advisory)</h2>');
      expect(html).toContain('Advisory only; never gating.');
      expect(html).toContain('claude-haiku-5-5');
      expect(html).toContain('claude-code');
      expect(html).toContain('2026-12-10T09:00:00.000Z');
    });

    it('puts the section after the judgments', () => {
      const html = renderHtml(
        report([], {
          judgments: [{ specId: 'a', route: '/a', invariant: 'Looks right', verdict: 'pass', reason: 'ok', evidence: {} }],
          review: { reviewer: {}, ingestedAt: '2026-12-10T09:00:00.000Z', findings: [typo] },
        }),
      );
      expect(html.indexOf('>Judgments</h2>')).toBeGreaterThan(-1);
      expect(html.indexOf('>AI review (advisory)</h2>')).toBeGreaterThan(html.indexOf('>Judgments</h2>'));
    });

    it('renders one row per finding with route, one kind cell, title, detail and evidence', () => {
      const second: ReviewFinding = { ...typo, route: '/about', category: 'layout', severity: 'low', confidence: 'low', title: 'Cards misaligned' };
      const html = reviewed([typo, second]);
      const body = html.slice(html.indexOf('>AI review (advisory)</h2>'));
      expect(body.match(/<tbody>.*?<\/tbody>/s)?.[0].match(/<tr>/g)).toHaveLength(2);
      expect(body).toContain('<td class="nowrap"><code>/pricing</code></td><td class="nowrap">wording · medium · high conf · 375 px</td>');
      expect(body).toContain('<td class="nowrap"><code>/about</code></td><td class="nowrap">layout · low · low conf · 375 px</td>');
      expect(body).toContain('<thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Detail</th><th scope="col">Evidence</th></tr></thead>');
      expect(body).toContain('<td class="review-text">Typo in the heading</td>');
      expect(body).toContain('<td class="review-text">The h1 reads &quot;Pricng&quot;<p>Suggestion: Write &quot;Pricing&quot;</p></td><td class="review-text">heading &quot;Pricng that scales&quot;</td>');
      expect(body).toContain('The h1 reads &quot;Pricng&quot;');
      expect(body).toContain('heading &quot;Pricng that scales&quot;');
      expect(body).toContain('Write &quot;Pricing&quot;');
    });

    // field test: at 1280 px the narrow columns wrapped one or two letters per line ("Ro ute", "me diu m", "/te lem etr y/")
    // because `code` breaks anywhere and the page lets any word break, which also shrinks a column to one letter. A real
    // browser at 1280 px (a scratch render, read by eye) showed the short cells, the Route and Kind headers of a table
    // whose routes are all short, and the Title column all had to be protected; the markup below is what does that.
    it('keeps the route and kind cells and their headers from wrapping, and gives the text cells a minimum width that breaks only at spaces', () => {
      const html = reviewed([typo, { ...typo, route: '/telemetry/', viewport: 1440, severity: 'high', confidence: 'medium' }]);
      const body = html.slice(html.indexOf('>AI review (advisory)</h2>'));
      const rows = body.match(/<tbody>.*?<\/tbody>/s)?.[0].match(/<tr>.*?<\/tr>/g) ?? [];
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.startsWith('<tr><td class="nowrap"><code>'), row).toBe(true);
        expect(row.match(/<td class="review-text">/g), row).toHaveLength(3);
      }
      expect(rows[1]).toContain('<td class="nowrap"><code>/telemetry/</code></td><td class="nowrap">wording · high · medium conf · 1440 px</td>');
      expect(html).toContain('.nowrap{white-space:nowrap}');
      expect(html).toContain('.review-text{min-width:11rem;overflow-wrap:break-word}');
    });

    it('leaves the findings and judgments tables as they were: no nowrap or review-text cell outside the review section', () => {
      const html = renderHtml(
        report([finding()], { judgments: [{ specId: 'a', route: '/a', invariant: 'Looks right', verdict: 'pass', reason: 'ok', evidence: {} }] }),
      );
      const body = html.slice(html.indexOf('</style>'));
      expect(body).not.toContain('class="nowrap"');
      expect(body).not.toContain('class="review-text"');
      expect(body).toContain('>Judgments</h2>'); // positive control: the judgments table is rendered
      expect(body).toContain('<table><caption>1 findings in 1 row');
    });

    it('says so when the review has no findings', () => {
      expect(reviewed([])).toContain('The reviewer found nothing to report.');
    });

    it('escapes every text the reviewer wrote', () => {
      const html = reviewed([{ ...typo, route: '/pricing', title: '<script>alert(1)</script>', detail: '<img src=x onerror=alert(1)>', evidence: '"><b>x</b>', suggestion: '<i>y</i>' }]);
      expect(html).not.toContain('<script>alert(1)');
      expect(html).not.toContain('<img src=x');
      expect(html).not.toContain('<b>x</b>');
      expect(html).not.toContain('<i>y</i>');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    describe('agent judgments', () => {
      const judged: StoredReviewJudgment[] = [
        { specId: 'checkout', route: '/checkout', invariant: 'Total is <script>alert(1)</script> the sum', verdict: 'fail', reason: 'Shipping "missing"', evidence: 'total 40.00 & no <b>shipping</b>' },
      ];
      const cliJudgments = [{ specId: 'a', route: '/a', invariant: 'Looks right', verdict: 'pass' as const, reason: 'ok', evidence: {} }];
      const withReview = (judgments?: StoredReviewJudgment[], findings: ReviewFinding[] = [typo]) =>
        renderHtml(report([], { judgments: cliJudgments, review: { reviewer: { model: 'm' }, ingestedAt: '2026-12-10T09:00:00.000Z', findings, ...(judgments === undefined ? {} : { judgments }) } }));
      const sectionOf = (html: string, title: string) => html.slice(Math.max(0, html.indexOf(`>${title}</h2>`))).match(/^.*?<\/section>/s)?.[0] ?? '';

      it('lists agent judgments after the findings, escaped, and leaves the Judgments section alone', () => {
        const html = withReview(judged);
        const review = sectionOf(html, 'AI review (advisory)');
        expect(review).toContain('<table><caption>1 verdict');
        expect(review).toContain(
          '<tr><td class="nowrap"><code>/checkout</code></td><td class="review-text">Total is &lt;script&gt;alert(1)&lt;/script&gt; the sum</td><td class="nowrap">fail</td><td class="review-text">Shipping &quot;missing&quot;</td><td class="review-text">total 40.00 &amp; no &lt;b&gt;shipping&lt;/b&gt;</td></tr>',
        );
        expect(review).toContain('<th scope="col" class="nowrap">Route</th><th scope="col">Invariant</th><th scope="col" class="nowrap">Verdict</th><th scope="col">Reason</th><th scope="col">Evidence</th>');
        expect(html).not.toContain('<script>alert(1)');
        expect(html).not.toContain('<b>shipping</b>');
        expect(review.indexOf('Typo in the heading')).toBeGreaterThan(-1);
        expect(review.indexOf('<caption>1 verdict')).toBeGreaterThan(review.indexOf('Typo in the heading'));
        // the CLI judge's section is byte-identical with and without the agent's verdicts, and holds none of them
        const without = withReview();
        expect(sectionOf(html, 'Judgments')).toBe(sectionOf(without, 'Judgments'));
        expect(sectionOf(html, 'Judgments')).toContain('Looks right');
        expect(sectionOf(html, 'Judgments')).not.toContain('Shipping');
      });

      it('shows the judgments table for a review with no findings, with a line that says no page findings are attached and not that the reviewer found nothing', () => {
        const review = sectionOf(withReview(judged, []), 'AI review (advisory)');
        // a judge-only attach never looked at the routes: "found nothing" would be a claim about pages that were not reviewed
        expect(review).not.toContain('The reviewer found nothing to report.');
        expect(review).toContain('<p>No page findings are attached; the verdicts on the invariants follow.</p>');
        expect(review.indexOf('No page findings are attached')).toBeLessThan(review.indexOf('<td class="nowrap">fail</td>'));
        expect(review).toContain('<td class="nowrap">fail</td>');
        expect(review).not.toContain('<caption>0 findings');
      });

      it('omits the evidence text when a verdict has none, and the table when the list is empty', () => {
        const { evidence: _e, ...bare } = judged[0]!;
        expect(sectionOf(withReview([bare]), 'AI review (advisory)')).toContain('<td class="review-text">Shipping &quot;missing&quot;</td><td class="review-text"></td></tr>');
        expect(sectionOf(withReview([]), 'AI review (advisory)')).not.toContain('verdict');
      });

      it('renders one row per verdict, with the singular caption for one and the plural for two', () => {
        const two = [...judged, { ...judged[0]!, specId: 'b', route: '/b', verdict: 'unsure' as const }];
        const review = sectionOf(withReview(two), 'AI review (advisory)');
        expect(review).toContain('<caption>2 verdicts');
        expect(review.match(/<td class="nowrap">(?:fail|unsure)<\/td>/g)).toHaveLength(2);
        expect(sectionOf(withReview(judged), 'AI review (advisory)')).toContain('<caption>1 verdict ');
      });
    });

    it('renders a finding with no viewport and no suggestion', () => {
      const { viewport: _v, suggestion: _s, ...bare } = typo;
      const html = reviewed([bare]);
      expect(html).toContain('<td class="nowrap"><code>/pricing</code></td><td class="nowrap">wording · medium · high conf · all widths</td>');
      expect(html).not.toContain('Suggestion:');
    });
  });

  it('shows warnings, flows, judgments and impact when present', () => {
    const html = renderHtml(
      report([], {
        warnings: ['network did not go idle'],
        flows: [{ specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 1440, status: 'passed', attempts: 1, steps: [{ index: 0, text: 'Click Place order', status: 'passed', resolvedBy: 'rules' }], modelCalls: 0, durationMs: 10 }],
        judgments: [{ specId: 'checkout', route: '/checkout', invariant: 'Total equals sum', verdict: 'fail', reason: 'Shipping missing', evidence: {} }],
        impact: { affected: ['checkout'], reason: { checkout: ['src/a.ts'] }, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: [], warnings: [] },
      }),
    );
    for (const text of ['network did not go idle', 'place-order', 'Click Place order', 'Total equals sum', 'Shipping missing', 'src/a.ts']) {
      expect(html).toContain(text);
    }
  });
});
