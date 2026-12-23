/**
 * One target can stand for several messages: a CORS block names the path only, and one address can be loaded as two kinds
 * of request. A rule of the config's `ignore` must cover every one of them (D420 (4)), in whatever order they happened.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { buildReport, type CheckContext, type RawFinding, type Report, type ReportMeta, type RunOutcome } from '@smokejumper/core';
import type { IgnoreRule } from '@smokejumper/spec';
import { failedRequests } from '../src/failed-requests';

const META: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: 'http://app.test', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
const blocked = (url: string) => `Access to fetch at '${url}' from origin 'http://app.test' has been blocked by CORS policy: no header.`;

type Listeners = Map<string, (event: unknown) => void>;

async function evaluate(act: (listeners: Listeners) => void): Promise<RawFinding[]> {
  const listeners: Listeners = new Map();
  const on = (event: string, listener: (event: unknown) => void) => listeners.set(event, listener);
  const page = { on, context: () => ({ on }) } as unknown as Page;
  const check = failedRequests.create({ origin: 'http://app.test', suppressions: [], phase: () => 'load' } as unknown as CheckContext);
  await check.setup(page);
  act(listeners);
  return check.evaluate();
}

const cors = (urls: string[]) => evaluate((l) => urls.forEach((url) => l.get('console')?.({ type: () => 'error', text: () => blocked(url) })));

/** A 404 of one address, loaded as each of `types` in turn. */
const answered = (types: string[]) =>
  evaluate((l) =>
    types.forEach((type) =>
      l.get('response')?.({ status: () => 404, request: () => ({ url: () => 'http://app.test/a.png', method: () => 'GET', resourceType: () => type, headers: () => ({}) }) }),
    ),
  );

function reportOf(raws: RawFinding[], rules: IgnoreRule[]): Report {
  const findings = raws.map((raw): RunOutcome['findings'][number] => ({ ...raw, route: '/a', url: 'http://app.test/a', viewport: 375, evidence: {} }));
  const outcome: RunOutcome = { pages: [], findings, flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T12:00:00.000Z', durationMs: 1, budgetExhausted: false };
  return buildReport(outcome, META, { baseline: null, specs: [], ignore: { rules, entries: [] } });
}

const rule = (match: string): IgnoreRule => ({ check: 'failed-requests', match, reason: 'known' });
const shown = (report: Report) => report.findings.map((f) => [f.status, f.gating, f.severity, f.message]);

const VENDOR = 'http://vendor.test/v1/items';
const OURS = 'http://ours.test/v1/items';

describe('two origins that block the same path by CORS', () => {
  it.each([
    ['the ignored one first', [VENDOR, OURS]],
    ['the ignored one last', [OURS, VENDOR]],
  ])('gate and show the origin no rule covers, with %s', async (_name, urls) => {
    const report = reportOf(await cors(urls), [rule('vendor.test')]);
    expect(shown(report)).toEqual([['new', true, 'high', `Request to ${OURS} was blocked by CORS policy`]]);
    expect(report.summary.exitCode).toBe(1);
  });

  it('are suppressed by a match of both', async () => {
    const report = reportOf(await cors([VENDOR, OURS]), [rule('v1/items')]);
    expect(report.findings.map((f) => [f.status, f.gating])).toEqual([['suppressed', false]]);
  });
});

describe('one address that fails as two kinds of request', () => {
  it.each([
    ['the ignored one first', ['image', 'fetch']],
    ['the ignored one last', ['fetch', 'image']],
  ])('gates at the severity of the kind no rule covers, with %s', async (_name, types) => {
    const report = reportOf(await answered(types), [rule('(image)')]);
    expect(shown(report)).toEqual([['new', true, 'high', 'GET /a.png returned 404 (fetch)']]);
  });

  it('is one finding of one kind when it fails as one kind twice, which a match of it suppresses', async () => {
    const raws = await answered(['image', 'image']);
    expect(raws.map((r) => r.alsoSeen)).toEqual([undefined]);
    expect(reportOf(raws, [rule('(image)')]).findings.map((f) => f.status)).toEqual(['suppressed']);
  });
});
