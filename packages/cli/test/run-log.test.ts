import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding, RunEvent } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { LOG_HEAD, MAX_LOG_TEXT, fromRunEvent, findingEvents, logLine, type LogEvent } from '../src/log/events';
import { MAX_HELD_EVENTS, MAX_LOG_EVENTS, openRunLog, type RunLog } from '../src/log/run-log';
import { richReport } from './report-fixture';

const RUN_ID = '20261219-221500-abcd';
const OWN_ID = '20261219-221501-ef01';
const UID = process.getuid?.();
const POSIX = process.platform !== 'win32';
/** an unprivileged user: a folder of mode 0500 refuses it, root writes anywhere */
const CAN_REFUSE = POSIX && UID !== 0;
const NOW = Date.parse('2026-12-19T12:00:00Z');
const HOUR = 60 * 60 * 1000;

const START: LogEvent = {
  event: 'start', command: 'run', flags: ['--json'], tool: '0.3.0', node: 'v22.0.0',
  os: { platform: 'linux', release: '6.1', arch: 'x64' }, cwd: '/work/app',
};
const PASS_END: LogEvent = {
  event: 'pass-end', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page', outcome: 'ok', findings: 0, ms: 120,
};
const warning = (text: string): LogEvent => ({ event: 'warning', text });

interface Harness {
  dir: string;
  log: RunLog;
  warnings: string[];
  ids: { calls: number };
}

function harness(dir: string, over: { keep?: number; why?: string; dirNull?: boolean; now?: () => number } = {}): Harness {
  const warnings: string[] = [];
  const ids = { calls: 0 };
  const log = openRunLog({
    dir: over.dirNull ? null : dir,
    ...(over.why === undefined ? {} : { why: over.why }),
    newId: () => { ids.calls += 1; return OWN_ID; },
    ...(over.keep === undefined ? {} : { keep: over.keep }),
    now: over.now ?? (() => 1000),
    warn: (line) => warnings.push(line),
    platform: process.platform,
    uid: UID,
  });
  return { dir, log, warnings, ids };
}

/** a log folder that exists, is ours and is private */
async function privateDir(): Promise<string> {
  const root = await makeTempDir('sj-runlog-');
  const dir = join(root, 'logs');
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

const linesOf = (file: string): Array<Record<string, unknown>> =>
  readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);

describe('openRunLog: nothing is touched before adopt or end', () => {
  it('opening a log makes no folder and no file, and calls neither newId nor warn', async () => {
    const root = await makeTempDir('sj-runlog-');
    const dir = join(root, 'not-yet', 'logs');
    const h = harness(dir, { why: undefined });
    h.log.event(START);
    h.log.event(warning('one'));
    h.log.event(PASS_END);
    h.log.addSecrets(['abcdefgh-secret']);
    expect(existsSync(join(root, 'not-yet'))).toBe(false);
    expect(h.ids.calls).toBe(0);
    expect(h.warnings).toEqual([]);
    expect(h.log.path()).toBeNull();
  });

  it('holds events until adopt, then writes them in order to <runId>.jsonl with mode 0600', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(START);
    expect(readdirSync(dir)).toEqual([]);
    h.log.adopt(RUN_ID);
    h.log.event(PASS_END);
    h.log.end(1);
    const file = join(dir, `${RUN_ID}.jsonl`);
    const text = readFileSync(file, 'utf8');
    expect(text.startsWith(LOG_HEAD)).toBe(true);
    expect(linesOf(file).map((l) => l['event'])).toEqual(['start', 'pass-end', 'end']);
    expect(linesOf(file).at(-1)).toMatchObject({ exitCode: 1, passes: 1 });
    if (POSIX) expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(h.log.path()).toBe(file);
    expect(h.ids.calls).toBe(0);
    expect(h.warnings).toEqual([]);
  });

  it('a log that is never adopted is written at end under its own id', async () => {
    const dir = await privateDir();
    const h = harness(dir, { now: () => 5000 });
    h.log.event(START);
    h.log.end(2);
    const file = join(dir, `${OWN_ID}.jsonl`);
    expect(readdirSync(dir)).toEqual([`${OWN_ID}.jsonl`]);
    expect(linesOf(file).map((l) => l['event'])).toEqual(['start', 'end']);
    expect(linesOf(file).at(-1)).toMatchObject({ exitCode: 2, passes: 0, ms: 0 });
    expect(h.ids.calls).toBe(1);
    expect(h.log.path()).toBe(file);
  });

  it('the end line carries the time since the log was opened', async () => {
    const dir = await privateDir();
    let t = 1000;
    const h = harness(dir, { now: () => t });
    h.log.adopt(RUN_ID);
    t = 4500;
    h.log.end(0);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).at(-1)).toMatchObject({ event: 'end', ms: 3500, t: new Date(4500).toISOString() });
  });

  it('counts only the pass-end events for passes, also the ones held back', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(PASS_END);
    h.log.event({ event: 'pass-start', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page' });
    h.log.adopt(RUN_ID);
    h.log.event(PASS_END);
    h.log.event(PASS_END);
    h.log.end(0);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).at(-1)).toMatchObject({ passes: 3 });
  });

  it('writes nothing after end, and a second end writes no second end line', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.end(0);
    h.log.event(warning('late'));
    h.log.end(1);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event'])).toEqual(['end']);
  });
});

