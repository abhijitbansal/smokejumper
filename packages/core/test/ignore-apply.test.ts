import { matchTexts, REGEX_BUDGET_MS, type IgnoreRule } from '@smokejumper/spec';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildReport, entryText, type IgnoreEntry, type Report, type RunOutcome } from '../src/index';
import { meta, outcome, raw, spec, type Raw } from './report-builder-helpers';

/** What the config's `ignore` and `smokejumper/ignore.json` do to the findings of a report (D413). */
const console_ = (over: Partial<Raw> = {}): Raw => raw({ checkId: 'console', target: 'console:boom', message: 'TypeError: boom at x', ...over });

const reportOf = (findings: Raw[], ignore: { rules?: IgnoreRule[]; entries?: IgnoreEntry[] } = {}, baseline: Report['findings'] = []) => {
  const unused: string[] = [];
  const known = baseline.length > 0 ? { version: 1 as const, createdAt: '2026-12-01T00:00:00.000Z', entries: baseline.map((f) => ({ fingerprint: f.fingerprint, source: f.source, route: f.route, message: f.message })) } : null;
  const report = buildReport(outcome(findings), meta, {
    baseline: known,
    specs: [spec('a', 'approved')],
    ignore: { rules: ignore.rules ?? [], entries: ignore.entries ?? [], onUnused: (names) => unused.push(...names) },
  });
  return { report, unused };
};

/** The entry `smokejumper ignore` writes of a finding. */
const entryOf = (f: Report['findings'][number], scope: 'page' | 'everywhere' = 'page'): IgnoreEntry => ({
  id: f.id, scope, key: scope === 'page' ? f.fingerprint : (f.groupKey as string), check: f.source, ...(typeof f.details?.ruleId === 'string' ? { rule: f.details.ruleId } : {}), route: f.route, message: f.message, reason: 'known', addedAt: '2026-12-21T09:00:00.000Z',
});
const first = (findings: Raw[]) => reportOf(findings).report.findings[0] as Report['findings'][number];

describe('an entry of the ignore file', () => {
  it('gates without it (positive control)', () => {
    const { report } = reportOf([console_()]);
    expect([report.findings[0]?.status, report.findings[0]?.gating, report.summary.exitCode]).toEqual(['new', true, 1]);
  });

  it('suppresses the finding it names, and the exit code follows', () => {
    const f = first([console_()]);
    const { report, unused } = reportOf([console_()], { entries: [entryOf(f)] });
    expect(report.findings[0]).toMatchObject({ status: 'suppressed', gating: false, suppression: { pattern: f.id, reason: 'known', by: 'file' } });
    expect([report.summary.exitCode, unused, report.warnings]).toEqual([0, [], []]);
  });

  it('of one page leaves the same defect of another route', () => {
    const f = first([console_()]);
    const { report } = reportOf([console_(), console_({ route: '/b' })], { entries: [entryOf(f)] });
    expect(report.findings.map((x) => [x.route, x.status])).toEqual([['/b', 'new'], ['/a', 'suppressed']]);
  });

  it('of everywhere takes every route of the defect', () => {
    const f = first([console_()]);
    const { report } = reportOf([console_(), console_({ route: '/b' })], { entries: [entryOf(f, 'everywhere')] });
    expect(report.findings.map((x) => x.status)).toEqual(['suppressed', 'suppressed']);
  });

  it('wins over the baseline', () => {
    const f = first([console_()]);
    const { report } = reportOf([console_()], { entries: [entryOf(f)] }, [f]);
    expect(report.findings[0]?.status).toBe('suppressed');
  });

  it('loses to the suppression of a spec file', () => {
    const own = { pattern: 'boom', reason: 'the spec says so' };
    const f = first([console_()]);
    const { report, unused } = reportOf([console_({ suppressedBy: own, gating: false })], { entries: [entryOf(f)] });
    expect(report.findings[0]?.suppression).toEqual(own);
    expect(unused).toEqual([]);
  });

  it('is named as unused when it matches nothing', () => {
    const f = first([console_()]);
    const { unused } = reportOf([console_({ route: '/b' })], { entries: [entryOf(f)] });
    expect(unused).toEqual([`smokejumper/ignore.json entry ${f.id}`]);
  });
});

