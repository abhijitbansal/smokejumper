import { describe, expect, it } from 'vitest';
import { ReportSchema } from '@smokejumper/core';
import { renderHtml, renderJson } from '../src/index';
import { finding, report } from './helpers';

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
    expect(html).not.toContain('<script');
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
    expect(html).not.toMatch(/<script\b/i);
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
    expect(html).not.toContain('n/a');
    expect(html).not.toContain('null');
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

  it('gives every trace a show-trace command to copy', () => {
    const html = renderHtml(report());
    expect(html).toContain('npx playwright show-trace traces/products@375.zip');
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