describe('openRunLog: the file', () => {
  it.skipIf(!POSIX)('does not write through a link that already has the file name', async () => {
    const dir = await privateDir();
    const victim = join(await makeTempDir('sj-runlog-victim-'), 'victim.txt');
    writeFileSync(victim, 'untouched');
    symlinkSync(victim, join(dir, `${RUN_ID}.jsonl`));
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(readFileSync(victim, 'utf8')).toBe('untouched');
    expect(h.warnings).toEqual(['run log is off: EEXIST']);
    expect(h.log.path()).toBeNull();
  });

  it('never appends to a log that already exists', async () => {
    const dir = await privateDir();
    writeFileSync(join(dir, `${RUN_ID}.jsonl`), 'earlier\n');
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(readFileSync(join(dir, `${RUN_ID}.jsonl`), 'utf8')).toBe('earlier\n');
    expect(h.warnings).toEqual(['run log is off: EEXIST']);
  });

  it.each(['../evil', 'a/b', '', 'latest', '20261219-221500-ABCD'])('refuses the run id %j and writes no file', async (id) => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(id);
    h.log.event(START);
    h.log.end(0);
    expect(readdirSync(dir)).toEqual([]);
    expect(readdirSync(join(dir, '..'))).toEqual(['logs']);
    expect(h.warnings).toEqual(['run log is off: the run id is not valid']);
  });

  it.skipIf(!CAN_REFUSE)('a folder that cannot be written warns once, at adopt, and every later call is a no-op', async () => {
    const dir = await privateDir();
    chmodSync(dir, 0o500);
    const h = harness(dir);
    h.log.event(START);
    h.log.event(warning('a'));
    h.log.event(warning('b'));
    expect(h.warnings).toEqual([]);
    h.log.adopt(RUN_ID);
    expect(h.warnings).toEqual(['run log is off: EACCES']);
    h.log.event(warning('c'));
    h.log.event(warning('d'));
    h.log.event(warning('e'));
    h.log.adopt(RUN_ID);
    h.log.end(0);
    expect(h.warnings).toEqual(['run log is off: EACCES']);
    expect(readdirSync(dir)).toEqual([]);
    expect(h.log.path()).toBeNull();
  });

  it.skipIf(!POSIX)('a folder that other users can write warns once with the reason, and nothing is written', async () => {
    const dir = await privateDir();
    chmodSync(dir, 0o777);
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(h.warnings).toEqual([`run log is off: ${dir} can be written by other users`]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it.skipIf(!CAN_REFUSE)('a log first opened at end warns once when the folder cannot be made', async () => {
    const root = await makeTempDir('sj-runlog-');
    chmodSync(root, 0o500);
    const h = harness(join(root, 'logs'));
    h.log.event(START);
    h.log.end(0);
    expect(h.warnings).toEqual(['run log is off: EACCES']);
    expect(existsSync(join(root, 'logs'))).toBe(false);
  });

  it('a failure while an open log ends is not warned about', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.event(START);
    rmSync(dir, { recursive: true });
    expect(() => h.log.end(0)).not.toThrow();
    expect(h.warnings).toEqual([]);
  });

  it('end never throws when the clock fails, and warns of nothing', async () => {
    const dir = await privateDir();
    let broken = false;
    const h = harness(dir, { now: () => { if (broken) throw new Error('clock'); return 1000; } });
    h.log.adopt(RUN_ID);
    h.log.event(START);
    broken = true;
    expect(() => h.log.end(0)).not.toThrow();
    expect(() => h.log.event(START)).not.toThrow();
    expect(h.warnings).toEqual([]);
  });

  it('end removes the oldest logs beyond keep, once its own file is closed', async () => {
    const dir = await privateDir();
    const oldA = join(dir, '20261219-070000-aaaa.jsonl');
    const oldB = join(dir, '20261219-071000-bbbb.jsonl');
    for (const file of [oldA, oldB]) {
      writeFileSync(file, `${LOG_HEAD}"t":"x","event":"start"}\n`);
      utimesSync(file, new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR));
    }
    const h = harness(dir, { keep: 1, now: () => NOW });
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(readdirSync(dir)).toEqual([`${RUN_ID}.jsonl`]);
    expect(h.warnings).toEqual([]);
  });
});