describe('an entry whose words are not those of the finding it names', () => {
  const made = (over: Partial<IgnoreEntry>, scope: 'page' | 'everywhere' = 'page') => ({ ...entryOf(first([console_()]), scope), ...over });
  const refusedWith = (id: string) => `ignore: smokejumper/ignore.json entry ${id} was not applied: the check or route it says is not that of the finding it names; ignore the finding again`;

  it.each([
    ['another check', made({ check: 'a11y' })],
    ['another route, on one page', made({ route: '/harmless' })],
    ['no route, on one page', made({ route: undefined })],
    ['another check, everywhere', made({ check: 'a11y' }, 'everywhere')],
  ])('does not apply with %s, and says so', (_name, entry) => {
    const { report, unused } = reportOf([console_()], { entries: [entry] });
    expect([report.findings[0]?.status, report.findings[0]?.gating]).toEqual(['new', true]);
    expect(report.warnings).toEqual([refusedWith(entry.id)]);
    expect(unused).toEqual([]);
  });

  it.each([
    ['another rule, on one page', made({ rule: 'color-contrast' })],
    ['another rule, everywhere', made({ rule: 'color-contrast' }, 'everywhere')],
  ])('does not apply with %s, and says so', (_name, entry) => {
    const { report } = reportOf([console_()], { entries: [entry] });
    expect([report.findings[0]?.status, report.findings[0]?.gating]).toEqual(['new', true]);
    expect(report.warnings).toEqual([refusedWith(entry.id)]);
  });

  it.each(['page', 'everywhere'] as const)('does not apply, with %s scope, when it names no rule and the finding has one', (scope) => {
    const withRule = console_({ details: { ruleId: 'uncaught' } });
    const entry = { ...entryOf(first([withRule]), scope), rule: undefined };
    const { report } = reportOf([withRule], { entries: [entry] });
    expect(report.findings[0]?.status).toBe('new');
    expect(report.warnings).toEqual([refusedWith(entry.id)]);
  });

  it.each(['page', 'everywhere'] as const)('applies, with %s scope, when its rule is the finding\'s', (scope) => {
    const withRule = console_({ details: { ruleId: 'uncaught' } });
    const entry = { ...entryOf(first([withRule]), scope), rule: 'uncaught' };
    const { report } = reportOf([withRule], { entries: [entry] });
    expect([report.findings[0]?.status, report.warnings]).toEqual(['suppressed', []]);
  });

  it('applies when the message of the finding is not that of the entry: a message can change from run to run', () => {
    const entry = made({ message: 'TypeError: another wording' });
    expect(reportOf([console_()], { entries: [entry] }).report.findings[0]?.status).toBe('suppressed');
  });

  it('applies to a route over 10,000 characters, which the report holds cut', () => {
    const route = `/long/${'r'.repeat(10_500)}`;
    const reported = first([console_({ route })]);
    expect(reported.route.length).toBeLessThan(route.length);
    const { report } = reportOf([console_({ route })], { entries: [entryOf(reported)] });
    expect([report.findings[0]?.status, report.warnings]).toEqual(['suppressed', []]);
  });

  it('applies to a route with a control or bidi character, as an earlier version stored it', () => {
    const route = '/a\u202eb';
    const entry = { ...entryOf(first([console_({ route })])), route };
    const { report } = reportOf([console_({ route })], { entries: [entry] });
    expect([report.findings[0]?.status, report.warnings]).toEqual(['suppressed', []]);
  });

  it('applies everywhere whatever route it was made on', () => {
    const { report } = reportOf([console_({ route: '/b' })], { entries: [made({}, 'everywhere')] });
    expect(report.findings[0]?.status).toBe('suppressed');
  });

  it('applies to a route that the file holds redacted and cut', () => {
    const route = `/reset?token=abcdefgh12345678/${'r'.repeat(2100)}`;
    const f = first([console_({ route })]);
    const entry = { ...entryOf(f), route: entryText(f.route, 2000) };
    expect(entry.route).toContain('token=REDACTED');
    expect(reportOf([console_({ route })], { entries: [entry] }).report.findings[0]?.status).toBe('suppressed');
  });
});

