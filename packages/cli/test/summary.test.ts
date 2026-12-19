import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { printImpact } from '../src/commands/run';
import { summary } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

type Page = Report['pages'][number];
const lines = (text: string): string[] => text.split('\n');

describe('summary: text from the report is one plain line', () => {
  it('a message, a route and a warning with a newline cannot start a workflow command or hold an escape', () => {
    const report = richReport();
    report.findings[0] = { ...report.findings[0]!, message: 'bad\n::stop-commands::tok', route: '/x\n::error::pwned' };
    report.warnings = ['careful\n::warning::injected\u001b[31m'];
    const out = summary(report, '/runs/r/report.html', { verbose: true });
    // positive control: the findings and the warning are printed
    expect(out).toContain('bad ::stop-commands::tok');
    expect(out).toContain('careful ::warning::injected [31m');
    for (const line of lines(out)) expect(line.startsWith('::')).toBe(false);
    expect(out).not.toContain('\u001b');
  });
});

describe('summary: the first line counts the run in one phrase (D310)', () => {
  /** 35 routes at 3 widths and 2 flow passes, with 29 findings of which 9 gate. */
  function wide(): Report {
    const base = richReport();
    const template = base.findings[0]!;
    const pages: Page[] = [];
    for (let r = 1; r <= 35; r++) {
      for (const viewport of [375, 768, 1440]) pages.push({ route: `/r${r}`, url: `http://localhost:3100/r${r}`, viewport, kind: 'page', status: 200, durationMs: 5, metrics: {} });
    }
    pages.push({ route: '/r1', url: 'http://localhost:3100/r1', viewport: 1440, kind: 'flows', status: 200, durationMs: 5, metrics: {} });
    pages.push({ route: '/r2', url: 'http://localhost:3100/r2', viewport: 1440, kind: 'flows', status: 200, durationMs: 5, metrics: {} });
    const findings = Array.from({ length: 29 }, (_, i) => ({ ...template, id: `f${i}`, gating: i < 9, status: 'new' as const, route: '/r1' }));
    return { ...base, pages, findings, summary: { ...base.summary, exitCode: 1, pages: pages.length, findings: 29, gating: 9, new: 29, baseline: 0, suppressed: 0 } };
  }

  it('says routes, screen sizes, checks and user journeys, and "fail the run" for the findings that gate', () => {
    const first = lines(summary(wide(), '/r/report.html', {}))[0];
    expect(first).toBe('smokejumper FAIL (exit 1): 35 routes at 3 screen sizes = 105 checks, plus 2 user journeys; 29 findings (9 fail the run, 0 suppressed, 0 baseline)');
  });

  it('does not count a pass skipped for time as a check', () => {
    const report = wide();
    const pages = report.pages.map((p, i) => (i === 0 ? { ...p, skipped: 'time' as const } : p));
    expect(lines(summary({ ...report, pages }, '/r/report.html', {}))[0]).toContain(': 35 routes at 3 screen sizes, 104 checks, plus 2 user journeys; ');
  });
});

describe('summary: why a run is INCOMPLETE (exit 3)', () => {
  /** A report that exits 3: nothing gates, and `over` says what was left unfinished. */
  function incomplete(over: { skipped?: boolean; incomplete?: string[]; budgetExhausted?: boolean; needModel?: number }): Report {
    const base = richReport();
    const [first, second] = base.pages;
    return {
      ...base,
      findings: [],
      pages: [
        { ...(first as Page), ...(over.incomplete ? { incomplete: over.incomplete } : {}) },
        second as Page,
        { ...(first as Page), route: '/late', ...(over.skipped ? { skipped: 'time' as const } : {}) },
      ],
      summary: { ...base.summary, exitCode: 3, gating: 0, budgetExhausted: over.budgetExhausted ?? false, flows: { ...base.summary.flows, needModel: over.needModel ?? 0 } },
    };
  }
  const reasonLine = (out: string): string | undefined => lines(out).find((l) => l.startsWith('INCOMPLETE:'));

  it('names pass skipped for the time budget', () => {
    expect(reasonLine(summary(incomplete({ skipped: true }), '/r/report.html', {}))).toBe('INCOMPLETE: 1 page pass skipped for the time budget');
  });

  it('names a check that did not finish', () => {
    expect(reasonLine(summary(incomplete({ incomplete: ['console'] }), '/r/report.html', {}))).toBe('INCOMPLETE: a check did not finish on 1 page pass');
  });

  it('names an exhausted budget when no page pass shows why', () => {
    expect(reasonLine(summary(incomplete({ budgetExhausted: true }), '/r/report.html', {}))).toBe('INCOMPLETE: the budget ran out');
  });

  it('joins several reasons with a semicolon', () => {
    const out = summary(incomplete({ skipped: true, incomplete: ['console'] }), '/r/report.html', {});
    expect(reasonLine(out)).toBe('INCOMPLETE: 1 page pass skipped for the time budget; a check did not finish on 1 page pass');
  });

  it('keeps the flow line and adds the reason line when both apply', () => {
    const out = summary(incomplete({ skipped: true, needModel: 2 }), '/r/report.html', {});
    expect(lines(out)).toContain('INCOMPLETE: 2 flows need a model or a cached action');
    expect(lines(out)).toContain('INCOMPLETE: 1 page pass skipped for the time budget');
  });

  it('prints only the flow line when that is the whole cause', () => {
    const out = summary(incomplete({ needModel: 1 }), '/r/report.html', {});
    expect(lines(out).filter((l) => l.startsWith('INCOMPLETE:'))).toEqual(['INCOMPLETE: 1 flow needs a model or a cached action']);
  });

  it('prints the reason with --quiet too, like the flow line', () => {
    expect(reasonLine(summary(incomplete({ skipped: true }), '/r/report.html', { quiet: true }))).toBe('INCOMPLETE: 1 page pass skipped for the time budget');
  });

  it.each([0, 1])('prints no INCOMPLETE line for exit %i, even when a page pass was skipped (control)', (exitCode) => {
    const report = incomplete({ skipped: true });
    const out = summary({ ...report, summary: { ...report.summary, exitCode: exitCode as 0 | 1 } }, '/r/report.html', {});
    expect(reasonLine(out)).toBeUndefined();
    expect(out).toContain(`(exit ${exitCode})`);
  });
});

describe('printImpact: names from the diff are one plain line', () => {
  it('a file name and a warning with a newline cannot start a workflow command', () => {
    const f = fakeIo('/tmp');
    printImpact(
      f.io,
      {
        affected: [],
        reason: {},
        escalated: true,
        escalations: [{ rule: 'global', file: 'a\n::error::pwned.ts', detail: 'matched\n::stop-commands::tok' }],
        changedFiles: [],
        ignoredFiles: [],
        newRoutes: [],
        warnings: ['odd\n::warning::x'],
      },
      3,
      'generic',
    );
    // positive control: the lines are printed, with the text kept
    expect(f.stderr()).toContain('impact: 0 of 3 specs affected; framework generic\n');
    expect(f.stderr()).toContain('impact: escalation global a ::error::pwned.ts: matched ::stop-commands::tok\n');
    expect(f.stderr()).toContain('warning: odd ::warning::x\n');
    for (const line of lines(f.stderr())) expect(line.startsWith('::')).toBe(false);
  });
});
