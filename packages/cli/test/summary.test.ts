import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { printImpact } from '../src/commands/run';
import { summary } from '../src/commands/shared';
import { styleFor } from '../src/ui/style';
import { renderSummaryBox } from '../src/ui/summary-box';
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

describe('summary: the whole text of a run with no git data', () => {
  it('is the text this tool printed before the git line was added', () => {
    // copied from the output of this function before the git line was added (a pin, not a red-first test)
    expect(summary(richReport(), '/r/report.html', {})).toBe(
      [
        'smokejumper FAIL (exit 1): 3 routes at 1 screen size, 1 check, plus 1 user journey (1 failed); 7 findings (5 fail the run, 1 suppressed, 1 baseline)',
        '  [critical] a11y /shop/route-2@375,768,1440: Images must have alternative text (image-alt) at main > section.catalogue > ul.product-grid > li.product-card:nth-child(3) > div.product-card__body > a.product-card__link > span.product-card__title--truncated-without-spaces',
        '  [high] overflow /shop/route-1@375,768,1440: Text is clipped horizontally',
        '  [high] failed-requests /shop/route-3@375,768,1440: Request failed with 500',
        `  [medium] console /shop/route-4@375,768,1440: Uncaught TypeError: Cannot read properties of undefined (reading '${'x'.repeat(90)}')`,
        '  [medium] broken-links /shop/route-5@375,768,1440: Broken link',
        '  1 warning(s) (see the report, or use --verbose)',
        'report: /r/report.html',
        '',
      ].join('\n'),
    );
  });
});

describe('summary: why a step was skipped (D437)', () => {
  const flowOf = (flowId: string, viewport: number, reason: string): Report['flows'][number] => ({
    specId: 's', route: '/cart', flowId, viewport, status: 'skipped-no-model', attempts: 1, modelCalls: 0, durationMs: 1,
    steps: [{ index: 0, text: 'Click "api"', status: 'skipped-no-model', reason }],
  });

  it('says it once per step, whatever the number of screen sizes, on one plain line', () => {
    const report = richReport();
    report.flows = [flowOf('f', 375, 'no visible element is named "api\n::error::x"'), flowOf('f', 1440, 'no visible element is named "api\n::error::x"')];
    const out = lines(summary(report, '/r/report.html', {})).filter((l) => l.includes('skipped step'));
    expect(out).toEqual(['  skipped step: /cart f, step 1 "Click "api"": no visible element is named "api ::error::x"']);
  });

  it('names at most three and counts the rest, and says nothing with --quiet', () => {
    const report = richReport();
    report.flows = ['a', 'b', 'c', 'd', 'e'].map((id) => flowOf(id, 1440, 'r'));
    const out = lines(summary(report, '/r/report.html', {})).filter((l) => l.includes('skipped step'));
    expect(out).toHaveLength(4);
    expect(out[3]).toBe('  ... and 2 more skipped steps');
    expect(summary(report, '/r/report.html', { quiet: true })).not.toContain('skipped step');
  });
});

describe('summary: the count of findings', () => {
  it.each<[number, string]>([[0, '0 findings ('], [1, '; 1 finding ('], [2, '2 findings (']])('says %i in words that fit the number', (findings, words) => {
    const report = richReport();
    const [first] = lines(summary({ ...report, summary: { ...report.summary, findings } }, '/r/report.html', {}));
    expect(first).toContain(words);
  });
});