describe('a text of an ignore that holds a secret the run knows', () => {
  const scrub = (text: string): string => text.replaceAll('hunter2-value', 'REDACTED');
  const run = (ignore: { rules?: IgnoreRule[]; entries?: IgnoreEntry[] }, findings: Raw[]) => {
    const unused: string[] = [];
    const report = buildReport(outcome(findings), meta, {
      baseline: null,
      specs: [spec('a', 'approved')],
      ignore: { rules: ignore.rules ?? [], entries: ignore.entries ?? [], scrub, onUnused: (names) => unused.push(...names) },
    });
    return { report, unused };
  };

  it('is taken out of the reason and the pattern of the report, and the rule still matches what the page said', () => {
    const { report } = run({ rules: [{ check: 'console', match: 'hunter2-value', reason: 'sends hunter2-value' }] }, [console_({ message: 'boom hunter2-value' })]);
    expect(report.findings[0]?.status).toBe('suppressed');
    expect(report.findings[0]?.suppression).toEqual({ pattern: 'check=console match=REDACTED', reason: 'sends REDACTED', by: 'config' });
  });

  it('is taken out of the reason of an entry of the file', () => {
    const entry = { ...entryOf(first([console_()])), reason: 'hunter2-value' };
    expect(run({ entries: [entry] }, [console_()]).report.findings[0]?.suppression?.reason).toBe('REDACTED');
  });

  it('is taken out of what says that a rule matched nothing', () => {
    expect(run({ rules: [{ check: 'console', match: 'hunter2-value', reason: 'x' }] }, [console_()]).unused).toEqual(['config ignore[0] (check=console match=REDACTED)']);
  });
});

describe('two raw findings of one target of which a spec suppresses one', () => {
  const own = { pattern: '404', reason: 'known' };
  const accepted = () => console_({ message: 'code 404', suppressedBy: own, gating: false });
  const open = () => console_({ message: 'code 500' });

  it.each([
    ['the suppressed one comes first', [accepted(), open()]],
    ['the suppressed one comes second', [open(), accepted()]],
  ])('gate and show the unsuppressed text when %s', (_name, findings) => {
    const { report } = reportOf(findings);
    expect(report.findings.map((f) => [f.status, f.gating, f.message])).toEqual([['new', true, 'code 500']]);
  });
});

describe('a rule of the config and a finding with several raw findings folded into it', () => {
  const rule = (over: Partial<IgnoreRule>): IgnoreRule => ({ check: 'console', reason: 'vendor', ...over });
  const at = (url: string, over: Partial<Raw> = {}) => console_({ route: '/p/:id', url: `http://localhost:3100${url}`, ...over });
  const shown = (report: Report) => report.findings.map((f) => [f.status, f.gating, f.message, f.url]);
  const sorted = (a: Raw, b: Raw) => [[a, b], [b, a]];

  it.each(sorted(at('/p/1'), at('/p/2')))('stays when its route covers one address only, and shows the other one', (...findings) => {
    const { report, unused } = reportOf(findings, { rules: [rule({ route: '/p/1' })] });
    expect(shown(report)).toEqual([['new', true, 'TypeError: boom at x', 'http://localhost:3100/p/2']]);
    expect([report.findings[0]?.urls, unused]).toEqual([['http://localhost:3100/p/1', 'http://localhost:3100/p/2'], []]);
  });

  it.each(sorted(at('/p/1', { message: 'code 404' }), at('/p/1', { message: 'code 500', viewport: 1440 })))(
    'stays when its match covers the text of one screen size only, and shows the other text', (...findings) => {
      const { report, unused } = reportOf(findings, { rules: [rule({ match: 'code 404' })] });
      expect(shown(report)).toEqual([['new', true, 'code 500', 'http://localhost:3100/p/1']]);
      expect([report.findings[0]?.viewports, report.findings[0]?.suppression, report.summary.exitCode, unused]).toEqual([[375, 1440], undefined, 1, []]);
    });

  it.each([
    ['a route glob', rule({ route: '/p/*' })],
    ['a text of both', rule({ match: 'code' })],
    ['route and text of both', rule({ route: '/p/*', match: '/code \\d+/' })],
  ])('is suppressed by %s', (_name, r) => {
    const { report } = reportOf([at('/p/1', { message: 'code 404' }), at('/p/2', { message: 'code 500' })], { rules: [r] });
    expect(report.findings.map((f) => [f.status, f.gating])).toEqual([['suppressed', false]]);
  });

  it('does not add up two rules that cover a part each', () => {
    const findings = [at('/p/1', { message: 'code 404' }), at('/p/2', { message: 'code 500' })];
    const { report, unused } = reportOf(findings, { rules: [rule({ route: '/p/1' }), rule({ route: '/p/2' })] });
    expect(report.findings.map((f) => [f.status, f.gating])).toEqual([['new', true]]);
    expect(unused).toEqual([]);
  });

  it('need not cover what a spec file already suppresses', () => {
    const own = { pattern: '404', reason: 'known' };
    const findings = [at('/p/1', { message: 'code 404', suppressedBy: own, gating: false }), at('/p/1', { message: 'code 500' })];
    const { report } = reportOf(findings, { rules: [rule({ match: 'code 500' })] });
    expect(report.findings.map((f) => [f.status, f.gating, f.message])).toEqual([['suppressed', false, 'code 500']]);
  });

  it('leaves an entry of the ignore file as it was: it names the finding as a whole', () => {
    const findings = [at('/p/1', { message: 'code 404' }), at('/p/2', { message: 'code 500' })];
    const { report } = reportOf(findings, { entries: [entryOf(first(findings))] });
    expect(report.findings.map((f) => f.status)).toEqual(['suppressed']);
  });
});

