/**
 * Texts that differ only in digits are one finding. A rule of the config's `ignore` covers it only when its `match` covers
 * every text (D420 (4)), so the check hands on each distinct text and the order of the errors decides nothing.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { buildReport, MAX_FOLDED_TEXTS, type CheckContext, type RawFinding, type Report, type ReportMeta, type RunOutcome } from '@smokejumper/core';
import type { IgnoreRule } from '@smokejumper/spec';
import { consoleCheck } from '../src/console';

const ACCEPTED = 'Request failed with status code 404';
const OTHER = 'Request failed with status code 500';
const META: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: 'http://app.test', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };

interface Logged {
  text: string;
  /** set for an uncaught exception: the origin of the script at the top of its stack */
  thrownBy?: string;
}

async function evaluate(logged: Array<string | Logged>): Promise<RawFinding[]> {
  const handlers: Record<string, (event: unknown) => void> = {};
  const page = { on: (event: string, handler: (event: unknown) => void) => void (handlers[event] = handler) } as unknown as Page;
  const check = consoleCheck.create({ origin: 'http://app.test', suppressions: [], phase: () => 'load' } as unknown as CheckContext);
  await check.setup(page);
  for (const entry of logged) {
    const { text, thrownBy } = typeof entry === 'string' ? { text: entry, thrownBy: undefined } : entry;
    if (thrownBy === undefined) handlers['console']?.({ type: () => 'error', text: () => text, location: () => ({ url: '' }) });
    else handlers['pageerror']?.({ message: text, stack: `Error: ${text}\n    at f (${thrownBy}/a.js:1:2)` });
  }
  return check.evaluate();
}

function reportOf(raws: RawFinding[], rules: IgnoreRule[]): { report: Report; unused: string[] } {
  const unused: string[] = [];
  const findings = raws.map((raw): RunOutcome['findings'][number] => ({ ...raw, route: '/a', url: 'http://app.test/a', viewport: 375, evidence: {} }));
  const outcome: RunOutcome = { pages: [], findings, flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T12:00:00.000Z', durationMs: 1, budgetExhausted: false };
  const report = buildReport(outcome, META, { baseline: null, specs: [], ignore: { rules, entries: [], onUnused: (names) => unused.push(...names) } });
  return { report, unused };
}

const rule = (over: Partial<IgnoreRule>): IgnoreRule => ({ check: 'console', reason: 'known', ...over });
const shown = (report: Report) => report.findings.map((f) => [f.status, f.gating, f.message, f.details?.['count']]);
/** `n` distinct texts that are one target. */
const many = (n: number) => Array.from({ length: n }, (_, i) => `Item ${i + 1} failed to load`);

describe('a rule of the config and two console texts of one page', () => {
  it.each([
    ['the covered text first', [ACCEPTED, OTHER]],
    ['the covered text last', [OTHER, ACCEPTED]],
  ])('leaves the finding gating and shows the other text, with %s', async (_name, texts) => {
    const { report, unused } = reportOf(await evaluate(texts), [rule({ match: 'status code 404' })]);
    expect(shown(report)).toEqual([['new', true, `console.error: ${OTHER}`, 2]]);
    expect([report.summary.exitCode, unused]).toEqual([1, []]);
  });

  it('suppresses it when the match covers both texts', async () => {
    const { report } = reportOf(await evaluate([ACCEPTED, OTHER]), [rule({ match: 'status code' })]);
    expect(report.findings.map((f) => [f.status, f.gating])).toEqual([['suppressed', false]]);
    expect(report.summary.exitCode).toBe(0);
  });

  it('suppresses a page that logs one of them many times', async () => {
    const { report } = reportOf(await evaluate([ACCEPTED, ACCEPTED, ACCEPTED]), [rule({ match: 'status code 404' })]);
    expect(shown(report)).toEqual([['suppressed', false, `console.error: ${ACCEPTED}`, 3]]);
  });

  // a pass still counts one finding for the target (the progress line), and every text of it says the count of all
  it('keeps one raw finding for the target, with the other text in it and the count of every occurrence', async () => {
    const raws = await evaluate([ACCEPTED, OTHER, ACCEPTED]);
    expect(raws.map((r) => [r.message, r.details?.['count'], r.alsoSeen?.map((o) => [o.message, o.details?.['count']])])).toEqual([
      [`console.error: ${ACCEPTED}`, 3, [[`console.error: ${OTHER}`, 3]]],
    ]);
  });

  it('reads texts that the report shows alike as one text', async () => {
    const texts = Array.from({ length: MAX_FOLDED_TEXTS + 5 }, (_, i) => `failed for ?token=abcdefgh1234567${i}`);
    const { report } = reportOf(await evaluate(texts), [rule({ match: 'token=REDACTED' })]);
    expect(report.findings.map((f) => [f.status, f.details?.['moreTexts']])).toEqual([['suppressed', undefined]]);
  });
});

describe('a finding with more distinct texts than the check hands on', () => {
  it('is covered by a match at the cap', async () => {
    const { report } = reportOf(await evaluate(many(MAX_FOLDED_TEXTS)), [rule({ match: 'failed to load' })]);
    expect(report.findings.map((f) => [f.status, f.details?.['moreTexts']])).toEqual([['suppressed', undefined]]);
  });

  it('says that it holds more, is covered by no match, and the report says why the rule did nothing', async () => {
    const { report, unused } = reportOf(await evaluate(many(MAX_FOLDED_TEXTS + 1)), [rule({ match: 'failed to load' })]);
    expect(report.findings.map((f) => [f.status, f.gating, f.details?.['moreTexts'], f.details?.['count']])).toEqual([['new', true, true, MAX_FOLDED_TEXTS + 1]]);
    expect(report.warnings).toEqual([
      `ignore: config ignore[0] (check=console match=failed to load) was not applied: the finding has more than ${MAX_FOLDED_TEXTS} different texts, so no match can cover it; ignore it with route alone, or with smokejumper/ignore.json`,
    ]);
    expect(unused).toEqual([]);
  });

  it('is covered by a rule with no match', async () => {
    const { report } = reportOf(await evaluate(many(MAX_FOLDED_TEXTS + 1)), [rule({ route: '/a' })]);
    expect(report.findings.map((f) => [f.status, f.gating])).toEqual([['suppressed', false]]);
  });
});

describe('exceptions of one target from the app and from another origin', () => {
  // another host of the site: what another site throws is not reported at all
  const vendor = (text: string): Logged => ({ text, thrownBy: 'http://cdn.app.test' });
  const own = (text: string): Logged => ({ text, thrownBy: 'http://app.test' });

  it.each([
    ['last', [...many(MAX_FOLDED_TEXTS).map(vendor), own('Item 999 failed to load')]],
    ['first', [own('Item 999 failed to load'), ...many(MAX_FOLDED_TEXTS).map(vendor)]],
  ])('gates when the one of the app is past the cap and comes %s', async (_name, logged) => {
    const { report } = reportOf(await evaluate(logged), []);
    expect(report.findings.map((f) => [f.gating, f.severity])).toEqual([[true, 'high']]);
  });

  it('does not gate when all of them are of another origin, past the cap too', async () => {
    const { report } = reportOf(await evaluate(many(MAX_FOLDED_TEXTS + 1).map(vendor)), []);
    expect(report.findings.map((f) => [f.gating, f.severity])).toEqual([[false, 'medium']]);
  });
});
