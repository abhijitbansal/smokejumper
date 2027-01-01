// A run of `run --ci` (D610, D611): what the report says CI left out, and the exit code of one that asked for AI and had no
// key. A pull request of a fork gets no secret, so a missing key is said and does not fail it; nothing else is excused.
import { describe, expect, it } from 'vitest';
import { buildReport, ciNote, reportOnlyNote, ReportSchema, type ReportMeta, type RunOutcome } from '../src/index';
import { flowOf, meta, outcome, pageOf, raw, spec } from './report-builder-helpers';

const built = (over: Partial<ReportMeta>, run: Partial<RunOutcome> = {}, findings: RunOutcome['findings'] = []) =>
  buildReport(outcome(findings, { pages: [pageOf()], ...run }), { ...meta, ...over }, { baseline: null, specs: [spec('a', 'approved')] });

const needsModel = { flows: [flowOf({ status: 'skipped-no-model' })] };
const everyCheck = { looked: { checks: ['overflow', 'console'], rulesOff: [] } };

describe('the exit code of a CI run with a flow that needs a model', () => {
  it('is 0 when CI asked for AI and no key is set', () => {
    const report = built({ ci: { ai: 'no-key' } }, needsModel);
    expect(report.summary.exitCode).toBe(0);
    expect(report.summary.flows.needModel).toBe(1);
  });

  it.each([
    ['CI asked for no AI', { ci: { ai: 'off' as const } }],
    ['CI has a key', { ci: { ai: 'on' as const } }],
    ['the run is no CI run', {}],
  ])('is 3 when %s', (_name, over) => {
    expect(built(over, needsModel).summary.exitCode).toBe(3);
  });

  it('is still 3 without a key when something else is missing', () => {
    expect(built({ ci: { ai: 'no-key' } }, { ...needsModel, budgetExhausted: true }).summary.exitCode).toBe(3);
  });

  it('is still 1 without a key when a finding gates', () => {
    expect(built({ ci: { ai: 'no-key' } }, needsModel, [raw()]).summary.exitCode).toBe(1);
  });
});

describe('report.run.ci', () => {
  it('holds what CI said of AI, in a report the schema takes', () => {
    const report = built({ ci: { ai: 'no-key' } });
    expect(ReportSchema.parse(report).run.ci).toEqual({ ai: 'no-key' });
  });

  it('holds that the result does not count, and only that', () => {
    const report = built({ ci: { ai: 'off', gate: false } });
    expect(ReportSchema.parse(report).run.ci).toEqual({ ai: 'off', gate: false });
    const counted = { ...report, run: { ...report.run, ci: { ai: 'off', gate: true } } };
    expect(ReportSchema.safeParse(counted).success).toBe(false);
  });

  it('is absent from a run that is no CI run', () => {
    expect(built({}).run).not.toHaveProperty('ci');
  });
});

describe('ciNote', () => {
  it('names the narrowing to the change, the checks switched off and AI', () => {
    const report = built({ ci: { ai: 'off' }, changed: { base: 'origin/main' } }, { looked: { checks: ['overflow'], rulesOff: [], off: ['console', 'perf'] } });
    expect(ciNote(report)).toBe('CI did not run everything: only the specs the change affects ran; checks switched off: console, perf; AI off, so no model was called.');
  });

  it('says that a key is missing, and how many flows that left unrun', () => {
    const report = built({ ci: { ai: 'no-key' } }, { ...needsModel, ...everyCheck });
    expect(ciNote(report)).toBe('CI did not run everything: AI is on and no model key is set, so no model was called; 1 flow that needs a model did not run.');
  });

  it('counts several flows in the plural', () => {
    const report = built({ ci: { ai: 'no-key' } }, { flows: [flowOf({ status: 'skipped-no-model' }), flowOf({ flowId: 'g', status: 'skipped-no-model' })], ...everyCheck });
    expect(ciNote(report)).toContain('2 flows that need a model did not run');
  });

  it('does not count a flow stopped by an ambiguous name among those that need a model', () => {
    const steps = [{ index: 0, text: 'Click x', status: 'skipped-no-model' as const, cause: 'ambiguous' as const }];
    const report = built({ ci: { ai: 'no-key' } }, { flows: [flowOf({ status: 'skipped-no-model', steps }), flowOf({ flowId: 'g', status: 'skipped-no-model' })], ...everyCheck });
    expect(ciNote(report)).toContain('; 1 flow that needs a model did not run; 1 flow stopped by a name that several elements have did not run.');
  });


  // exit 3 has its own line that says which flows need a model; saying it twice helps nobody
  it('leaves the flows to the verdict of an incomplete run', () => {
    expect(ciNote(built({ ci: { ai: 'off' } }, { ...needsModel, ...everyCheck }))).toBe('CI did not run everything: AI off, so no model was called.');
  });

  it('says that nothing was tested when the change affects no spec', () => {
    const report = built({ ci: { ai: 'on' }, changed: { base: 'origin/main' } }, { pages: [], ...everyCheck });
    expect(ciNote(report)).toBe('CI did not run everything: no spec is affected by this change, so nothing was tested.');
  });

  it('does not say that the change affects no spec when the run stopped before the first page of one', () => {
    const impact = { affected: ['home'], reason: {}, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: [], warnings: [] };
    const report = built({ ci: { ai: 'on' }, changed: { base: 'origin/main' }, crash: 'the browser closed', impact }, { pages: [], ...everyCheck });
    expect(ciNote(report)).toBe('CI did not run everything: only the specs the change affects ran.');
  });

  // it left nothing out: a crawl never calls a model, so "AI off" would read as a switch that somebody can turn
  it.each(['off', 'on', 'no-key'] as const)('is null for a crawl that opened every page with every check when ci.ai is %s', (ai) => {
    const report = built({ mode: 'crawl', ci: { ai } }, { crawl: { maxPages: 50, moreFound: 0 }, ...everyCheck });
    expect(ciNote(report)).toBeNull();
  });

  it.each([
    [1, '1 more page was found and not opened (crawl.maxPages is 50)'],
    [12, '12 more pages were found and not opened (crawl.maxPages is 50)'],
  ])('says that a crawl stopped at its page limit with %d more found', (moreFound, words) => {
    const report = built({ mode: 'crawl', ci: { ai: 'off' } }, { crawl: { maxPages: 50, moreFound }, ...everyCheck });
    expect(ciNote(report)).toBe(`CI did not run everything: ${words}; a crawl calls no model.`);
  });

  it('is null for a CI run of every spec with every check and AI', () => {
    expect(ciNote(built({ ci: { ai: 'on' } }, everyCheck))).toBeNull();
  });

  it('is null for a run that is no CI run, however narrow it was', () => {
    expect(ciNote(built({ changed: { base: 'origin/main' } }, { looked: { checks: [], rulesOff: [], off: ['perf'] } }))).toBeNull();
  });
});