describe('a finding that a rule covers in part', () => {
  const rule = (match: string): IgnoreRule => ({ check: 'console', match, reason: 'vendor' });
  const own = (over: Partial<Raw> = {}) => console_({ message: 'own code 500', severity: 'high', gating: true, ...over });
  const theirs = (over: Partial<Raw> = {}) => console_({ message: 'vendor code 404', severity: 'medium', gating: false, ...over });
  const shown = (report: Report) => report.findings.map((f) => [f.status, f.gating, f.severity, f.message]);

  it.each([
    ['first', [own(), theirs()]],
    ['last', [theirs(), own()]],
  ])('neither gates nor keeps the severity of the covered text, when the gating one comes %s', (_name, findings) => {
    const { report } = reportOf(findings, { rules: [rule('own code')] });
    expect(shown(report)).toEqual([['new', false, 'medium', 'vendor code 404']]);
    expect([report.summary.gating, report.summary.exitCode]).toEqual([0, 0]);
  });

  it('gates at its own severity when the covered text is the advisory one', () => {
    const { report } = reportOf([own(), theirs({ severity: 'critical' })], { rules: [rule('vendor code')] });
    expect(shown(report)).toEqual([['new', true, 'high', 'own code 500']]);
  });

  it('stays in the baseline, and does not gate', () => {
    const findings = [own(), theirs()];
    const { report } = reportOf(findings, { rules: [rule('vendor code')] }, [first(findings)]);
    expect(shown(report)).toEqual([['baseline', false, 'high', 'own code 500']]);
  });

  it('still gates when the rule that covers the gating text may not ignore it', () => {
    const sideways = (message: string, gating: boolean) => raw({ target: 'page-scroll:html', selector: 'html', message, gating, viewport: gating ? 375 : 1440 });
    const { report } = reportOf([sideways('wide by a lot', true), sideways('wide by a little', false)], {
      rules: [{ check: 'overflow', match: 'by a lot', reason: 'vendor' }],
    });
    expect(report.findings.map((f) => [f.status, f.gating])).toEqual([['new', true]]);
  });
});

