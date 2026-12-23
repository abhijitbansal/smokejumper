// A path rule masks more of what is written. What a finding, an entry of the ignore file or a file name is told apart by
// must not move with it: a baseline has to keep matching, and two pages must not become one. Every value is made up.
import { describe, expect, it } from 'vitest';
import { buildReport, fingerprint, requestLogText, type IgnoreEntry } from '../src/index';
import { pageKey } from '../src/page-key';
import { build, meta, outcome, raw, spec } from './report-builder-helpers';

const FIRST = '123e4567-e89b-42d3-a456-426614174000';
const SECOND = '99999999-e89b-42d3-a456-426614174000';
const onResetPage = (token: string) => raw({ checkId: 'console', target: 'console:boom', message: 'boom', route: `/reset/${token}`, url: `http://localhost:3100/reset/${token}` });

describe('two pages that differ only in a masked part', () => {
  it('stay two findings, each with the fingerprint of its route as the run had it', () => {
    const report = build([onResetPage(FIRST), onResetPage(SECOND)]);

    expect(report.findings.map((f) => f.route)).toEqual(['/reset/REDACTED', '/reset/REDACTED']);
    expect(report.findings.map((f) => f.fingerprint).sort()).toEqual([fingerprint('console', `/reset/${FIRST}`, 'console:boom'), fingerprint('console', `/reset/${SECOND}`, 'console:boom')].sort());
    expect(JSON.stringify(report)).not.toContain(FIRST);
  });

  it('match the baseline that an earlier version wrote, one entry for one page', () => {
    const entry = { fingerprint: fingerprint('console', `/reset/${FIRST}`, 'console:boom'), source: 'console' as const, route: `/reset/${FIRST}`, message: 'boom' };

    const report = build([onResetPage(FIRST), onResetPage(SECOND)], undefined, { version: 1, createdAt: '2026-12-01T00:00:00.000Z', entries: [entry] });

    expect(report.findings.map((f) => f.status).sort()).toEqual(['baseline', 'new']);
  });

  it('name their screenshot files apart, with neither value in a name', () => {
    const key = (token: string): string => pageKey(`/a/token=${token}`, `http://h/a/token=${token}`, 375);

    expect(key('abc123def456')).not.toBe(key('fed654cba321'));
    expect(key('abc123def456')).not.toContain('abc123def456');
  });

  it('keep the file name of a route that no path rule masks', () => {
    expect(pageKey('/docs/getting-started', 'http://h/docs/getting-started', 375)).toBe('docs-getting-started@375');
  });
});

describe('the ignore file and the rules of the config', () => {
  const finding = () => onResetPage(FIRST);
  const withIgnore = (ignore: { entries?: IgnoreEntry[]; rules?: Array<{ check: 'console'; match: string; reason: string }> }) =>
    buildReport(outcome([finding()]), meta, { baseline: null, specs: [spec('a', 'approved')], ignore: { entries: [], rules: [], ...ignore } }).findings[0];
  const entry = (route: string): IgnoreEntry => ({
    id: 'f-1', scope: 'page', key: fingerprint('console', `/reset/${FIRST}`, 'console:boom'), check: 'console', route, message: 'boom', reason: 'known', addedAt: '2026-12-01T09:00:00.000Z',
  });

  it.each([
    ['as an earlier version wrote its route', `/reset/${FIRST}`],
    ['as a report shows its route now', '/reset/REDACTED'],
  ])('applies an entry %s', (_name, route) => {
    expect(withIgnore({ entries: [entry(route)] })?.status).toBe('suppressed');
  });

  it('applies an entry with the route of a report, where a token stands behind a masked id', () => {
    const route = `/reset/${FIRST}/${SECOND}`;
    const key = fingerprint('console', route, 'console:boom');

    const report = buildReport(outcome([raw({ checkId: 'console', target: 'console:boom', message: 'boom', route })]), meta, {
      baseline: null,
      specs: [spec('a', 'approved')],
      ignore: { entries: [{ ...entry('/reset/REDACTED/REDACTED'), key }], rules: [] },
    });

    expect(report.findings[0]?.route).toBe('/reset/REDACTED/REDACTED');
    expect(report.findings[0]?.status).toBe('suppressed');
  });

  it('applies a text rule written for the address as it was shown before', () => {
    const report = buildReport(outcome([raw({ checkId: 'console', target: 'console:x', message: 'no user at /u/jane@example.test here' })]), meta, {
      baseline: null,
      specs: [spec('a', 'approved')],
      ignore: { entries: [], rules: [{ check: 'console', match: 'jane@example', reason: 'known' }] },
    });

    expect(report.findings[0]?.status).toBe('suppressed');
    expect(JSON.stringify(report.findings)).not.toContain('jane@example.test');
  });
});

describe('the request log', () => {
  it('is written with the path masked, although the entry in memory keeps it', () => {
    const entries = [{ method: 'GET', url: `http://h/reset/${FIRST}/app.js`, resourceType: 'script', phase: 'load', failure: `no answer from /reset/${FIRST}` }];

    const text = requestLogText(entries);

    expect(text).not.toContain(FIRST);
    expect(text).toContain('http://h/reset/REDACTED/app.js');
    expect(entries[0]?.url).toContain(FIRST);
  });
});
