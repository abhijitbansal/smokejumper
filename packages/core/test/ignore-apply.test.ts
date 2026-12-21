import type { IgnoreRule } from '@smokejumper/spec';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildReport, type IgnoreEntry, type Report, type RunOutcome } from '../src/index';
import { meta, outcome, raw, spec, type Raw } from './report-builder-helpers';

/** What the config's `ignore` and `smokejumper/ignore.json` do to the findings of a report (D413). */
const console_ = (over: Partial<Raw> = {}): Raw => raw({ checkId: 'console', target: 'console:boom', message: 'TypeError: boom at x', ...over });

const reportOf = (findings: Raw[], ignore: { rules?: IgnoreRule[]; entries?: IgnoreEntry[] } = {}, baseline: Report['findings'] = []) => {
  const unused: string[] = [];
  const known = baseline.length > 0 ? { version: 1 as const, createdAt: '2026-12-01T00:00:00.000Z', entries: baseline.map((f) => ({ fingerprint: f.fingerprint, source: f.source, route: f.route, message: f.message })) } : null;
  const report = buildReport(outcome(findings), meta, {
    baseline: known,
    specs: [spec('a', 'approved')],
    ignore: { rules: ignore.rules ?? [], entries: ignore.entries ?? [], onUnused: (names) => unused.push(...names) },
  });
  return { report, unused };
};

/** The entry `smokejumper ignore` writes of a finding. */
const entryOf = (f: Report['findings'][number], scope: 'page' | 'everywhere' = 'page'): IgnoreEntry => ({
  id: f.id, scope, key: scope === 'page' ? f.fingerprint : (f.groupKey as string), check: f.source, route: f.route, message: f.message, reason: 'known', addedAt: '2026-12-21T09:00:00.000Z',
});
const first = (findings: Raw[]) => reportOf(findings).report.findings[0] as Report['findings'][number];

describe('an entry of the ignore file', () => {
  it('gates without it (positive control)', () => {
    const { report } = reportOf([console_()]);
    expect([report.findings[0]?.status, report.findings[0]?.gating, report.summary.exitCode]).toEqual(['new', true, 1]);
  });

  it('suppresses the finding it names, and the exit code follows', () => {
    const f = first([console_()]);
    const { report, unused } = reportOf([console_()], { entries: [entryOf(f)] });
    expect(report.findings[0]).toMatchObject({ status: 'suppressed', gating: false, suppression: { pattern: f.id, reason: 'known', by: 'file' } });
    expect([report.summary.exitCode, unused, report.warnings]).toEqual([0, [], []]);
  });

  it('of one page leaves the same defect of another route', () => {
    const f = first([console_()]);
    const { report } = reportOf([console_(), console_({ route: '/b' })], { entries: [entryOf(f)] });
    expect(report.findings.map((x) => [x.route, x.status])).toEqual([['/b', 'new'], ['/a', 'suppressed']]);
  });

  it('of everywhere takes every route of the defect', () => {
    const f = first([console_()]);
    const { report } = reportOf([console_(), console_({ route: '/b' })], { entries: [entryOf(f, 'everywhere')] });
    expect(report.findings.map((x) => x.status)).toEqual(['suppressed', 'suppressed']);
  });

  it('wins over the baseline', () => {
    const f = first([console_()]);
    const { report } = reportOf([console_()], { entries: [entryOf(f)] }, [f]);
    expect(report.findings[0]?.status).toBe('suppressed');
  });

  it('loses to the suppression of a spec file', () => {
    const own = { pattern: 'boom', reason: 'the spec says so' };
    const f = first([console_()]);
    const { report, unused } = reportOf([console_({ suppressedBy: own, gating: false })], { entries: [entryOf(f)] });
    expect(report.findings[0]?.suppression).toEqual(own);
    expect(unused).toEqual([]);
  });

  it('is named as unused when it matches nothing', () => {
    const f = first([console_()]);
    const { unused } = reportOf([console_({ route: '/b' })], { entries: [entryOf(f)] });
    expect(unused).toEqual([`smokejumper/ignore.json entry ${f.id}`]);
  });
});