describe('a rule of the config', () => {
  const rule =(over: Partial<IgnoreRule>): IgnoreRule => ({ check: 'console', reason: 'vendor', ...over });
  const statusOf = (r: IgnoreRule, over: Partial<Raw> = {}) => reportOf([console_(over)], { rules: [r] }).report.findings[0]?.status;

  it.each([
    ['a text of the message', rule({ match: 'boom at' }), {}, 'suppressed'],
    ['a regular expression', rule({ match: '/typeerror: B\\w+/i' }), {}, 'suppressed'],
    ['another text', rule({ match: 'bang' }), {}, 'new'],
    ['another check', rule({ check: 'a11y', match: 'boom' }), {}, 'new'],
    ['the route', rule({ route: '/a' }), {}, 'suppressed'],
    ['another route', rule({ route: '/b' }), {}, 'new'],
    ['the route of a page behind a hash', rule({ route: '/#/a' }), { route: '/#/a', url: 'http://localhost:3100/#/a' }, 'suppressed'],
    ['the route of the document that a hash page is in', rule({ route: '/' }), { route: '/#/a', url: 'http://localhost:3100/#/a' }, 'new'],
    ['the path of the page', rule({ route: '/a/**' }), { url: 'http://localhost:3100/a/7' }, 'suppressed'],
    ['the selector', rule({ match: '.vendor' }), { selector: 'div.vendor' }, 'suppressed'],
    ['the request', rule({ match: 'GET http://cdn.test/x' }), { request: { method: 'GET', url: 'http://cdn.test/x.js' } }, 'suppressed'],
    ['the rule id', rule({ rule: 'uncaught' }), { details: { ruleId: 'uncaught' } }, 'suppressed'],
    ['the route with another text', rule({ route: '/a', match: 'bang' }), {}, 'new'],
  ])('reads %s', (_name, r, over, status) => {
    expect(statusOf(r, over)).toBe(status);
  });

  it('says where the rule is and why', () => {
    const { report } = reportOf([console_()], { rules: [rule({ route: '/a', match: 'boom' })] });
    expect(report.findings[0]?.suppression).toEqual({ pattern: 'check=console route=/a match=boom', reason: 'vendor', by: 'config' });
  });

  it('matches the text as the report shows it, so no secret is needed to write a rule', () => {
    expect(statusOf(rule({ match: 'token=REDACTED' }), { message: 'failed ?token=abcdefgh12345678' })).toBe('suppressed');
  });

  it('is named as unused when it matches nothing', () => {
    expect(reportOf([console_()], { rules: [rule({ match: 'bang' })] }).unused).toEqual(['config ignore[0] (check=console match=bang)']);
  });
});

describe('a rule of the config with a regular expression that runs over the time limit', () => {
  // a pattern of its own, since a pattern that runs over the limit is switched off for the rest of the process
  const slow = '/(q|q)+r$/';
  const rule = (over: Partial<IgnoreRule>): IgnoreRule => ({ check: 'console', reason: 'vendor', ...over });

  it('says that the time over all texts was spent when that, and not one text, switched the rule off', () => {
    let at = 0;
    matchTexts('/boom( at)?/', ['warm'], () => (at += REGEX_BUDGET_MS)); // the pattern's whole time, by a clock of the test
    const { report } = reportOf([console_()], { rules: [rule({ match: '/boom( at)?/' })] });
    expect([report.findings[0]?.status, report.findings[0]?.gating]).toEqual(['new', true]);
    expect(report.warnings).toEqual(['ignore: config ignore[0] (check=console match=/boom( at)?/) took more than 2000 ms on all its texts together, so it is switched off']);
  });

  it('does not hang: that text counts as not matched, one warning names the rule, and the other rules still apply', () => {
    const findings = [console_({ message: `${'q'.repeat(45)}!`, target: 'console:a' }), console_({ message: 'TypeError: boom at x', target: 'console:b' })];
    const { report } = reportOf(findings, { rules: [rule({ match: slow }), rule({ match: 'boom at' })] });
    expect(Object.fromEntries(report.findings.map((f) => [f.message.slice(0, 5), f.status]))).toEqual({ TypeE: 'suppressed', qqqqq: 'new' });
    expect(report.warnings).toEqual(['ignore: config ignore[0] (check=console match=/(q|q)+r$/) took more than 250 ms on a text, so it is switched off']);
  });

  it('ignores nothing once it is switched off, whatever was matched before the slow text, in either order', () => {
    const quick = console_({ message: 'xxxr', target: 'console:a' });
    const slowText = console_({ message: `${'x'.repeat(45)}!`, target: 'console:b' });
    for (const [match, findings] of [['/(x|x)+r$/', [quick, slowText]], ['/(x|x)+r$/i', [slowText, quick]]] as const) {
      const { report } = reportOf([...findings], { rules: [rule({ match })] });
      expect(report.findings.map((f) => f.status)).toEqual(['new', 'new']);
      expect(report.warnings).toEqual([expect.stringContaining('so it is switched off')]);
      expect(report.summary.gating).toBe(2);
    }
  });

  it('takes the matches of an earlier rule with the same expression with it', () => {
    const match = '/(z|z)+r$|^early/';
    const findings = [console_({ message: 'early warning', target: 'console:a' }), console_({ message: `${'z'.repeat(45)}!`, target: 'console:b', route: '/b', url: 'http://127.0.0.1:1/b' })];
    const { report, unused } = reportOf(findings, { rules: [rule({ match, route: '/a' }), rule({ match, route: '/b' })] });
    expect(report.findings.map((f) => f.status)).toEqual(['new', 'new']);
    expect(report.warnings).toHaveLength(2);
    // a rule that is off is not out of date
    expect(unused).toEqual([]);
  });

  it('stays off for the next report of the process, and says so again', () => {
    const { report } = reportOf([console_({ message: 'qqr' })], { rules: [rule({ match: slow })] });
    expect(report.findings[0]?.status).toBe('new');
    expect(report.warnings).toEqual(['ignore: config ignore[0] (check=console match=/(q|q)+r$/) took more than 250 ms on a text, so it is switched off']);
  });

  it('reads a long message to its end, as an expression of 0.3 did', () => {
    const message = `${'x'.repeat(3000)} ends here`;
    expect(reportOf([console_({ message })], { rules: [rule({ match: '/ends here$/' })] }).report.findings[0]?.status).toBe('suppressed');
  });
});

