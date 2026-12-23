import { describe, expect, it } from 'vitest';
import { isRefusal, lowerRefusedLinks, newRefusals, noteCheck, noteNotLoaded, refusalSentence, stoppedByRefusals } from '../src/refusal';
import { isCheckId, REFUSED } from '../src/pass-warnings';
import { countRun } from '../src/run-counts';
import { buildReport, ReportSchema, type IgnoreEntry } from '../src/index';
import { meta, outcome } from './report-builder-helpers';
import type { RunOutcome } from '../src/types';

describe('isRefusal', () => {
  it.each([[403], [429]])('is a document that answers %i to a crawl with no sign-in and no http access', (status) => {
    expect(isRefusal({ crawl: true }, status)).toBe(true);
  });

  it.each([[200], [399], [400], [401], [404], [500], [503], [null]])('is not %s', (status) => {
    expect(isRefusal({ crawl: true }, status)).toBe(false);
  });

  it.each([
    ['a spec run', { crawl: false }],
    ['a signed-in crawl', { crawl: true, storageState: '/s.json' }],
    ['a crawl that sends a header', { crawl: true, http: { headers: { 'x-bypass': '1' } } }],
    ['a crawl that sends credentials', { crawl: true, http: { credentials: { username: 'u', password: 'p' } } }],
    ['a crawl whose base address holds a password', { crawl: true, baseURL: 'http://ann:pw@app.test' }],
    ['a crawl of a page whose own address holds one', { crawl: true, url: 'http://ann:pw@app.test/a' }],
  ])('never is one in %s', (_name, input) => {
    expect(isRefusal(input, 403)).toBe(false);
  });

  it('is one when http holds only the TLS opt-out, which sends nothing', () => {
    expect(isRefusal({ crawl: true, http: { ignoreHTTPSErrors: true } }, 403)).toBe(true);
  });
});

const noted = (...statuses: Array<number | undefined>) => {
  const refusals = newRefusals();
  for (const status of statuses) noteCheck(refusals, status);
  return refusals;
};

describe('the refusals of a run', () => {
  it('lets the crawl go on after two', () => {
    expect(stoppedByRefusals(noted(403, undefined, 429))).toBe(false);
  });

  it('stops it at the third', () => {
    expect(stoppedByRefusals(noted(403, undefined, 429, 403))).toBe(true);
  });

  it('says how many of the page checks were refused, and why they were not checked', () => {
    expect(refusalSentence(noted(403, undefined, undefined))).toBe(
      'the site refused 1 of 3 page checks (403), which looks like protection against automated visits; those pages were not checked',
    );
  });

  it('names each status it saw', () => {
    expect(refusalSentence(noted(429, 403))).toContain('(403, 429)');
  });

  it('holds at most 1,000 of the links it did not follow, however many a site lists', () => {
    const refusals = noted(403, 403, 403);
    for (let i = 0; i < 1200; i++) noteNotLoaded(refusals, `http://127.0.0.1:3000/p${i}?hl=de`);
    expect([refusals.notLoaded.size, refusals.notLoadedGroups.size]).toEqual([1000, 1000]);
  });

  it('counts the links that were not followed for that reason', () => {
    const refusals = noted(403, 403, 403);
    refusals.notLoaded.add('http://127.0.0.1:3000/a').add('http://127.0.0.1:3000/b');
    expect(refusalSentence(refusals)).toBe(
      'the site refused 3 of 3 page checks (403), which looks like protection against automated visits; those pages were not checked; after 3 refusals the crawl loaded no further page and probed no further link, so at least 2 more links were not checked',
    );
  });
});

type Raw = RunOutcome['findings'][number];

const link = (status: number | null, over: Partial<Raw> = {}): Raw => ({
  checkId: 'broken-links',
  target: 'link:/a',
  severity: 'medium',
  gating: true,
  message: `Link to /a returns ${status}`,
  details: { url: 'http://127.0.0.1:3000/a', status },
  route: '/',
  url: 'http://127.0.0.1:3000/',
  viewport: 1440,
  evidence: {},
  ...over,
});

const lower = (findings: Raw[]) => lowerRefusedLinks(findings, noted(403, 403, 403), []);