describe('openRunLog: keep 0 and no folder', () => {
  it.skipIf(!CAN_REFUSE)('setKeep(0) makes no folder, writes no file, removes none and warns of nothing', async () => {
    const root = await makeTempDir('sj-runlog-');
    chmodSync(root, 0o500);
    const dir = join(root, 'logs');
    const off = harness(dir);
    off.log.event(START);
    off.log.setKeep(0);
    off.log.adopt(RUN_ID);
    off.log.event(PASS_END);
    off.log.end(0);
    expect(existsSync(dir)).toBe(false);
    expect(off.warnings).toEqual([]);
    expect(off.ids.calls).toBe(0);
    expect(off.log.path()).toBeNull();
    // control: the same calls with the default keep warn
    const on = harness(dir);
    on.log.event(START);
    on.log.adopt(RUN_ID);
    on.log.event(PASS_END);
    on.log.end(0);
    expect(on.warnings).toEqual(['run log is off: EACCES']);
  });

  it('setKeep(0) removes no old log and writes no log for a command that was never adopted', async () => {
    const dir = await privateDir();
    const old = join(dir, '20261219-070000-aaaa.jsonl');
    writeFileSync(old, `${LOG_HEAD}"t":"x","event":"start"}\n`);
    utimesSync(old, new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR));
    const h = harness(dir, { now: () => NOW });
    h.log.event(START);
    h.log.setKeep(0);
    h.log.end(0);
    expect(readdirSync(dir)).toEqual(['20261219-070000-aaaa.jsonl']);
    expect(h.ids.calls).toBe(0);
  });

  it('a keep of 0 given at open writes nothing either', async () => {
    const dir = await privateDir();
    const h = harness(dir, { keep: 0 });
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(readdirSync(dir)).toEqual([]);
    expect(h.warnings).toEqual([]);
  });

  it('a relative SMOKEJUMPER_LOG_DIR warns once and writes nothing', async () => {
    const h = harness('', { dirNull: true, why: 'SMOKEJUMPER_LOG_DIR must be an absolute path' });
    h.log.event(START);
    expect(h.warnings).toEqual([]);
    h.log.adopt(RUN_ID);
    h.log.event(PASS_END);
    h.log.end(0);
    expect(h.warnings).toEqual(['run log is off: SMOKEJUMPER_LOG_DIR must be an absolute path']);
    expect(h.log.path()).toBeNull();
  });

  it('a relative SMOKEJUMPER_LOG_DIR with keep 0 does not warn', () => {
    const h = harness('', { dirNull: true, why: 'SMOKEJUMPER_LOG_DIR must be an absolute path', keep: 0 });
    h.log.adopt(RUN_ID);
    h.log.end(0);
    expect(h.warnings).toEqual([]);
  });

  it('no home folder and no why: silent, and no file', () => {
    const h = harness('', { dirNull: true });
    h.log.event(START);
    h.log.adopt(RUN_ID);
    h.log.end(0);
    expect(h.warnings).toEqual([]);
    expect(h.ids.calls).toBe(0);
    expect(h.log.path()).toBeNull();
  });
});