describe('a rule of the config', () => {
  const rule = (over: Partial<IgnoreRule>): IgnoreRule => ({ check: 'console', reason: 'vendor', ...over });
  const statusOf = (r: IgnoreRule, over: Partial<Raw> = {}) => reportOf([console_(over)], { rules: [r] }).report.findings[0]?.status;

  it.each([
    ['a text of the message', rule({ match: 'boom at' }), {}, 'suppressed'],
    ['a regular expression', rule({ match: '/typeerror: B\\w+/i' }), {}, 'suppressed'],
    ['another text', rule({ match: 'bang' }), {}, 'new'],
    ['another check', rule({ check: 'a11y', match: 'boom' }), {}, 'new'],
    ['the route', rule({ route: '/a' }), {}, 'suppressed'],
    ['another route', rule({ route: '/b' }), {}, 'new'],
    ['the path of the page', rule({ route: '/a/**' }), { url: 'http://localhost:3100/a/7' }, 'suppressed'],
    ['the selector', rule({ match: '.vendor' }), { selector: 'div.vendor' }, 'suppressed'],
    ['the request', rule({ match: 'GET http://cdn.test/x' }), { request: { method: 'GET', url: 'http://cdn.test/x.js' } }, 'suppressed'],
    ['the rule id', rule({ rule: 'uncaught' }), { details: { ruleId: 'uncaught' } }, 'suppressed'],
    ['the route with another text', rule({ route: '/a', match: 'bang' }), {}, 'new'],
  ])('reads %s', (_name, r, over, status) => {
    expect(statusOf(r, over)).toBe(status);
  });

  it('says where the rule is and why', () => {
    const { report } = reportOf([console_()], { rules: [rule({ route: '/a', match: 'boom' })] });
    expect(report.findings[0]?.suppression).toEqual({ pattern: 'check=console route=/a match=boom', reason: 'vendor', by: 'config' });
  });

  it('matches the text as the report shows it, so no secret is needed to write a rule', () => {
    expect(statusOf(rule({ match: 'token=REDACTED' }), { message: 'failed ?token=abcdefgh12345678' })).toBe('suppressed');
  });

  it('is named as unused when it matches nothing', () => {
    expect(reportOf([console_()], { rules: [rule({ match: 'bang' })] }).unused).toEqual(['config ignore[0] (check=console match=bang)']);
  });
});

describe('what can never be ignored', () => {
  const secret = (ruleId: string) => raw({ checkId: 'security', target: `${ruleId} x`, gating: false, message: 'a secret', details: { ruleId } });
  const sideways = raw({ target: 'page-scroll:html', selector: 'html', message: 'Page scrolls sideways' });

  it('a page finding, whatever a hand-edited file says', () => {
    const broken = raw({ checkId: 'page', target: 'status', message: 'status 500' });
    const f = first([broken]);
    const { report } = reportOf([broken], { entries: [entryOf(f)] });
    expect(report.findings[0]?.status).toBe('new');
    expect(report.warnings).toEqual([`ignore: smokejumper/ignore.json entry ${f.id} was not applied: a page that did not load cannot be ignored; leave it out with exclude`]);
  });

  it.each([
    ['secret-in-url', secret('secret-in-url')],
    ['secret-in-page', secret('secret-in-page')],
    ['a page that scrolls sideways', sideways],
  ])('%s is never ignored everywhere', (_name, finding) => {
    const f = first([finding]);
    const everywhere = reportOf([finding], { entries: [entryOf(f, 'everywhere')] }).report;
    expect(everywhere.findings[0]?.status).toBe('new');
    expect(everywhere.warnings[0]).toContain(`entry ${f.id} was not applied: it may only be ignored on one page`);
    const byRule = reportOf([finding], { rules: [{ check: finding.checkId as 'security', match: f.message, reason: 'x' }] }).report;
    expect(byRule.findings[0]?.status).toBe('new');
    expect(byRule.warnings[0]).toContain('was not applied: it may only be ignored on one page: name the page with route');
  });

  it('but each of them may be ignored on its one page', () => {
    const f = first([sideways]);
    expect(reportOf([sideways], { entries: [entryOf(f)] }).report.findings[0]?.status).toBe('suppressed');
    expect(reportOf([sideways], { rules: [{ check: 'overflow', route: '/a', reason: 'x' }] }).report.findings[0]?.status).toBe('suppressed');
  });
});

describe('the warnings of refused entries', () => {
  it('are ten at most, the rest counted', () => {
    const broken = Array.from({ length: 13 }, (_, i) => raw({ checkId: 'page', target: 'status', route: `/p${i}`, message: 'status 500' }));
    const entries = reportOf(broken).report.findings.map((f) => entryOf(f));
    const { warnings } = reportOf(broken, { entries }).report;
    expect(warnings).toHaveLength(11);
    expect(warnings[10]).toBe('ignore: 3 more entries or rules were not applied');
  });
});

describe('a suppressed finding', () => {
  const findings: fc.Arbitrary<RunOutcome['findings']> = fc.array(
    fc.record({ route: fc.constantFrom('/a', '/b'), message: fc.constantFrom('boom', 'bang') }).map((o) => console_({ ...o, target: `console:${o.message}` })),
    { maxLength: 6 },
  );

  it('never gates and never counts, for any findings and any rule', () => {
    fc.assert(
      fc.property(findings, fc.constantFrom('boom', 'bang', 'nothing'), (raws, match) => {
        const { report } = reportOf(raws, { rules: [{ check: 'console', match, reason: 'r' }] });
        const hit = report.findings.filter((f) => f.message === match);
        expect(hit.every((f) => f.status === 'suppressed' && !f.gating)).toBe(true);
        expect(report.summary.exitCode).toBe(report.findings.some((f) => f.message !== match) ? 1 : 0);
      }),
    );
  });
});
