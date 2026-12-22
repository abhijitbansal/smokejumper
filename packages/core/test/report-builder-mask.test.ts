// The last safety of the masking (D427): a masked report that the schema refuses must not cost the run its report, and the report
// that is written instead never holds a text of the run that was not masked.
import { describe, expect, it } from 'vitest';
import { buildReport, type Report } from '../src/index';
import { meta, outcome, pageOf, raw } from './report-builder-helpers';

const SECRET = 'hunter2-long-value';
const run = outcome([raw({ message: SECRET, route: `/${SECRET}`, url: `http://localhost:3100/${SECRET}` })], { pages: [pageOf({ route: `/${SECRET}` })], warnings: [SECRET] });
const told = { ...meta, runName: SECRET, baseURL: `http://localhost:3100/${SECRET}` };
const built = (mask: (report: Report) => Report) => buildReport(run, told, { baseline: null, specs: [], mask });

/** A mask that leaves a report the schema refuses, and the value in it. */
const breaking = (report: Report): Report => ({ ...report, tool: { ...report.tool, name: 'REDACTED' as 'smokejumper' } });

describe('a masked report that does not parse', () => {
  it('still gives a report: the verdict and the counts, one warning, and none of the run\'s texts', () => {
    const report = built(breaking);

    expect(report.summary).toMatchObject({ exitCode: 1, findings: 1, gating: 1, pages: 1 });
    expect([report.findings, report.pages, report.flows, report.judgments, report.newRoutes]).toEqual([[], [], [], [], []]);
    expect(report.warnings).toEqual(['the report did not fit its format after the known secrets were taken out, so its findings, pages and settings are left out: this is a bug in smokejumper, please report it']);
    expect(JSON.stringify(report)).not.toContain(SECRET);
    expect(report.run).toMatchObject({ id: 'r1', baseURL: 'REDACTED', runName: null });
  });

  it('control: a mask that fits keeps the findings', () => {
    expect(built((report) => report).findings).toHaveLength(1);
  });
});