describe('openRunLog: bounds', () => {
  it('holds at most MAX_HELD_EVENTS before adopt and says how many it dropped, where the first one was dropped', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    for (let i = 0; i < MAX_HELD_EVENTS + 5; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
    h.log.adopt(RUN_ID);
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines).toHaveLength(MAX_HELD_EVENTS + 2);
    expect(lines[MAX_HELD_EVENTS - 1]).toMatchObject({ event: 'round', round: MAX_HELD_EVENTS - 1 });
    expect(lines[MAX_HELD_EVENTS]).toMatchObject({ event: 'truncated', dropped: 5 });
    expect(lines[MAX_HELD_EVENTS + 1]).toMatchObject({ event: 'end' });
  });

  it('holds a result event past the cap, so the verdict is not lost', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    for (let i = 0; i < MAX_HELD_EVENTS + 1; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
    h.log.event({ event: 'result', verdict: 'PASS', exitCode: 0, findings: 0, gating: 0, report: '/r/report.html' });
    h.log.adopt(RUN_ID);
    h.log.end(0);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event']).slice(-3)).toEqual(['truncated', 'result', 'end']);
  });

  // 20000 short lines, one writeSync each: about a second; the cap is the behaviour and cannot be shown with fewer
  it('writes MAX_LOG_EVENTS lines, then one truncated line with the count it dropped, and still the result and the end', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    for (let i = 0; i < MAX_LOG_EVENTS + 10; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
    h.log.event({ event: 'result', verdict: 'FAIL', exitCode: 1, findings: 2, gating: 1, report: '/r/report.html' });
    h.log.end(1);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines).toHaveLength(MAX_LOG_EVENTS + 3);
    expect(lines[MAX_LOG_EVENTS - 1]).toMatchObject({ event: 'round', round: MAX_LOG_EVENTS - 1 });
    expect(lines.slice(MAX_LOG_EVENTS).map((l) => l['event'])).toEqual(['result', 'truncated', 'end']);
    expect(lines[MAX_LOG_EVENTS + 1]).toMatchObject({ dropped: 10 });
  });
});

describe('logLine', () => {
  const PASSWORD = 'hunter2-s3cret-pass';
  const TOKEN = 'abcDEF0123456789tokenvalue';

  it('is one line: the head, an ISO time, then the event, ending in a newline', () => {
    const line = logLine(warning('hello'), Date.parse('2026-12-19T22:15:00.123Z'));
    expect(line).toBe(`${LOG_HEAD}"t":"2026-12-19T22:15:00.123Z","event":"warning","text":"hello"}\n`);
  });

  it('keeps a newline in a text inside the one line', () => {
    const line = logLine(warning('a\nb'), 0);
    expect(line.split('\n')).toHaveLength(2);
    expect(JSON.parse(line)).toMatchObject({ text: 'a\nb' });
  });

  it('redacts and caps every string of a line', () => {
    const line = logLine({ event: 'warning', text: `saw http://u:${PASSWORD}@h/a?token=${TOKEN} ${'x'.repeat(2000)}` }, 0);
    expect(line).not.toContain(PASSWORD);
    expect(line).not.toContain(TOKEN);
    expect(line).toContain('http://REDACTED@h/a?token=REDACTED');
    expect(JSON.parse(line).text.length).toBeLessThan(600);
    expect(JSON.parse(line).text.length).toBeGreaterThan(MAX_LOG_TEXT - 100);
  });

  it('redacts a string inside a nested object and an array, not only the top level', () => {
    const line = logLine({ ...START, flags: [`--base=http://u:${PASSWORD}@h/`], os: { platform: 'linux', release: `r?token=${TOKEN}`, arch: 'x64' } }, 0);
    expect(line).not.toContain(PASSWORD);
    expect(line).not.toContain(TOKEN);
    expect(line).toContain('--base=http://REDACTED@h/');
  });

  it('removes a known secret by its value, where no shape gives it away', () => {
    const CANARY = 'tok-5f1c9e-canary';
    const event = { event: 'error', text: `the server answered 403 to header x-preview: ${CANARY}` } as const;
    expect(logLine(event, 0)).toContain(CANARY);
    expect(logLine(event, 0, [CANARY])).toContain('x-preview: REDACTED');
    expect(logLine(event, 0, [CANARY])).not.toContain(CANARY);
    expect(logLine(event, 0, ['403'])).toContain('403');
  });

  it('removes the longest known secret first, so a secret that holds another is removed whole', () => {
    const SHORT = 'secret-ab';
    const LONG = 'secret-ab-and-more';
    const line = logLine(warning(`sent ${LONG} then ${SHORT}`), 0, [SHORT, LONG]);
    expect(JSON.parse(line).text).toBe('sent REDACTED then REDACTED');
  });

  it('treats a known secret as a literal, not a pattern', () => {
    const line = logLine(warning('a.b+c(d) and axb+c(d)'), 0, ['a.b+c(d)']);
    expect(JSON.parse(line).text).toBe('REDACTED and axb+c(d)');
  });

  it('a secret of exactly MIN_SECRET_LENGTH characters is removed, one of seven is not', () => {
    expect(JSON.parse(logLine(warning('x abcdefgh y abcdefg'), 0, ['abcdefgh', 'abcdefg'])).text).toBe('x REDACTED y abcdefg');
  });

  it('removes a secret held by a nested string', () => {
    const line = logLine({ ...START, flags: ['--header=canary-value-123'] }, 0, ['canary-value-123']);
    expect(line).not.toContain('canary-value-123');
  });
});

