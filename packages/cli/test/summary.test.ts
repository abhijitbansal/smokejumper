import { describe, expect, it } from 'vitest';
import { printImpact } from '../src/commands/run';
import { summary } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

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
    );
    // positive control: the lines are printed, with the text kept
    expect(f.stderr()).toContain('impact: escalation global a ::error::pwned.ts: matched ::stop-commands::tok\n');
    expect(f.stderr()).toContain('warning: odd ::warning::x\n');
    for (const line of lines(f.stderr())) expect(line.startsWith('::')).toBe(false);
  });
});
