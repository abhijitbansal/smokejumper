// The default of a changed setting is stored with the run (`run.config.settings[].default`), so a page drawn later by a newer tool
// shows the default of the tool that made the run. Tested through the path of a real run: `runSetupOf`, `buildReport`, the schema.
import { describe, expect, it } from 'vitest';
import { buildReport, ReportSchema, type Report, type RunOutcome } from '@smokejumper/core';
import { renderHtml } from '@smokejumper/report';
import { resolveConfig } from '@smokejumper/spec';
import { runSetupOf } from '../src/provenance/run-setup';

const ROOT = '/work/project';
const PLAIN = 'hunter2-like-secret';
const config = (input: object) => resolveConfig({ baseURL: 'http://localhost:3000', ...input }, ROOT, `${ROOT}/smokejumper.config.yaml`);
const outcome = (): RunOutcome => ({ pages: [], findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T10:00:00.000Z', durationMs: 0, budgetExhausted: false });

/** The report as it is written and read again: built from the setup of a run, through JSON and the schema. */
function written(input: object, over: { anonymous?: boolean; env?: Record<string, string> } = {}): Report {
  const setup = runSetupOf({ config: config(input), env: over.env ?? {}, gitRead: null, ...(over.anonymous === undefined ? {} : { anonymous: over.anonymous }) });
  const report = buildReport(
    outcome(),
    { toolVersion: '0.4.0', runId: 'r1', mode: 'run', baseURL: 'http://localhost:3000', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0, config: setup.config },
    { baseline: null, specs: [] },
  );
  return ReportSchema.parse(JSON.parse(JSON.stringify(report))) as Report;
}
const rowOf = (report: Report, key: string) => report.run.config!.settings.find((s) => s.key === key);

describe('the default of a changed setting, in report.json', () => {
  it('stands beside the value of a changed setting, written the same way', () => {
    const report = written({ crawl: { maxPages: 20 }, capture: { fullPage: false }, cache: { dir: '/elsewhere' } });
    expect(rowOf(report, 'crawl.maxPages')).toEqual({ key: 'crawl.maxPages', value: '20', state: 'changed', default: '50' });
    expect(rowOf(report, 'capture.fullPage')).toEqual({ key: 'capture.fullPage', value: 'false', state: 'changed', default: 'true' });
    expect(rowOf(report, 'cache.dir')).toEqual({ key: 'cache.dir', value: 'outside the project', state: 'changed', default: '.smokejumper/cache' });
  });

  it('is left out of a setting at its default and of one with no fixed default', () => {
    const report = written({ concurrency: 3 });
    expect(rowOf(report, 'crawl.maxPages')).not.toHaveProperty('default');
    expect(rowOf(report, 'concurrency')).not.toHaveProperty('default');
  });

  it('is a count where the value is a count, in a crawl of another address', () => {
    const report = written({ crawl: { exclude: ['/a'] } }, { anonymous: true });
    expect(rowOf(report, 'crawl.exclude')).toEqual({ key: 'crawl.exclude', value: '1 entry', state: 'changed', default: '0 entries' });
  });

  it('goes through the known secrets of the session like the value', () => {
    // a header value that is also a part of the default model name: what is stored is masked in both
    const report = written({ model: { name: 'other-model' }, http: { headers: { 'x-bypass': 'claude-haiku-5-5' } } });
    expect(rowOf(report, 'model.name')?.default).toBe('"REDACTED"');
    expect(JSON.stringify(written({ crawl: { maxPages: 2 }, http: { headers: { 'x-bypass': PLAIN } } }))).not.toContain(PLAIN);
  });

  it('is shown on the page beside the value', () => {
    const html = renderHtml(written({ crawl: { maxPages: 20 } }));
    expect(html).toContain('<span class="rs-def">Default: <span class="rs-read">50 pages</span></span>');
  });
});
