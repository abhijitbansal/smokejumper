import { describe, expect, it } from 'vitest';
import { gateCounts, gatePhrase, pagesPhrase, type AskedSpec, type Finding, type PageResult, type Report } from '../src/index';

const page = (route: string, over: Partial<PageResult> = {}): PageResult => ({ route, url: route, viewport: 375, kind: 'page', status: 200, durationMs: 10, metrics: {}, ...over });
const unreached = (route: string): Finding => ({
  id: 'a'.repeat(12), fingerprint: 'a'.repeat(64), source: 'page', severity: 'high', status: 'new', gating: true,
  route, url: route, viewports: [375], message: 'Page did not load', evidence: {},
});
const spec = (id: string, over: Partial<AskedSpec> = {}): AskedSpec => ({ id, route: `/${id}`, status: 'approved', run: 'yes', flows: [], invariants: [], ignores: [], digest: id, ...over });
const journey = (flowId: string): Report['flows'][number] => ({ specId: 's', route: '/a', flowId, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 10 });

type Input = Parameters<typeof gateCounts>[0];
const input = (run: Partial<Input['run']> = {}, over: Partial<Input> = {}): Input => ({
  run: { mode: 'run', judge: 'off', ...run }, pages: [page('/a'), page('/b')], findings: [], flows: [], summary: {}, ...over,
});
const asked = (...specs: AskedSpec[]) => ({ specs, more: 0 });

describe('gateCounts and gatePhrase', () => {
  it('says the pages checked of those tried, the approved specs that ran, the journeys and the judge', () => {
    const counts = gateCounts(
      input(
        { judge: 'advisory', asked: asked(spec('a'), spec('b', { status: 'draft' }), spec('c', { run: 'excluded' }), spec('d', { run: 'not-chosen' }), spec('e')) },
        { pages: [page('/a'), page('/b', { skipped: 'time' }), page('/c')], findings: [unreached('/c')], flows: [journey('buy'), journey('pay')] },
      ),
    );
    expect(counts).toEqual({ pagesChecked: 1, pagesTried: 3, mode: 'run', approvedSpecs: 2, anySpec: true, journeys: 2, judge: 'advisory' });
    expect(gatePhrase(counts)).toBe('1 of 3 pages checked, 2 approved specs, 2 user journeys, judge on (advisory)');
  });

  it('says one of each in the singular, and what the draft specs would fail', () => {
    const counts = gateCounts(input({ asked: asked(spec('a')) }, { pages: [page('/a')], flows: [journey('buy')], summary: { draftFailures: { specs: 1, findings: 3, journeys: 1 } } }));
    expect(gatePhrase(counts)).toBe('1 of 1 page checked, 1 approved spec, 1 user journey, judge off, draft specs would fail the run (3 findings, 1 journey)');
  });

  it.each<[string, Partial<Input['run']>]>([
    ['of a project with no spec', { asked: asked() }],
    ['with no config file', { config: { file: null, settings: [], flags: [], env: [] } }],
    ['of another site', { anonymous: true }],
  ])('says plainly that a crawl %s ran without specs', (_name, run) => {
    expect(gatePhrase(gateCounts(input({ mode: 'crawl', ...run })))).toBe('2 of 2 pages checked, no specs (only the built-in checks gate), no user journeys, judge off');
  });

  it('leaves a page that redirects as its spec expects out of both counts, and one that did not load out of the first', () => {
    const sentOn = (route: string, viewport = 375) => page(route, { viewport, redirect: { to: '/home', expected: true } });
    const counts = (pages: PageResult[], findings: Finding[] = []) => pagesPhrase(gateCounts(input({}, { pages, findings })));

    expect(counts([page('/a'), sentOn('/old')])).toBe('1 of 1 page checked');
    expect(counts([page('/a'), sentOn('/old'), sentOn('/old', 1440)])).toBe('1 of 1 page checked');
    // redirected at one width, checked at the other
    expect(counts([page('/a'), sentOn('/old'), page('/old', { viewport: 1440 })])).toBe('2 of 2 pages checked');
    // redirected at one width, refused at the other: tried, and taken off once
    expect(counts([page('/a'), sentOn('/old')], [unreached('/old')])).toBe('1 of 2 pages checked');
    expect(counts([sentOn('/old')])).toBe('no pages to check');
  });

  it('says that no page was tried, not that none of none was checked', () => {
    expect(pagesPhrase(gateCounts(input({ asked: asked() }, { pages: [] })))).toBe('no pages tried');
  });

  it('says that none is approved when a crawl has draft specs only', () => {
    const counts = gateCounts(input({ mode: 'crawl', asked: asked(spec('a', { status: 'draft' })) }));
    expect(gatePhrase(counts)).toBe('2 of 2 pages checked, 0 approved specs, no user journeys, judge off');
  });

  it('says nothing of the specs when the report does not record them', () => {
    expect(gatePhrase(gateCounts(input()))).toBe('2 of 2 pages checked, no user journeys, judge off');
  });
});
