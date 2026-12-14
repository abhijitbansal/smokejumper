import type { Report, StoredAnomaly } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { finding, report, tab } from './helpers';

type Analysis = NonNullable<Report['analysis']>;
type Review = NonNullable<Report['review']>;

const ANOMALY: StoredAnomaly = {
  route: '/pricing', viewport: 1440, kind: 'n-plus-one', severity: 'medium', confidence: 'high', title: 'One request per plan',
  evidence: 'GET /api/plans is called 3 times', suggestion: 'Fetch all plans in one request.', cites: ['F2'],
};
const analysis: Analysis = { reviewer: { model: 'm', harness: 'h' }, ingestedAt: '2026-12-13T10:20:00.000Z', compare: null, anomalies: [ANOMALY] };
const review: Review = {
  reviewer: { model: 'm' }, ingestedAt: '2026-12-10T09:00:00.000Z',
  findings: [{ route: '/pricing', category: 'wording', severity: 'low', confidence: 'high', title: 'Typo in the heading', detail: 'The h1 reads Pricng', evidence: 'heading', viewport: 375 }],
};
const judgment: Report['judgments'][number] = { specId: 'a', route: '/a', invariant: 'Looks right', verdict: 'unsure', reason: 'Hard to tell', evidence: { screenshot: 'judge/a.png' } };
const draft = (file: string): NonNullable<Report['drafts']>[number] => ({ route: '/p', file, drafted: 'skeleton' });

describe('the Anomalies tab', () => {
  it('a run with no analysis names the command that makes one', () => {
    const html = renderHtml(report([]));
    const body = tab(html, 'anomalies');
    expect(body).toContain('No analysis is attached to this run.');
    expect(body).toContain('<code>smokejumper analyze</code>');
    expect(body).toContain('Advisory only; never gating.');
    expect(html).not.toContain('Anomalies (advisory)');
  });

  it('a run with an analysis keeps the section and loses the hint', () => {
    const body = tab(renderHtml(report([], { analysis })), 'anomalies');
    expect(body).toContain('>Anomalies (advisory)</h2>');
    expect(body).toContain('One request per plan');
    expect(body).not.toContain('No analysis is attached');
  });
});

describe('the Review tab', () => {
  it('a run with no review names the command that makes one', () => {
    const html = renderHtml(report([]));
    const body = tab(html, 'review');
    expect(body).toContain('No review is attached to this run.');
    expect(body).toContain('<code>smokejumper review</code>');
    expect(body).toContain('Advisory only; never gating.');
    expect(html).not.toContain('AI review');
  });

  it('a run with a review keeps its section and loses the hint', () => {
    const body = tab(renderHtml(report([], { review })), 'review');
    expect(body).toContain('>AI review (advisory)</h2>');
    expect(body).toContain('Typo in the heading');
    expect(body).not.toContain('No review is attached');
  });

  it('judgments, the review and the drafts are in the Review tab, in that order', () => {
    const body = tab(renderHtml(report([], { judgments: [judgment], review, drafts: [draft('drafts/p.md')] })), 'review');
    const at = ['>Judgments</h2>', '>AI review (advisory)</h2>', '>Drafts</h2>'].map((h) => body.indexOf(h));
    expect(at[0]).toBeGreaterThan(-1);
    expect(at[1]).toBeGreaterThan(at[0]!);
    expect(at[2]).toBeGreaterThan(at[1]!);
  });

  it('with judgments and no review the hint follows the Judgments panel', () => {
    const body = tab(renderHtml(report([], { judgments: [judgment], drafts: [draft('drafts/p.md')] })), 'review');
    const judgments = body.indexOf('>Judgments</h2>');
    const drafts = body.indexOf('>Drafts</h2>');
    const hint = body.indexOf('No review is attached to this run.');
    expect(judgments).toBeGreaterThan(-1);
    expect(hint).toBeGreaterThan(judgments);
    expect(hint).toBeGreaterThan(drafts);
    expect(body).not.toContain('AI review');
  });

  it('a draft outside the run is named and not linked', () => {
    const outside = tab(renderHtml(report([], { drafts: [draft('../p.md')] })), 'review');
    expect(outside).toContain('../p.md');
    expect(outside).not.toContain('href="../p.md"');
    // control: a draft inside the run is linked
    expect(tab(renderHtml(report([], { drafts: [draft('drafts/p.md')] })), 'review')).toContain('<a href="drafts/p.md">drafts/p.md</a>');
  });
});

describe('the page after the legacy bridge', () => {
  it('no legacy body is left', () => {
    const html = renderHtml(
      report([finding()], {
        review, analysis, judgments: [judgment],
        flows: [{ specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 1440, status: 'passed', attempts: 1, steps: [{ index: 0, text: 'Click Place order', status: 'passed', resolvedBy: 'rules' }], modelCalls: 0, durationMs: 10 }],
      }),
    );
    expect(html).not.toContain('class="cards"');
    expect(html).not.toContain('class="counts"');
    // control: the sections that moved are on the page
    expect(html).toContain('>Judgments</h2>');
    expect(html).toContain('>Anomalies (advisory)</h2>');
  });
});
