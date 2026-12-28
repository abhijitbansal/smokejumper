import type { Finding, Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/html/render';
import { renderJunit } from '../src/junit';
import { renderMarkdown } from '../src/markdown';
import { COPY } from '../src/html/copy';
import { finding, report, tab, textOf } from './helpers';

const MESSAGE = 'missing-headers: the document response has no Referrer-Policy';
const sec = (route: string, over: Partial<Finding> = {}): Finding =>
  finding({
    source: 'security',
    severity: 'low',
    gating: false,
    route,
    selector: undefined,
    groupKey: 'g-referrer',
    id: `f${route}`,
    fingerprint: `fp${route}`,
    message: MESSAGE,
    details: { ruleId: 'missing-headers', subject: 'referrer-policy', devServer: false },
    ...over,
  });

const tabIds = (html: string): string[] => [...html.matchAll(/<section id="([a-z]+)" class="tab"/g)].map((m) => m[1] as string);

describe('security findings in the report', () => {
  it('offers security in the check filter of the Findings tab and shows two routes as one row', () => {
    const findings = tab(renderHtml(report([sec('/a'), sec('/b')])), 'findings');
    expect(findings).toContain('<option value="security">security</option>');
    expect(findings.split(' data-finding="')).toHaveLength(2);
    expect(findings.split(MESSAGE)).toHaveLength(2);
    expect(findings).toContain('seen on 2 routes');
    expect(findings).toContain('<code>security</code> <code>missing-headers</code>');
  });

  // The 0.2 "borderline" line is superseded by D320: the verdict sentence counts the suggestions and their routes.
  it('counts security findings as suggestions in the verdict of the Overview', () => {
    const nosniff = sec('/a', { details: { ruleId: 'missing-headers', subject: 'x-content-type-options', devServer: false }, groupKey: 'g-nosniff', id: 'f3', fingerprint: 'fp3' });
    const overview = tab(renderHtml(report([sec('/a'), sec('/b'), nosniff])), 'overview');
    expect(textOf(overview)).toContain(COPY.verdict.passWithSuggestions(2, 2));
  });

  it('adds no tab', () => {
    const ids = tabIds(renderHtml(report([sec('/a')])));
    expect(ids).toContain('findings');
    expect(ids).toEqual(tabIds(renderHtml(report([finding()]))));
  });

  // summary.md and the PR comment (both renderMarkdown) and junit.xml treat it like any other advisory finding
  it('renderMarkdown renders a security finding as it renders a perf advisory finding', () => {
    // a rule the server does not cause: `missing-headers` of the security check also stands in the Site-wide section (D561)
    const details = { ruleId: 'mixed-content', subject: 'x', devServer: false };
    const render = (source: 'security' | 'perf'): string => renderMarkdown(report([sec('/a', { source, details }), sec('/b', { source, details })]));
    expect(render('security').replaceAll('security', 'perf')).toBe(render('perf'));
    expect(render('security')).not.toBe(render('perf')); // positive control: the check name is shown
  });

  it('renderJunit counts no security finding as a failure, as with perf', () => {
    const render = (source: 'security' | 'perf'): string => {
      const made: Report = report([sec('/a', { source }), sec('/b', { source })]);
      return renderJunit(made);
    };
    expect(render('security').replaceAll('security', 'perf')).toBe(render('perf'));
    expect(render('security')).not.toContain('<failure');
    expect(render('security')).toContain('<testcase'); // positive control: the suite was rendered
  });
});