describe('reportOnlyNote', () => {
  const reportOnly = { ci: { ai: 'off', gate: false } } as const;

  it('says that the run would have failed when a finding gates, and the report keeps its own verdict', () => {
    const report = built(reportOnly, {}, [raw()]);
    expect(reportOnlyNote(report)).toBe('Report only: this run would have failed, but the config says ci.gate: false.');
    expect(report.summary.exitCode).toBe(1);
  });

  it('says that the run did not complete when it is incomplete', () => {
    expect(reportOnlyNote(built(reportOnly, needsModel))).toBe('Report only: this run did not complete, but the config says ci.gate: false.');
  });

  it('is null when no page was checked: that job fails with the gate off too', () => {
    const report = built(reportOnly, { pages: [], budgetExhausted: true });
    expect(report.summary.exitCode).toBe(3);
    expect(reportOnlyNote(report)).toBeNull();
  });

  it.each([
    ['nothing gates', reportOnly, []],
    // a broken run fails the job all the same
    ['the run crashed (exit 2)', { ...reportOnly, crash: 'the browser closed' }, [raw()]],
    ['the result counts', { ci: { ai: 'off' as const } }, [raw()]],
    ['the run is no CI run', {}, [raw()]],
  ])('is null when %s', (_name, over, findings) => {
    expect(reportOnlyNote(built(over, {}, findings))).toBeNull();
  });
});

describe('a run that GitHub gave no secrets (0.10.0)', () => {
  const withheld = (specs: string[], more = 0) => ({ why: 'fork' as const, signIns: ['user'], specs, more });
  const said = (over: Partial<ReportMeta>, run: Partial<RunOutcome> = {}) => ciNote(built({ changed: { base: 'origin/main' }, ...over }, { ...everyCheck, ...run }));
  const affected = (ids: string[]) => ({ changedFiles: [], ignoredFiles: [], affected: ids, reason: {}, escalated: false, escalations: [], newRoutes: [], warnings: [] });

  it('is stored in a report that the schema takes, with at most 50 specs', () => {
    const ci = { ai: 'off' as const, withheld: withheld(['a'], 3) };
    expect(ReportSchema.parse(built({ ci })).run.ci).toEqual(ci);
    const many = Array.from({ length: 51 }, (_, i) => `s${i}`);
    expect(() => built({ ci: { ai: 'off', withheld: withheld(many) } })).toThrow('expected array to have <=50 items');
  });

  it.each([
    ['one spec', withheld(['a']), '1 spec that needs a sign-in did not run, because GitHub gives this pull request no secrets'],
    ['several, some not listed', withheld(['a', 'b'], 2), '4 specs that need a sign-in did not run, because GitHub gives this pull request no secrets'],
  ])('counts what was left out of a run: %s', (_what, left, says) => {
    expect(said({ ci: { ai: 'off', withheld: left }, impact: affected(['a', 'b', 'c', 'd', 'e']) })).toContain(says);
  });

  it('says that nothing was tested when no other spec is affected', () => {
    const note = said({ ci: { ai: 'off', withheld: withheld(['a']) }, impact: affected(['a']) }, { pages: [] });
    expect(note).toContain('nothing was tested: the specs this change affects need a sign-in, and GitHub gives this pull request no secrets');
    expect(note).not.toContain('no spec is affected');
    expect(note).not.toContain('only the specs the change affects ran');
  });

  it('says of a crawl that the pages behind the sign-in were not checked', () => {
    expect(ciNote(built({ mode: 'crawl', ci: { ai: 'off', withheld: withheld([]) } }, everyCheck))).toBe(
      'CI did not run everything: signed-in pages were not checked, because GitHub gives this pull request no secrets; a crawl calls no model.',
    );
  });
});