describe('summary: a dirty working tree (D346)', () => {
  const sha = 'a'.repeat(40);
  const withGit = (git: NonNullable<Report['run']['git']>): Report => {
    const base = richReport();
    return { ...base, run: { ...base.run, git } };
  };
  const dirty3 = { commit: sha, branch: 'main', dirty: true, changedFiles: 3 };
  const clean = summary(richReport(), '/r/report.html', {});

  it('adds exactly one line, just before the report line, with the short commit and the branch', () => {
    const out = lines(summary(withGit(dirty3), '/r/report.html', {}));
    const without = lines(clean);
    const reportLine = out.indexOf('report: /r/report.html');
    expect(out).toHaveLength(without.length + 1);
    expect(out[reportLine - 1]).toBe('  dirty: 3 files are not committed (commit aaaaaaa on main)');
    expect(out.filter((_, i) => i !== reportLine - 1)).toEqual(without);
  });

  it('says a detached HEAD, and "1 file" for one', () => {
    const out = lines(summary(withGit({ ...dirty3, branch: null, changedFiles: 1 }), '/r/report.html', {}));
    expect(out[out.indexOf('report: /r/report.html') - 1]).toBe('  dirty: 1 file is not committed (commit aaaaaaa, detached)');
  });

  it('prints the branch as one plain line', () => {
    const out = summary(withGit({ ...dirty3, branch: 'x\n::error::pwned\u009b31m' }), '/r/report.html', {});
    expect(out).toContain('  dirty: 3 files are not committed (commit aaaaaaa on x ::error::pwned 31m)\n');
    for (const line of lines(out)) expect(line.startsWith('::')).toBe(false);
  });

  it('prints no dirty line with --quiet (control: the same report prints it without)', () => {
    expect(summary(withGit(dirty3), '/r/report.html', {})).toContain('dirty:');
    expect(summary(withGit(dirty3), '/r/report.html', { quiet: true })).not.toContain('dirty:');
  });

  it.each([
    ['a clean tree', { commit: sha, branch: 'main', dirty: false, changedFiles: 0 }],
    ['a dirty state that was not read', { commit: sha, branch: 'main', dirty: null, changedFiles: null }],
  ])('adds no line for %s', (_name, git) => {
    expect(summary(withGit(git), '/r/report.html', {})).toBe(clean);
  });
});

describe('summary: the shareable copy (D339)', () => {
  const sha = 'a'.repeat(40);
  const dirtyReport = (): Report => {
    const base = richReport();
    return { ...base, run: { ...base.run, git: { commit: sha, branch: 'main', dirty: true, changedFiles: 3 } } };
  };
  const copy = '/r/smokejumper-20261219-221500-a1b2.html';
  const note = 'note: this copy shows the screens of your app. Look at it before you send it.';

  it('on a dirty tree the last lines are dirty:, the note on the screens, shareable copy: and report:, in that order', () => {
    const out = lines(summary(dirtyReport(), '/r/report.html', { shareablePath: copy }));
    expect(out.slice(-5)).toEqual([
      '  dirty: 3 files are not committed (commit aaaaaaa on main)',
      note,
      `shareable copy: ${copy}`,
      'report: /r/report.html',
      '',
    ]);
  });

  it('on a clean run the note and the shareable copy line are the two lines before report:, and nothing else changes', () => {
    const without = lines(summary(richReport(), '/r/report.html', {}));
    const out = lines(summary(richReport(), '/r/report.html', { shareablePath: copy }));
    expect(out).toHaveLength(without.length + 2);
    expect(out.slice(-4)).toEqual([note, `shareable copy: ${copy}`, 'report: /r/report.html', '']);
    expect(out.filter((l) => !l.startsWith('shareable copy: ') && l !== note)).toEqual(without);
  });

  it('says that the copy shows what a signed-in session saw, in place of the plain note, for a run that was signed in', () => {
    const base = richReport();
    const signedIn: Report = { ...base, run: { ...base.run, httpAccess: true } };

    const out = lines(summary(signedIn, '/r/report.html', { shareablePath: copy }));

    expect(out.slice(-4)).toEqual([
      'warning: this run was signed in, so the copy shows what the signed-in session saw: names, e-mail addresses, orders. Send it only to someone who may see that account.',
      `shareable copy: ${copy}`,
      'report: /r/report.html',
      '',
    ]);
    expect(out).not.toContain(note);
  });

  it('keeps the path at the end of its line, as the line that people copy', () => {
    expect(lines(summary(richReport(), '/r/report.html', { shareablePath: copy }))).toContain(`shareable copy: ${copy}`);
  });

  it('with --quiet the summary names the report and no shareable copy', () => {
    const out = summary(richReport(), '/r/report.html', { quiet: true, shareablePath: copy });
    expect(out).not.toContain('shareable copy:');
    expect(out).not.toContain('shows the screens');
    expect(out.endsWith('report: /r/report.html\n')).toBe(true);
    // control: the same call without --quiet names it
    expect(summary(richReport(), '/r/report.html', { shareablePath: copy })).toContain(`shareable copy: ${copy}`);
  });

  it('with no shareablePath the summary ends on the report line and names no copy (control; the whole text is pinned above)', () => {
    const out = lines(summary(richReport(), '/r/report.html', {}));
    expect(out.slice(-2)).toEqual(['report: /r/report.html', '']);
    expect(out.filter((l) => l.startsWith('shareable copy:'))).toEqual([]);
  });

  it('prints the path of the copy as one plain line', () => {
    const out = summary(richReport(), '/r/report.html', { shareablePath: '/r/a\n::error::x.html' });
    for (const line of lines(out)) expect(line.startsWith('::')).toBe(false);
    expect(out).toContain('shareable copy: /r/a ::error::x.html\n');
  });
});