describe('RunLog secrets', () => {
  it('addSecrets covers events that were held back before it was called', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(warning('the header said canary-held-value'));
    h.log.addSecrets(['canary-held-value']);
    h.log.adopt(RUN_ID);
    h.log.event(warning('and again canary-held-value'));
    h.log.end(0);
    const text = readFileSync(join(dir, `${RUN_ID}.jsonl`), 'utf8');
    expect(text).not.toContain('canary-held-value');
    expect(text.match(/REDACTED/g)).toHaveLength(2);
  });

  it('addSecrets covers a line written after it was called', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.event(warning('before canary-later-value'));
    h.log.addSecrets(['canary-later-value']);
    h.log.event(warning('after canary-later-value'));
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines[0]).toMatchObject({ text: 'before canary-later-value' });
    expect(lines[1]).toMatchObject({ text: 'after REDACTED' });
  });
});

describe('fromRunEvent', () => {
  it('turns durationMs into ms and drops the counters', () => {
    const passEnd: RunEvent = {
      type: 'pass-end', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page', outcome: 'findings', findings: 2, durationMs: 120, finished: 3, scheduled: 9,
    };
    expect(fromRunEvent(passEnd)).toEqual({
      event: 'pass-end', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page', outcome: 'findings', findings: 2, ms: 120,
    });
  });

  it('keeps the fields of a pass-start and a round, without the scheduled count', () => {
    expect(fromRunEvent({ type: 'pass-start', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'flows', scheduled: 9 })).toEqual({
      event: 'pass-start', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'flows',
    });
    expect(fromRunEvent({ type: 'round', round: 2, pages: 14 })).toEqual({ event: 'round', round: 2, pages: 14 });
  });
});

describe('findingEvents', () => {
  it('carries ids, routes and severities and no message', () => {
    const report = richReport();
    const events = findingEvents(report);
    expect(events).toHaveLength(report.findings.length);
    expect(events.map((e) => Object.keys(e))).toEqual(
      report.findings.map(() => ['event', 'id', 'source', 'severity', 'gating', 'status', 'route', 'url', 'viewports']),
    );
    expect(events[1]).toEqual({
      event: 'finding', id: 'f00000000001', source: 'overflow', severity: 'high', gating: true, status: 'new', route: '/shop/route-1', url: 'http://localhost:3100/shop/route-1', viewports: [375, 768, 1440],
    });
    expect(JSON.stringify(events)).not.toContain('Text is clipped');
    expect(JSON.stringify(events)).not.toContain('.card');
  });

  it('adds ruleId from details.ruleId when it is a string, and only then', () => {
    const base = richReport();
    const proto = base.findings[1] as Finding;
    const report = {
      ...base,
      findings: [
        { ...proto, id: 'a', details: { ruleId: 'image-alt' } },
        { ...proto, id: 'b', details: { ruleId: 42 } },
        { ...proto, id: 'c', details: { other: 'x' } },
        { ...proto, id: 'd' },
      ],
    };
    const events = findingEvents(report);
    expect(events.map((e) => (e.event === 'finding' ? e.ruleId : 'not a finding'))).toEqual(['image-alt', undefined, undefined, undefined]);
    expect(events.map((e) => Object.keys(e).includes('ruleId'))).toEqual([true, false, false, false]);
  });
});
