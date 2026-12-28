// The closing box of a run on a terminal (D340, design 8.8). The report is `richReport()` with literal overrides; the style is a
// colourless unicode one that is 60 columns wide, so a box line is `│ ` + 56 columns + ` │`.
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { summary } from '../src/commands/shared';
import type { UiMode } from '../src/ui/mode';
import { plainLine } from '../src/text';
import { styleFor, visibleWidth } from '../src/ui/style';
import { renderSummaryBox, SUMMARY_FIXES, SUMMARY_SLOWEST } from '../src/ui/summary-box';
import { richReport } from './report-fixture';

const PLAIN_UNICODE: UiMode = { layout: 'rich', color: false, unicode: true, links: false };
const RICH_MODE: UiMode = { layout: 'rich', color: true, unicode: true, links: true };
const ASCII_MODE: UiMode = { layout: 'rich', color: false, unicode: false, links: false };
/** `width()` is `columns - 1`: a 61-column terminal gives the 60-column box */
const STYLE_60 = styleFor(PLAIN_UNICODE, () => 61);
const RICH_STYLE_60 = styleFor(RICH_MODE, () => 61);
const LONG_PATH = `/runs/${'abcd/'.repeat(15)}report-with-a-long-name.html`;
const EDGE = '│';
/** the line after the box that says what a copy shows */
const NOTE = 'note: this copy shows the screens of your app. Look at it before you send it.';

const finding = (over: Partial<Finding>): Finding => ({
  id: 'f00000000001', fingerprint: 'a'.repeat(64), source: 'overflow', severity: 'high', status: 'new', gating: true,
  route: '/shop', url: 'http://localhost:3100/shop', viewports: [375], message: 'Text is clipped', evidence: {}, ...over,
});
const pagePass = (route: string, durationMs: number, over: Partial<PageResult> = {}): PageResult => ({
  route, url: `http://localhost:3100${route}`, viewport: 375, kind: 'page', status: 200, durationMs, metrics: {}, ...over,
});

