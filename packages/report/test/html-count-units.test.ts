import type { Finding } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { finding, report, tab, textOf } from './helpers';

/** One defect on 20 routes: 20 findings that the page groups into one fix (F7 of the 0.3 review). */
const twenty = (): Finding[] =>
  Array.from({ length: 20 }, (_, i): Finding => finding({ id: `id${String(i).padStart(10, '0')}`, fingerprint: `${i}`.padEnd(64, 'f'), groupKey: 'g'.repeat(64), route: `/r${i}`, gating: true }));

describe('every count on the page says its unit', () => {
  it('the Findings intro counts the findings and says how many fixes they group into', () => {
    const text = textOf(tab(renderHtml(report(twenty())), 'findings'));
    expect(text).toContain(COPY.findings.intro(20, 1));
    expect(COPY.findings.intro(20, 1)).toMatch(/^20 findings, 1 fix\./);
  });

  it('the Findings intro says nothing about fixes when each finding is a fix of its own', () => {
    expect(COPY.findings.intro(3, 3)).toMatch(/^3 findings\./);
    expect(COPY.findings.intro(1, 1)).toMatch(/^1 finding\./);
  });

  it('the Overview table counts a finding for each route, says so, and the header counts the fix once', () => {
    const html = renderHtml(report(twenty()));
    const overview = tab(html, 'overview');
    expect(textOf(overview)).toContain(COPY.hint.kind);
    expect(COPY.hint.kind).toContain('counts on each route it is found');
    expect(/<tr data-category="[a-z0-9]+"><th[^>]*>[\s\S]*?<\/th><td>20<\/td>/.test(overview)).toBe(true); // control: the table counts findings
    expect(textOf(html)).toContain(COPY.shell.stat.must(1)); // the header counts fixes
  });
});