describe('summary: the first line counts the run in one phrase (D310)', () => {
  /** 35 routes at 3 widths and 8 user journeys of which 2 failed, with 29 findings of which 9 gate. */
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
    const flows = Array.from({ length: 8 }, (_, i) => ({ ...base.flows[0]!, flowId: `j${i}`, status: i < 2 ? ('failed' as const) : ('passed' as const) }));
    return { ...base, pages, findings, flows, summary: { ...base.summary, exitCode: 1, pages: pages.length, findings: 29, gating: 9, new: 29, baseline: 0, suppressed: 0 } };
  }

  it('says routes, screen sizes, checks and user journeys, and "fail the run" for the findings that gate', () => {
    const first = lines(summary(wide(), '/r/report.html', {}))[0];
    expect(first).toBe('smokejumper FAIL (exit 1): 35 routes at 3 screen sizes = 105 checks, plus 8 user journeys (6 passed, 2 failed); 29 findings (9 fail the run, 0 suppressed, 0 baseline)');
  });

  it('gives the journeys a row of their own in the box when the phrase is wider than the box, so no count is cut off', () => {
    const style = styleFor({ layout: 'rich', color: false, unicode: true, links: false }, () => 81);
    const rows = renderSummaryBox({ report: wide(), reportPath: '/r/report.html' }, style);
    expect(rows.slice(2, 5).map((row) => row.replace(/^│ | *│$/g, ''))).toEqual(['Gate: 35 of 35 pages checked, 8 user journeys, judge on (advisory)', '35 routes at 3 screen sizes = 105 checks', '  plus 8 user journeys (6 passed, 2 failed)']);
  });

  it('does not count a pass skipped for time as a check', () => {
    const report = wide();
    const pages = report.pages.map((p, i) => (i === 0 ? { ...p, skipped: 'time' as const } : p));
    expect(lines(summary({ ...report, pages }, '/r/report.html', {}))[0]).toContain(': 35 routes at 3 screen sizes, 104 checks, plus 8 user journeys (6 passed, 2 failed); ');
  });
});