describe('lowerRefusedLinks', () => {
  it.each([
    ['its own page', 'http://127.0.0.1:3000/a'],
    ['a page behind a hash of the document it asks', 'http://127.0.0.1:3000/a#/b'],
  ])('lowers a link after one refusal when the refused page is %s', (_name, page) => {
    expect(lowerRefusedLinks([link(403)], noted(403), [page])[0]?.gating).toBe(false);
  });

  it('leaves a link that gates after two refusals of other pages', () => {
    const finding = link(403);
    expect(lowerRefusedLinks([finding], noted(403, 403), ['http://127.0.0.1:3000/b', 'http://127.0.0.1:3000/c'])).toEqual([finding]);
  });

  it.each([[403], [429]])('no longer gates a link that answered %i, and says why', (status) => {
    const [lowered] = lower([link(status)]);
    expect(lowered).toMatchObject({
      gating: false,
      message: `Link to /a returns ${status}. Not gating: the site refused this automated crawl, so the link may open for a visitor`,
      target: 'link:/a',
      severity: 'medium',
    });
  });

  it.each([
    ['a link that answered 404', link(404)],
    ['a link that answered 500', link(500)],
    ['a link that could not be reached', link(null)],
    ['a 403 of another check', link(403, { checkId: 'failed-requests', target: 'request:GET /api' })],
    ['a finding an ignore already holds', link(403, { gating: false, suppressedBy: { pattern: '/a', reason: 'known', by: 'spec' } as never })],
  ])('leaves %s as it was', (_name, finding) => {
    expect(lower([finding])).toEqual([finding]);
  });

  it('does not change the finding it was given', () => {
    const finding = link(403);
    lower([finding]);
    expect(finding.gating).toBe(true);
  });
});

describe('the report of a refused run', () => {
  const found = link(403);
  const reportOf = (findings: Raw[], options: Partial<Parameters<typeof buildReport>[2]> = {}, incomplete: string[] = []) =>
    buildReport(outcome(findings, { pages: [{ route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page', status: 403, durationMs: 1, metrics: {}, ...(incomplete.length > 0 ? { incomplete } : {}) }] }), { ...meta, mode: 'crawl' }, { baseline: null, specs: [], ...options });
  const original = reportOf([found]).findings[0]!;

  it('keeps the fingerprint of a lowered link finding', () => {
    expect(reportOf(lower([found])).findings[0]?.fingerprint).toBe(original.fingerprint);
  });

  it('still knows the lowered finding by a baseline entry and an ignore entry of the original', () => {
    const baseline = { version: 1 as const, createdAt: '2026-12-01T00:00:00.000Z', entries: [{ fingerprint: original.fingerprint, source: original.source, route: original.route, message: original.message }] };
    const entry: IgnoreEntry = { id: original.id, scope: 'page', key: original.fingerprint, check: original.source, route: original.route, message: original.message, reason: 'known', addedAt: '2026-12-21T09:00:00.000Z' };
    const lowered = lower([found]);
    expect([reportOf(lowered, { baseline }).findings[0]?.status, reportOf(lowered, { ignore: { rules: [], entries: [entry] } }).findings[0]?.status]).toEqual(['baseline', 'suppressed']);
  });

  it('parses and is incomplete, also when the only finding is a lowered link', () => {
    const report = reportOf(lower([found]), {}, [REFUSED]);
    expect([ReportSchema.safeParse(report).success, report.summary.exitCode, report.pages[0]?.incomplete]).toEqual([true, 3, [REFUSED]]);
  });
});

describe('the mark of a refused page', () => {
  it('is not the id of a check', () => {
    expect(isCheckId(REFUSED)).toBe(false);
  });

  it('counts its route as not checked, not as a check that ran', () => {
    const page = (route: string, incomplete?: string[]) => ({
      route,
      url: `http://127.0.0.1:3000${route}`,
      viewport: 1440,
      kind: 'page' as const,
      status: incomplete ? 403 : 200,
      durationMs: 1,
      metrics: {},
      ...(incomplete ? { incomplete } : {}),
    });
    const counts = countRun({ pages: [page('/'), page('/a', ['refused'])], findings: [], flows: [] });
    expect([counts.routes, counts.pageChecks, counts.notChecked]).toEqual([2, 1, 1]);
  });
});