/** exit 1: 4 gating findings, 2 medium ones that do not gate (one in the baseline), 1 suppressed; 3 page passes; a dirty tree; an app version; 2 warnings */
function failing(): Report {
  const base = richReport();
  return {
    ...base,
    run: {
      ...base.run,
      git: { commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', branch: 'main', dirty: true, changedFiles: 3 },
      app: { version: '2.4.1', source: 'package.json' },
    },
    summary: { ...base.summary, exitCode: 1, pages: 3, findings: 7, gating: 4, new: 5, baseline: 1, suppressed: 1 },
    pages: [pagePass('/shop', 1200), pagePass('/cart', 2400), pagePass('/pay', 900)],
    findings: [
      finding({ id: 'f00000000001', source: 'a11y', severity: 'critical', route: '/cart', viewports: [375, 1280], message: 'Missing alt text' }),
      finding({ id: 'f00000000002', source: 'overflow', severity: 'high', route: '/shop', message: 'Text is clipped' }),
      finding({ id: 'f00000000003', source: 'failed-requests', severity: 'high', route: '/pay', message: 'Request failed' }),
      finding({ id: 'f00000000004', source: 'console', severity: 'medium', route: '/home', message: 'Uncaught TypeError' }),
      finding({ id: 'f00000000005', source: 'broken-links', severity: 'medium', route: '/about', gating: false, message: 'Broken link' }),
      finding({ id: 'f00000000006', source: 'console', severity: 'medium', route: '/faq', gating: false, status: 'baseline', message: 'Known warning' }),
      finding({ id: 'f00000000007', source: 'overflow', severity: 'low', route: '/old', gating: false, status: 'suppressed', message: 'Muted' }),
    ],
    warnings: ['first warning', 'second warning'],
  };
}

const withGating = (n: number): Report => ({
  ...failing(),
  findings: Array.from({ length: n }, (_, i) => finding({ id: `f${String(i + 1).padStart(11, '0')}`, route: `/r${i + 1}`, message: `Problem ${i + 1}` })),
});

/** exit 0: nothing gates, nothing is listed */
function passing(): Report {
  const base = failing();
  return { ...base, findings: [], warnings: [], summary: { ...base.summary, exitCode: 0, findings: 0, gating: 0, new: 0, baseline: 0, suppressed: 0 } };
}

/** exit 3: nothing gates; one page pass skipped for time, 2 flows that need a model, 1 flow that passed on a retry */
function incomplete(): Report {
  const base = failing();
  return {
    ...base,
    findings: [],
    pages: [...base.pages, pagePass('/late', 0, { skipped: 'time' })],
    summary: { ...base.summary, exitCode: 3, findings: 0, gating: 0, new: 0, baseline: 0, suppressed: 0, flows: { ...base.summary.flows, needModel: 2, flaky: 1 } },
  };
}

/** the lines of the box itself: from its top edge to its bottom edge */
function boxOf(lines: string[]): string[] {
  const end = lines.findIndex((l) => l.startsWith('╰') || l.startsWith('+-'));
  return lines.slice(0, end + 1);
}
const contentOf = (line: string): string => line.slice(2, -2).trimEnd();
const rows = (lines: string[]): string[] => boxOf(lines).slice(1, -1).map(contentOf);

describe('renderSummaryBox', () => {
  it('a failing run: verdict, counts, the first three fixes, the slowest pages, the commit and the report path', () => {
    expect(renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, STYLE_60)).toEqual([
      '╭──────────────────────────────────────────────────────────╮',
      '│ FAIL  exit 1                                             │',
      '│ Gate: 3 of 3 pages checked, 1 user journey,              │',
      '│   judge on (advisory)                                    │',
      '│ 3 routes at 1 screen size = 3 checks                     │',
      '│   plus 1 user journey (1 failed)                         │',
      '│ Must fix 4   Should fix 2   1 suppressed, 1 baseline     │',
      '│ Fix first                                                │',
      '│   1. [high] overflow /shop@375: Text is clipped          │',
      '│   2. [high] failed-requests /pay@375: Request failed     │',
      '│   3. [critical] a11y /cart@375,1280: Missing alt text    │',
      '│   … and 1 more finding                                   │',
      '│ Slowest pages                                            │',
      '│   /cart@375  2.4s                                        │',
      '│   /shop@375  1.2s                                        │',
      '│   /pay@375  0.9s                                         │',
      '│ commit a1b2c3d on main  dirty: 3 files not committed     │',
      '│ app 2.4.1 (package.json)                                 │',
      '│ 2 warnings (see the report, or use --verbose)            │',
      '│ open /r/report.html                                      │',
      '╰──────────────────────────────────────────────────────────╯',
      'report: /r/report.html',
    ]);
  });

  it('says how strong the gate was in as many rows as it needs, before the screen-size visits, and cuts none of it', () => {
    const base = failing();
    const report: Report = { ...base, run: { ...base.run, mode: 'crawl', asked: { specs: [], more: 0 } }, summary: { ...base.summary, draftFailures: { specs: 1, findings: 12, journeys: 0 } } };

    const said = rows(renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60));
    const gate = said.slice(1, said.findIndex((row) => row.startsWith('3 routes')));

    expect(gate).toEqual([
      'Gate: 3 of 3 pages checked,',
      '  no specs (only the built-in checks gate),',
      '  1 user journey, judge on (advisory),',
      '  draft specs would fail the run (12 findings)',
    ]);
  });

  it('keeps the lists as long as the design says', () => {
    expect([SUMMARY_FIXES, SUMMARY_SLOWEST]).toEqual([3, 3]);
  });

  describe('the verdict line', () => {
    it('a passing run says PASS exit 0, has no Fix first block and says Must fix 0', () => {
      const lines = renderSummaryBox({ report: passing(), reportPath: '/r/report.html' }, STYLE_60);

      expect(rows(lines)[0]).toBe('PASS  exit 0');
      expect(rows(lines)).toContain('Must fix 0   Should fix 0   0 suppressed, 0 baseline');
      expect(rows(lines)).not.toContain('Fix first');
      // control: the failing run lists its fixes
      expect(rows(renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, STYLE_60))).toContain('Fix first');
    });

    it('an incomplete run says INCOMPLETE exit 3', () => {
      expect(rows(renderSummaryBox({ report: incomplete(), reportPath: '/r/report.html' }, STYLE_60))[0]).toBe('INCOMPLETE  exit 3');
    });

    it('colours the word: bold red for FAIL, bold green for PASS, bold yellow for INCOMPLETE', () => {
      const first = (report: Report): string => renderSummaryBox({ report, reportPath: '/r/report.html' }, RICH_STYLE_60)[1] as string;

      expect(first(failing())).toContain('\u001b[1m\u001b[31mFAIL\u001b[39m\u001b[22m');
      expect(first(passing())).toContain('\u001b[1m\u001b[32mPASS\u001b[39m\u001b[22m');
      expect(first(incomplete())).toContain('\u001b[1m\u001b[33mINCOMPLETE\u001b[39m\u001b[22m');
    });

    it('colours Must fix red and Should fix yellow only when above 0', () => {
      const counts = (report: Report): string => renderSummaryBox({ report, reportPath: '/r/report.html' }, RICH_STYLE_60).find((line) => line.includes('Must fix')) as string;

      expect(counts(failing())).toContain('Must fix \u001b[31m4\u001b[39m   Should fix \u001b[33m2\u001b[39m');
      expect(counts(passing())).toContain('Must fix 0   Should fix 0');
    });
  });

  describe('why a run is incomplete', () => {
    it('keeps the INCOMPLETE reasons and the flaky line of the plain summary, word for word', () => {
      const report = incomplete();
      const plain = summary(report, '/r/report.html', {})
        .split('\n')
        .filter((l) => l.startsWith('INCOMPLETE:') || l.endsWith('(flaky)'));

      expect(plain).toEqual([
        'INCOMPLETE: 2 flows need a model or a cached action',
        'INCOMPLETE: 1 page pass skipped for the time budget',
        '1 flow passed only on a retry (flaky)',
      ]);
      expect(rows(renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60)).slice(6, 9)).toEqual(plain);
    });

    it('has no INCOMPLETE line for a run that exited 1 (control: the same pages)', () => {
      const report = { ...incomplete(), summary: { ...incomplete().summary, exitCode: 1 as const } };

      expect(rows(renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60)).filter((r) => r.startsWith('INCOMPLETE:'))).toEqual([]);
    });
  });

  describe('Fix first', () => {
    it.each([
      [3, ['  1. [high] overflow /r1@375: Problem 1', '  2. [high] overflow /r2@375: Problem 2', '  3. [high] overflow /r3@375: Problem 3']],
      [4, ['  1. [high] overflow /r1@375: Problem 1', '  2. [high] overflow /r2@375: Problem 2', '  3. [high] overflow /r3@375: Problem 3', '  … and 1 more finding']],
      [7, ['  1. [high] overflow /r1@375: Problem 1', '  2. [high] overflow /r2@375: Problem 2', '  3. [high] overflow /r3@375: Problem 3', '  … and 4 more findings']],
    ])('lists three fixes and counts the rest: %i gating findings', (n, expected) => {
      const list = rows(renderSummaryBox({ report: withGating(n), reportPath: '/r/report.html' }, STYLE_60));
      const at = list.indexOf('Fix first');

      expect(list.slice(at + 1, at + 1 + expected.length)).toEqual(expected);
      expect(list[at + 1 + expected.length]).toBe('Slowest pages');
    });

    // one word, one number: the page and history count cards, so the box does too, and says what its own list counts
    it('counts cards in Must fix and Should fix, and lists a card once with the number of its other findings', () => {
      const report = withGating(5);
      const one = { ...report, findings: report.findings.map((f) => ({ ...f, groupKey: 'b'.repeat(64) })) };
      const list = rows(renderSummaryBox({ report: one, reportPath: '/r/report.html' }, STYLE_60));

      expect(list).toContain('Must fix 1   Should fix 0   1 suppressed, 1 baseline');
      expect(list).toContain('  1. [high] overflow /r1@375 and 4 more: Problem 1');
      expect(list.filter((r) => /^  2\. |more finding/.test(r))).toEqual([]);
    });

    it('does not list a suppressed finding that gates, and does not count it', () => {
      const report = withGating(2);
      const suppressed = { ...report, findings: [{ ...report.findings[0]!, status: 'suppressed' as const }, report.findings[1]!] };
      const list = rows(renderSummaryBox({ report: suppressed, reportPath: '/r/report.html' }, STYLE_60));

      expect(list).toContain('Must fix 1   Should fix 0   1 suppressed, 1 baseline');
      expect(list.filter((r) => r.startsWith('  1. '))).toEqual(['  1. [high] overflow /r2@375: Problem 2']);
    });

    it('cuts a long message with an ellipsis, inside the box', () => {
      const report = { ...withGating(1), findings: [finding({ message: 'x'.repeat(80) })] };
      const lines = renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60);
      const fix = lines.find((l) => l.includes('1. [high]'))!;

      expect(fix).toBe(`│   1. [high] overflow /shop@375: ${'x'.repeat(23)}… │`);
    });
  });

  describe('Slowest pages', () => {
    it('lists the three page passes with the longest time, not a skipped one nor a flow pass', () => {
      const report = {
        ...failing(),
        pages: [
          pagePass('/a', 500),
          pagePass('/b', 3100),
          pagePass('/c', 4000, { skipped: 'time' }),
          pagePass('/d', 2000, { kind: 'flows', specId: 'checkout' }),
          pagePass('/e', 1500, { viewport: 1280 }),
          pagePass('/f', 700),
        ],
      };
      const list = rows(renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60));
      const at = list.indexOf('Slowest pages');

      expect(list.slice(at, at + 4)).toEqual(['Slowest pages', '  /b@375  3.1s', '  /e@1280  1.5s', '  /f@375  0.7s']);
    });

    it('has no block when no page pass ran', () => {
      const report = { ...failing(), pages: [pagePass('/c', 0, { skipped: 'time' }), pagePass('/d', 2000, { kind: 'flows', specId: 'checkout' })] };

      expect(rows(renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60))).not.toContain('Slowest pages');
    });
  });

  describe('the commit and the app', () => {
    const withRun = (run: Partial<Report['run']>): Report => ({ ...failing(), run: { ...failing().run, ...run } });
    const at = (report: Report): string[] => rows(renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60)).filter((r) => r.startsWith('commit ') || r.startsWith('app '));
    const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

    it.each([
      ['a dirty tree', { commit: sha, branch: 'main', dirty: true, changedFiles: 3 }, 'commit a1b2c3d on main  dirty: 3 files not committed'],
      ['one file', { commit: sha, branch: 'main', dirty: true, changedFiles: 1 }, 'commit a1b2c3d on main  dirty: 1 file not committed'],
      ['a dirty tree with no count', { commit: sha, branch: 'main', dirty: true, changedFiles: null }, 'commit a1b2c3d on main  dirty'],
      ['a clean tree', { commit: sha, branch: 'main', dirty: false, changedFiles: 0 }, 'commit a1b2c3d on main'],
      ['a dirty state that was not read', { commit: sha, branch: 'main', dirty: null, changedFiles: null }, 'commit a1b2c3d on main  uncommitted changes not checked'],
      ['a detached HEAD', { commit: sha, branch: null, dirty: false, changedFiles: 0 }, 'commit a1b2c3d (detached)'],
    ])('says the commit for %s', (_name, git, expected) => {
      expect(at(withRun({ git }))[0]).toBe(expected);
    });

    it('colours the dirty part yellow and the not-checked part dim', () => {
      const line = (git: NonNullable<Report['run']['git']>): string =>
        renderSummaryBox({ report: withRun({ git }), reportPath: '/r/report.html' }, RICH_STYLE_60).find((l) => l.includes('commit '))!;

      expect(line({ commit: sha, branch: 'main', dirty: true, changedFiles: 3 })).toContain('\u001b[33m  dirty: 3 files not committed\u001b[39m');
      expect(line({ commit: sha, branch: 'main', dirty: null, changedFiles: null })).toContain('\u001b[2m  uncommitted changes not checked\u001b[22m');
    });

    it('a report from 0.2 with no run.git and no run.app has neither line', () => {
      const { git: _git, app: _app, ...run } = failing().run;
      const report = { ...failing(), run };

      expect(at(report)).toEqual([]);
      // control: the same report with both has both
      expect(at(failing())).toEqual(['commit a1b2c3d on main  dirty: 3 files not committed', 'app 2.4.1 (package.json)']);
    });

    it('a report with run.git null has no commit line', () => {
      expect(at(withRun({ git: null }))).toEqual(['app 2.4.1 (package.json)']);
    });

    it('says where the app version was read', () => {
      expect(at(withRun({ app: { version: '1.0.0', source: 'env' } }))[1]).toBe('app 1.0.0 (SMOKEJUMPER_APP_VERSION)');
    });
  });

  describe('the warnings', () => {
    it('says how many there are and where to read them, and prints none after the box', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, STYLE_60);

      expect(rows(lines)).toContain('2 warnings (see the report, or use --verbose)');
      expect(lines.slice(boxOf(lines).length)).toEqual(['report: /r/report.html']);
    });

    it('says "1 warning" for one, and nothing for none', () => {
      const one = { ...failing(), warnings: ['only'] };
      const none = { ...failing(), warnings: [] };

      expect(rows(renderSummaryBox({ report: one, reportPath: '/r/report.html' }, STYLE_60))).toContain('1 warning (see the report, or use --verbose)');
      expect(rows(renderSummaryBox({ report: none, reportPath: '/r/report.html' }, STYLE_60)).filter((r) => /warning/.test(r))).toEqual([]);
    });

    it('with verbose lists each warning, dim, after the box and before the report line', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', verbose: true }, RICH_STYLE_60);
      const after = lines.slice(boxOf(lines).length);

      expect(after).toEqual(['\u001b[2m  first warning\u001b[22m', '\u001b[2m  second warning\u001b[22m', 'report: /r/report.html']);
      // the box no longer sends the reader to --verbose
      expect(rows(renderSummaryBox({ report: failing(), reportPath: '/r/report.html', verbose: true }, STYLE_60))).toContain('2 warnings (listed below)');
    });
  });

  describe('a skipped step (D437)', () => {
    it('is named in the box with why it was not run', () => {
      const report: Report = {
        ...failing(),
        flows: [
          {
            specId: 's', route: '/cart', flowId: 'f', viewport: 1440, status: 'skipped-no-model', attempts: 1, modelCalls: 0, durationMs: 1,
            steps: [{ index: 0, text: 'Click go', status: 'skipped-no-model', reason: 'gone' }],
          },
        ],
      };

      expect(rows(renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60))).toContain('skipped step: /cart f, step 1 "Click go": gone');
    });
  });

  describe('compare and next', () => {
    const COMPARE = { reason: 'see what changed', command: 'npx smokejumper compare' };
    const PLAN = { reason: 'draft specs', command: 'npx smokejumper plan --all' };
    const given = { compare: '2 new, 1 fixed since 20261219-221500-a1b2', next: [COMPARE, { reason: 'read the drafts, then approve them', command: null }] };

    it('puts compare: and a Next section inside the box, before the open and copy lines, and only shareable copy: and report: after the box', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', shareablePath: '/r/share.html', ...given }, STYLE_60);

      expect(rows(lines).slice(-7)).toEqual([
        '2 warnings (see the report, or use --verbose)',
        'compare: 2 new, 1 fixed since 20261219-221500-a1b2',
        'Next',
        '  see what changed: npx smokejumper compare',
        '  read the drafts, then approve them',
        'open /r/report.html',
        'copy /r/share.html',
      ]);
      expect(lines.slice(boxOf(lines).length)).toEqual([NOTE, 'shareable copy: /r/share.html', 'report: /r/report.html']);
    });

    it('with verbose the warnings come after the box, and report: stays last', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', verbose: true, ...given }, STYLE_60);

      expect(lines.slice(boxOf(lines).length)).toEqual(['  first warning', '  second warning', 'report: /r/report.html']);
      expect(rows(lines)).toContain('  see what changed: npx smokejumper compare');
    });

    it('puts a hint on one line when reason and command fit, else the reason and then the command, indented', () => {
      const long = { reason: 'the report has the fix for each of the 4 findings', command: 'npx smokejumper report' };
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', next: [COMPARE, long] }, STYLE_60);

      expect(rows(lines).slice(-5)).toEqual([
        'Next',
        '  see what changed: npx smokejumper compare',
        '  the report has the fix for each of the 4 findings',
        '    npx smokejumper report',
        'open /r/report.html',
      ]);
    });

    it('leaves a hint out whole when its command does not fit the box even alone, and prints no Next header when none fit (a cut command is worse than none)', () => {
      const wide = { reason: 'plan it', command: `npx smokejumper plan ${'a'.repeat(60)}` };
      const only = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', next: [wide] }, STYLE_60);
      const both = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', next: [wide, PLAN] }, STYLE_60);

      expect(only.join('\n')).not.toContain('Next');
      expect(only.join('\n')).not.toContain('aaaa');
      expect(rows(both).slice(-3)).toEqual(['Next', '  draft specs: npx smokejumper plan --all', 'open /r/report.html']);
      expect(both.join('\n')).not.toContain('aaaa');
    });

    it('cuts a reason that has no command to the box, with an ellipsis', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', next: [{ reason: 'x'.repeat(120), command: null }] }, STYLE_60);

      expect(lines.filter((l) => l.includes('xxxx'))).toEqual([`│   ${'x'.repeat(53)}… │`]);
      expect(lines.every((l) => visibleWidth(l) <= 60)).toBe(true);
    });

    describe('with the height of the terminal', () => {
      const hints = [COMPARE, PLAN];
      const base = renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, STYLE_60);
      const at = (terminalRows: number | undefined): string[] =>
        renderSummaryBox({ report: failing(), reportPath: '/r/report.html', next: hints, ...(terminalRows === undefined ? {} : { rows: terminalRows }) }, STYLE_60);

      it('takes every hint when the terminal does not say its height, and the lines of a box without hints stay as they were (control)', () => {
        expect(at(undefined).length).toBe(base.length + 3);
        expect(base.join('\n')).not.toContain('Next');
      });

      it('takes only the hints that fit and keeps one row free for the prompt', () => {
        // the box is base.length rows; the header and one hint need two more, the second hint one more
        expect(at(base.length + 1).join('\n')).not.toContain('Next');
        expect(at(base.length + 2).join('\n')).not.toContain('Next');
        expect(at(base.length + 3).filter((l) => l.includes('Next') || l.includes('compare') || l.includes('plan'))).toHaveLength(2);
        expect(at(base.length + 4)).toHaveLength(base.length + 3);
      });

      it.each([base.length - 3, base.length, base.length + 1, base.length + 2, base.length + 3, base.length + 4, base.length + 8])(
        'never costs the verdict or the report path: with %i rows the output starts with the box top and ends with report:, and the hints add nothing that does not fit',
        (terminalRows) => {
          const lines = at(terminalRows);
          expect(lines[0]).toBe(base[0]);
          expect(lines.at(-1)).toBe('report: /r/report.html');
          expect(lines.some((l) => l.startsWith('│ FAIL'))).toBe(true);
          expect(lines.some((l) => l.startsWith('│ open /r/report.html'))).toBe(true);
          // a terminal too short for the box already is not made worse: no hint is added to it
          if (terminalRows < base.length + 3) expect(lines.length).toBe(base.length);
        },
      );
    });

    it('breaks a compare: line that does not fit at its "; ", so what was checked less is never cut off', () => {
      const compare = '0 new, 0 fixed, 2 still there since 20261219-221500-a1b2; checked less: 1 route, 1 expectation; judged more softly: 1 budget; not checked: 3 problems that failed then';
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', compare }, styleFor(PLAIN_UNICODE, () => 100));
      const at = rows(lines).findIndex((l) => l.startsWith('compare: '));
      expect(rows(lines).slice(at, at + 2)).toEqual([
        'compare: 0 new, 0 fixed, 2 still there since 20261219-221500-a1b2;',
        '  checked less: 1 route, 1 expectation; judged more softly: 1 budget;',
      ]);
      expect(rows(lines)[at + 2]).toBe('  not checked: 3 problems that failed then');
    });

    it('adds no line without them, and cuts a long compare: to the box (control)', () => {
      const without = renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, STYLE_60);
      const long = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', compare: 'x'.repeat(120) }, STYLE_60);

      expect(without.join('\n')).not.toContain('compare:');
      expect(long.filter((l) => l.includes('compare:'))).toHaveLength(1);
      expect(long.every((l) => visibleWidth(l) <= 60)).toBe(true);
    });

    it('prints each as one plain line', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', compare: 'a\u001b[31m\nb', next: [{ reason: 'c\n::error::x', command: null }] }, STYLE_60);

      expect(rows(lines)).toContain('compare: a [31m b');
      expect(rows(lines)).toContain('  c ::error::x');
      for (const line of lines) expect(line.startsWith('::')).toBe(false);
    });
  });

  describe('the report path', () => {
    it('the last line is always the literal report line, also with a shareable copy before it', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', shareablePath: '/r/share.html' }, STYLE_60);

      expect(lines.slice(-3)).toEqual([NOTE, 'shareable copy: /r/share.html', 'report: /r/report.html']);
      expect(rows(lines).slice(-2)).toEqual(['open /r/report.html', 'copy /r/share.html']);
    });

    describe('what the copy shows (S5)', () => {
      const SIGNED_IN = 'warning: this run was signed in, so the copy shows what the signed-in session saw: names, e-mail addresses, orders. Send it only to someone who may see that account.';
      const at = (columns: number, report: Report = failing()): string[] =>
        renderSummaryBox({ report, reportPath: LONG_PATH, shareablePath: `${LONG_PATH}.copy` }, styleFor(PLAIN_UNICODE, () => columns + 1));

      it.each([80, 100])('says it whole, after the box and before the path, on a terminal of %i columns, and the box keeps its width', (columns) => {
        const lines = at(columns);

        expect(lines.slice(boxOf(lines).length)).toEqual([NOTE, `shareable copy: ${LONG_PATH}.copy`, `report: ${LONG_PATH}`]);
        expect(boxOf(lines).every((l) => visibleWidth(l) === Math.min(columns, 100))).toBe(true);
        expect(boxOf(lines).join('\n')).not.toContain('screens of your app'); // it is not a cut row of the box
      });

      it('says that the copy shows what a signed-in session saw, for a run that was signed in, without a cut', () => {
        const base = failing();
        const lines = at(80, { ...base, run: { ...base.run, httpAccess: true } });

        expect(lines.slice(boxOf(lines).length)).toEqual([SIGNED_IN, `shareable copy: ${LONG_PATH}.copy`, `report: ${LONG_PATH}`]);
        expect(lines.slice(boxOf(lines).length).join('\n')).not.toContain('…');
      });

      it('says nothing without a shareable copy (control)', () => {
        const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, STYLE_60);

        expect(lines.join('\n')).not.toContain('screens of your app');
      });

      it('counts the rows of the note, which wraps on a narrow terminal, so that the next steps never push the verdict off the screen', () => {
        const hints = [{ reason: 'see what changed', command: 'npx smokejumper compare' }];
        const given = { report: failing(), reportPath: '/r/report.html', shareablePath: '/r/share.html' };
        const lines = renderSummaryBox(given, STYLE_60).length;
        const noteRows = Math.ceil(NOTE.length / 60); // the terminal is 61 columns wide: the note takes this many rows
        expect(noteRows).toBeGreaterThan(1); // control: it does wrap here
        // the output with the header and one hint is `lines + 2` lines, `noteRows - 1` rows more for the wrap, and one row stays free for the prompt
        const enough = lines + 2 + (noteRows - 1) + 1;

        expect(renderSummaryBox({ ...given, next: hints, rows: enough }, STYLE_60).join('\n')).toContain('Next');
        expect(renderSummaryBox({ ...given, next: hints, rows: enough - 1 }, STYLE_60).join('\n')).not.toContain('Next');
      });
    });

    it('has no copy line and no shareable line without a shareable copy', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, STYLE_60);

      expect(lines.join('\n')).not.toContain('copy');
    });

    it('with links and colour on, the last line still holds no escape, and the open line of the box is an OSC 8 link to the whole path', () => {
      const lines = renderSummaryBox({ report: failing(), reportPath: LONG_PATH, shareablePath: `${LONG_PATH}.copy` }, RICH_STYLE_60);
      const open = lines.find((l) => l.includes('open '))!;
      const copy = lines.find((l) => l.includes('copy '))!;

      expect(lines.at(-1)).toBe(`report: ${LONG_PATH}`);
      expect(lines.at(-2)).toBe(`shareable copy: ${LONG_PATH}.copy`);
      expect(lines.at(-3)).toBe(NOTE);
      expect(open).toContain(`\u001b]8;;${pathToFileURL(LONG_PATH).href}\u001b\\`);
      expect(copy).toContain(`\u001b]8;;${pathToFileURL(`${LONG_PATH}.copy`).href}\u001b\\`);
      // the text shown is cut to the box, the target is not
      expect(visibleWidth(open)).toBe(60);
      expect(open).toContain('…\u001b]8;;\u001b\\');
    });

    it('with links off, the open line is the path alone', () => {
      expect(rows(renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, STYLE_60)).at(-1)).toBe('open /r/report.html');
    });
  });

  describe('text from the report', () => {
    it('a route and a message with an escape or a line break stay inside one box line', () => {
      const report = {
        ...withGating(1),
        findings: [finding({ route: '/x\u001b[31m\nevil', message: 'a\nb\u001b[2J', source: 'overflow' })],
        warnings: ['w\nx'],
      };
      const lines = renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60);

      expect(lines.some((l) => l.includes('\u001b'))).toBe(false);
      expect(rows(lines)).toContain('  1. [high] overflow /x [31m evil@375: a b [2J');
      // the edge is where it belongs on every line of the box, and no line is broken in two
      expect(boxOf(lines).map((l) => [l.at(0), l.at(-1), visibleWidth(l)])).toEqual(
        boxOf(lines).map((_, i, all) => (i === 0 ? ['╭', '╮', 60] : i === all.length - 1 ? ['╰', '╯', 60] : [EDGE, EDGE, 60])),
      );
    });

    it('a branch with an escape is one plain word', () => {
      const git = { commit: 'a'.repeat(40), branch: 'x\n::error::pwned\u009b31m', dirty: false, changedFiles: 0 };
      const report = { ...failing(), run: { ...failing().run, git } };
      const lines = renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60);

      expect(rows(lines)).toContain('commit aaaaaaa on x ::error::pwned 31m');
    });
  });

  describe('width', () => {
    it('no box line is wider than the box when the terminal has 40 columns', () => {
      const style = styleFor(PLAIN_UNICODE, () => 40);
      const lines = boxOf(renderSummaryBox({ report: failing(), reportPath: LONG_PATH, shareablePath: `${LONG_PATH}.copy` }, style));

      expect(lines.map((l) => visibleWidth(l))).toEqual(lines.map(() => 39));
    });

    it('is never wider than 100 columns, however wide the terminal is', () => {
      const style = styleFor(PLAIN_UNICODE, () => 200);
      const lines = boxOf(renderSummaryBox({ report: failing(), reportPath: LONG_PATH }, style));

      expect(lines.map((l) => visibleWidth(l))).toEqual(lines.map(() => 100));
    });

    it('is the width of the terminal when that is less than 100', () => {
      const style = styleFor(PLAIN_UNICODE, () => 90);
      const lines = boxOf(renderSummaryBox({ report: failing(), reportPath: '/r/report.html' }, style));

      expect(lines.map((l) => visibleWidth(l))).toEqual(lines.map(() => 89));
    });

    it('with colour and links on, every box line still takes the width of the box', () => {
      const lines = boxOf(renderSummaryBox({ report: failing(), reportPath: LONG_PATH }, RICH_STYLE_60));

      expect(lines.map((l) => visibleWidth(l))).toEqual(lines.map(() => 60));
    });

    it('a wide character in a message does not push the edge out', () => {
      const report = { ...withGating(1), findings: [finding({ message: '日本語のメッセージが長いので切られます日本語のメッセージが長いので切られます' })] };
      const lines = boxOf(renderSummaryBox({ report, reportPath: '/r/report.html' }, STYLE_60));

      expect(lines.map((l) => visibleWidth(l))).toEqual(lines.map(() => 60));
    });
  });

  it('draws ASCII edges and three dots when the terminal has no unicode', () => {
    const style = styleFor(ASCII_MODE, () => 61);
    const report = { ...withGating(1), findings: [finding({ message: 'x'.repeat(80) })] };
    const lines = renderSummaryBox({ report, reportPath: '/r/report.html' }, style);

    expect(lines[0]).toBe(`+${'-'.repeat(58)}+`);
    expect(lines[1]).toBe(`| FAIL  exit 1${' '.repeat(44)} |`);
    expect(lines.find((l) => l.includes('1. [high]'))).toBe(`|   1. [high] overflow /shop@375: ${'x'.repeat(21)}... |`);
    expect(boxOf(lines).at(-1)).toBe(`+${'-'.repeat(58)}+`);
  });

  // final review (cli F1): the "and N more" line kept a Unicode ellipsis in an ASCII box, and the test above has one finding only
  it('the line for fixes that are not listed uses three dots, not an ellipsis, when the terminal has no unicode', () => {
    const style = styleFor(ASCII_MODE, () => 61);
    const lines = renderSummaryBox({ report: withGating(SUMMARY_FIXES + 2), reportPath: '/r/report.html' }, style);
    const more = lines.find((l) => l.includes('and 2 more'));

    expect(more).toBe(`|   ... and 2 more findings${' '.repeat(31)} |`);
    expect(lines.join('\n')).not.toContain('…');
  });

  it('the same line keeps the ellipsis on a unicode terminal (control)', () => {
    const lines = renderSummaryBox({ report: withGating(SUMMARY_FIXES + 2), reportPath: '/r/report.html' }, STYLE_60);

    expect(lines.find((l) => l.includes('and 2 more'))).toContain('  … and 2 more findings');
  });

  // final review (cli F2): the plain layout prints the shareable path through plainLine; the box printed the raw bytes below its edge
  it('the shareable line below the box has no control character of the path in it, as the plain layout has none', () => {
    const lines = renderSummaryBox({ report: failing(), reportPath: '/r/report.html', shareablePath: '/r/\u001b[31msh\nare.html' }, STYLE_60);
    const line = lines.find((l) => l.startsWith('shareable copy: '));

    expect(line).toBeDefined();
    expect(line).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(line).toBe(`shareable copy: ${plainLine('/r/\u001b[31msh\nare.html')}`);
  });
});