describe('what can never be ignored', () => {
  const secret = (ruleId: string) => raw({ checkId: 'security', target: `${ruleId} x`, gating: false, message: 'a secret', details: { ruleId } });
  const sideways = raw({ target: 'page-scroll:html', selector: 'html', message: 'Page scrolls sideways' });

  it('a page finding, whatever a hand-edited file says', () => {
    const broken = raw({ checkId: 'page', target: 'status', message: 'status 500' });
    const f = first([broken]);
    const { report } = reportOf([broken], { entries: [entryOf(f)] });
    expect(report.findings[0]?.status).toBe('new');
    expect(report.warnings).toEqual([`ignore: smokejumper/ignore.json entry ${f.id} was not applied: a page that did not load cannot be ignored; leave it out with exclude`]);
  });

  it.each([
    ['secret-in-url', secret('secret-in-url')],
    ['secret-in-page', secret('secret-in-page')],
    ['a page that scrolls sideways', sideways],
  ])('%s is never ignored everywhere', (_name, finding) => {
    const f = first([finding]);
    const everywhere = reportOf([finding], { entries: [entryOf(f, 'everywhere')] }).report;
    expect(everywhere.findings[0]?.status).toBe('new');
    expect(everywhere.warnings[0]).toContain(`entry ${f.id} was not applied: it may only be ignored on one page`);
    const byRule = reportOf([finding], { rules: [{ check: finding.checkId as 'security', match: f.message, reason: 'x' }] }).report;
    expect(byRule.findings[0]?.status).toBe('new');
    expect(byRule.warnings[0]).toContain('was not applied: it may only be ignored on one page: name the page with route');
  });

  it('but each of them may be ignored on its one page', () => {
    const f = first([sideways]);
    expect(reportOf([sideways], { entries: [entryOf(f)] }).report.findings[0]?.status).toBe('suppressed');
    expect(reportOf([sideways], { rules: [{ check: 'overflow', route: '/a', reason: 'x' }] }).report.findings[0]?.status).toBe('suppressed');
  });
});

describe('the warnings of refused entries', () => {
  it('are ten at most, the rest counted', () => {
    const broken = Array.from({ length: 13 }, (_, i) => raw({ checkId: 'page', target: 'status', route: `/p${i}`, message: 'status 500' }));
    const entries = reportOf(broken).report.findings.map((f) => entryOf(f));
    const { warnings } = reportOf(broken, { entries }).report;
    expect(warnings).toHaveLength(11);
    expect(warnings[10]).toBe('ignore: 3 more entries or rules were not applied');
  });
});

describe('a suppressed finding', () => {
  const findings: fc.Arbitrary<RunOutcome['findings']> = fc.array(
    fc.record({ route: fc.constantFrom('/a', '/b'), message: fc.constantFrom('boom', 'bang') }).map((o) => console_({ ...o, target: `console:${o.message}` })),
    { maxLength: 6 },
  );

  it('never gates and never counts, for any findings and any rule', () => {
    fc.assert(
      fc.property(findings, fc.constantFrom('boom', 'bang', 'nothing'), (raws, match) => {
        const { report } = reportOf(raws, { rules: [{ check: 'console', match, reason: 'r' }] });
        const hit = report.findings.filter((f) => f.message === match);
        expect(hit.every((f) => f.status === 'suppressed' && !f.gating)).toBe(true);
        expect(report.summary.exitCode).toBe(report.findings.some((f) => f.message !== match) ? 1 : 0);
      }),
    );
  });
});
