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

  it('references nothing over http or https', () => {
    const html = renderHtml(report([finding(), finding({ id: 'x2', fingerprint: 'x2'.padEnd(64, '1'), request: { method: 'GET', url: 'http://localhost:3100/api/x', status: 404 } })]));
    expect(html).not.toMatch(/(?:href|src|action|poster|srcset)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script\b/i);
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