describe('summary: why a run is INCOMPLETE (exit 3)', () => {
  /** A report that exits 3: nothing gates, and `over` says what was left unfinished. */
  function incomplete(over: { skipped?: boolean; incomplete?: string[]; budgetExhausted?: boolean; needModel?: number; ambiguous?: number }): Report {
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
      summary: { ...base.summary, exitCode: 3, gating: 0, budgetExhausted: over.budgetExhausted ?? false, flows: { ...base.summary.flows, needModel: over.needModel ?? 0, ...(over.ambiguous === undefined ? {} : { ambiguous: over.ambiguous }) } },
    };
  }
  const reasonLine = (out: string): string | undefined => lines(out).find((l) => l.startsWith('INCOMPLETE:'));

  it('names pass skipped for the time budget', () => {
    expect(reasonLine(summary(incomplete({ skipped: true }), '/r/report.html', {}))).toBe('INCOMPLETE: 1 page pass skipped for the time budget');
  });

  it('names a check that did not finish', () => {
    expect(reasonLine(summary(incomplete({ incomplete: ['console'] }), '/r/report.html', {}))).toBe('INCOMPLETE: a check did not finish on 1 page pass');
  });

  it('names the unread links of a crawl start page as that, not as a check', () => {
    expect(reasonLine(summary(incomplete({ incomplete: ['links'] }), '/r/report.html', {}))).toBe('INCOMPLETE: the links of the start page of a crawl could not be read');
  });

  it('names a crawl whose links all left the site as that, and not as a check', () => {
    expect(reasonLine(summary(incomplete({ incomplete: ['sign-in'] }), '/r/report.html', {}))).toBe(
      'INCOMPLETE: every link of a signed-in crawl was sent to another origin, so the sign-in may be lost',
    );
  });

  it('names both when a check did not finish on that start page too', () => {
    expect(reasonLine(summary(incomplete({ incomplete: ['console', 'links'] }), '/r/report.html', {}))).toBe(
      'INCOMPLETE: a check did not finish on 1 page pass; the links of the start page of a crawl could not be read',
    );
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

  it('gives the reason of the first step that no rule could take', () => {
    const report = incomplete({ needModel: 1 });
    const step = { index: 1, text: 'Open the menu', status: 'skipped-no-model', reason: 'this sentence is not one of the step forms' } as const;
    report.flows = [{ specId: 'shop', route: '/shop', flowId: 'buy', viewport: 1440, status: 'skipped-no-model', attempts: 1, steps: [step], modelCalls: 0, durationMs: 1 } as unknown as (typeof report.flows)[number]];
    expect(lines(summary(report, '/r/report.html', {}))).toContain(
      'INCOMPLETE: 1 flow needs a model or a cached action (shop/buy step 2 "Open the menu": this sentence is not one of the step forms)',
    );
  });

  it('says of a flow stopped by an ambiguous name that it is one, beside those that need a model', () => {
    const report = incomplete({ needModel: 2, ambiguous: 1 });
    const flow = (flowId: string, over: object) => ({ specId: 'shop', route: '/shop', flowId, viewport: 1440, status: 'skipped-no-model', attempts: 1, steps: [{ index: 0, text: `Step of ${flowId}`, status: 'skipped-no-model', ...over }], modelCalls: 0, durationMs: 1 });
    report.flows = [flow('pick', { reason: 'two have it', cause: 'ambiguous' }), flow('type', { reason: 'no form' })] as unknown as typeof report.flows;
    expect(lines(summary(report, '/r/report.html', {})).filter((l) => l.startsWith('INCOMPLETE:'))).toEqual([
      'INCOMPLETE: 1 flow needs a model or a cached action (shop/type step 1 "Step of type": no form)',
      'INCOMPLETE: 1 flow is stopped by a name that several elements have (shop/pick step 1 "Step of pick": two have it)',
    ]);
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

describe('summary: compare: and next: lines (design section 2)', () => {
  const sha = 'a'.repeat(40);
  const dirtyReport = (): Report => {
    const base = richReport();
    return { ...base, run: { ...base.run, git: { commit: sha, branch: 'main', dirty: true, changedFiles: 3 } } };
  };
  const copy = '/r/smokejumper-20261219-221500-a1b2.html';
  const all = { shareablePath: copy, compare: '2 new, 1 fixed since 20261219-221500-a1b2', next: [{ reason: '2 findings fail the run; open the report', command: 'npx smokejumper report' }, { reason: 'fix them, then run again', command: null }] };
  /** from the warnings line to the end: the part of the text the options place */
  const tail = (out: string): string[] => lines(out).slice(lines(out).findIndex((l) => l.includes('warning(s)')));

  it('prints warnings, dirty:, compare:, next:, shareable copy: and report: in that order', () => {
    expect(tail(summary(dirtyReport(), '/r/report.html', all))).toEqual([
      '  1 warning(s) (see the report, or use --verbose)',
      '  dirty: 3 files are not committed (commit aaaaaaa on main)',
      'compare: 2 new, 1 fixed since 20261219-221500-a1b2',
      'next: 2 findings fail the run; open the report: npx smokejumper report',
      'next: fix them, then run again',
      'note: this copy shows the screens of your app. Look at it before you send it.',
      `shareable copy: ${copy}`,
      'report: /r/report.html',
      '',
    ]);
  });

  it('prints nothing more when neither is given, and an empty next list adds no line (control: the text equals the one without options)', () => {
    const plain = summary(richReport(), '/r/report.html', {});

    expect(summary(richReport(), '/r/report.html', { next: [] })).toBe(plain);
    expect(summary(richReport(), '/r/report.html', { compare: 'x' })).not.toBe(plain);
  });

  it('prints neither with --quiet (control: the same options print both without it)', () => {
    const quiet = summary(dirtyReport(), '/r/report.html', { ...all, quiet: true });

    expect(quiet).not.toContain('compare:');
    expect(quiet).not.toContain('next:');
    expect(quiet.endsWith('report: /r/report.html\n')).toBe(true);
    expect(summary(dirtyReport(), '/r/report.html', all)).toContain('compare:');
    expect(summary(dirtyReport(), '/r/report.html', all)).toContain('next: fix them, then run again');
  });

  it('prints each text as one plain line, so a page title in a hint cannot start a workflow command', () => {
    const out = summary(richReport(), '/r/report.html', { compare: 'a\n::error::x', next: [{ reason: 'b\n::stop-commands::t\u001b[31m', command: null }] });

    expect(out).toContain('compare: a ::error::x\n');
    expect(out).toContain('next: b ::stop-commands::t [31m\n');
    for (const line of lines(out)) expect(line.startsWith('::')).toBe(false);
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
