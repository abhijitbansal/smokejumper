// A run of `run --ci` (D610, D611): what the report says CI left out, and the exit code of one that asked for AI and had no
// key. A pull request of a fork gets no secret, so a missing key is said and does not fail it; nothing else is excused.
import { describe, expect, it } from 'vitest';
import { buildReport, ciNote, ReportSchema, type ReportMeta, type RunOutcome } from '../src/index';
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

  it('is null for a CI run of every spec with every check and AI', () => {
    expect(ciNote(built({ ci: { ai: 'on' } }, everyCheck))).toBeNull();
  });

  it('is null for a run that is no CI run, however narrow it was', () => {
    expect(ciNote(built({ changed: { base: 'origin/main' } }, { looked: { checks: [], rulesOff: [], off: ['perf'] } }))).toBeNull();
  });
});
