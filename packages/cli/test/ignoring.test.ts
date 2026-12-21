import { buildReport, type Report, type ReportMeta, type RunOutcome } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { unusedIgnoreLine } from '../src/ignoring';

/** The line about entries and rules that matched nothing (D413): only after a run that covered everything. */
const outcome = (over: Partial<RunOutcome> = {}): RunOutcome => ({
  pages: [], findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T08:00:00.000Z', durationMs: 5, budgetExhausted: false, ...over,
});
const meta = (over: Partial<ReportMeta> = {}): ReportMeta => ({
  toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: 'http://localhost:3100', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0, ...over,
});
const report = (o: Partial<RunOutcome> = {}, m: Partial<ReportMeta> = {}): Report => buildReport(outcome(o), meta(m), { baseline: null, specs: [] });

const page: RunOutcome['pages'][number] = { route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page', status: 200, durationMs: 1, metrics: {} };
const flow: RunOutcome['flows'][number] = { specId: 'a', route: '/a', flowId: 'f', viewport: 1440, status: 'skipped-budget', attempts: 0, steps: [], modelCalls: 0, durationMs: 0 };
const LINE = 'ignore: matched nothing in this run, so it may be out of date: one';
const lineOf = (r: Report, run: { narrowed?: boolean; specs: number } = { specs: 1 }) => unusedIgnoreLine(['one'], r, run);

describe('unusedIgnoreLine', () => {
  it('names them after a full run (positive control)', () => {
    expect(lineOf(report({ pages: [page] }))).toBe(LINE);
  });

  it('says nothing when everything matched', () => {
    expect(unusedIgnoreLine([], report(), { specs: 1 })).toBeUndefined();
  });

  it.each([
    ['that stopped early on an error', report({}, { crash: 'the browser disconnected' })],
    ['that ran out of budget', report({ budgetExhausted: true })],
    ['with a flow it skipped', report({ flows: [flow] })],
    ['with a page pass it skipped', report({ pages: [{ ...page, skipped: 'time' }] })],
    ['with a check that did not finish', report({ pages: [{ ...page, incomplete: ['console'] }] })],
    ['with a page that did not load', report({ findings: [{ checkId: 'page', severity: 'high', gating: true, message: 'down', target: 'unreachable', route: '/a', url: page.url, viewport: 375, evidence: {} }] })],
    ['that left a page out', report({}, { excluded: { patterns: ['/b'], paths: ['/b'] } })],
  ])('says nothing after a run %s', (_name, r) => {
    expect(lineOf(r)).toBeUndefined();
  });

  it('says nothing after a run that --spec, --tag or --changed narrowed', () => {
    expect(lineOf(report(), { narrowed: true, specs: 1 })).toBeUndefined();
  });

  it('still names them when an exclude left nothing out', () => {
    expect(lineOf(report({}, { excluded: { patterns: ['/nowhere'], paths: [] } }))).toBe(LINE);
  });

  it('after a crawl, only in a project with no specs and with no page left unvisited', () => {
    const crawl = (moreFound: number) => report({ crawl: { maxPages: 5, moreFound } }, { mode: 'crawl' });
    expect(lineOf(crawl(0), { specs: 0 })).toBe(LINE);
    expect(lineOf(crawl(0), { specs: 2 })).toBeUndefined();
    expect(lineOf(crawl(3), { specs: 0 })).toBeUndefined();
  });

  it('names five and counts the rest', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(unusedIgnoreLine(names, report(), { specs: 1 })).toBe('ignore: matched nothing in this run, so it may be out of date: a; b; c; d; e; and 2 more');
  });
});
