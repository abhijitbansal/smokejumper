import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { Finding, RunEvent } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { DEFAULT_LOG_KEEP } from '../src/log/dir';
import { LOG_HEAD, MAX_HELD_TEXT, MAX_LOG_ITEMS, MAX_LOG_TEXT, fromRunEvent, findingEvents, logLine, type LogEvent } from '../src/log/events';
import { MAX_LOG_BYTES, readLog } from '../src/log/read';
import { MAX_HELD_CHARS, MAX_HELD_EVENTS, MAX_LOG_EVENTS, MAX_LOG_FILE_BYTES, openRunLog, type RunLog } from '../src/log/run-log';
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

function harness(
  dir: string,
  over: { keep?: number; why?: string; dirNull?: boolean; now?: () => number; write?: (fd: number, text: string) => void } = {},
): Harness {
  const warnings: string[] = [];
  const ids = { calls: 0 };
  const log = openRunLog({
    dir: over.dirNull ? null : dir,
    ...(over.why === undefined ? {} : { why: over.why }),
    newId: () => { ids.calls += 1; return OWN_ID; },
    ...(over.keep === undefined ? {} : { keep: over.keep }),
    ...(over.write === undefined ? {} : { write: over.write }),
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

  describe('a write that fails', () => {
    /** a write that fails with an I/O error for a line that holds `marker`, and writes every other line */
    const failOn = (marker: string) => (fd: number, text: string): void => {
      if (text.includes(marker)) throw Object.assign(new Error('disk gone: /private/path'), { code: 'EIO' });
      writeSync(fd, text);
    };

    it('while the log is open warns once with the error code, and the log is off from then on', async () => {
      const dir = await privateDir();
      const h = harness(dir, { write: failOn('"event":"warning"') });
      h.log.adopt(RUN_ID);
      h.log.event(START);
      h.log.event(warning('boom'));
      h.log.event(warning('again'));
      h.log.event(PASS_END);
      h.log.end(0);
      expect(h.warnings).toEqual(['run log is off: EIO']);
      expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event'])).toEqual(['start']);
    });

    it('inside end of an open log is not warned about, and the earlier lines are kept', async () => {
      const dir = await privateDir();
      const h = harness(dir, { write: failOn('"event":"end"') });
      h.log.adopt(RUN_ID);
      h.log.event(START);
      expect(() => h.log.end(0)).not.toThrow();
      expect(h.warnings).toEqual([]);
      expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event'])).toEqual(['start']);
    });

    it('inside the final `truncated` line, written by end, is not warned about; the marker written when the cap is hit is', async () => {
      const run = async (marker: string): Promise<string[]> => {
        const dir = await privateDir();
        const h = harness(dir, { write: failOn(marker) });
        h.log.adopt(RUN_ID);
        for (let i = 0; i < MAX_LOG_EVENTS + 3; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
        h.log.end(0);
        return h.warnings;
      };
      // the total carries `dropped`; the marker is the line that ends with the event name
      expect(await run('"dropped":3}')).toEqual([]);
      expect(await run('"event":"truncated"}')).toEqual(['run log is off: EIO']);
    });

    it('for the held lines of a log first opened at end is not warned about; the same lines written at adopt warn', async () => {
      const quietDir = await privateDir();
      const atEnd = harness(quietDir, { write: failOn('"event":"start"') });
      atEnd.log.event(START);
      atEnd.log.end(0);
      expect(atEnd.warnings).toEqual([]);

      const loudDir = await privateDir();
      const atAdopt = harness(loudDir, { write: failOn('"event":"start"') });
      atAdopt.log.event(START);
      atAdopt.log.adopt(RUN_ID);
      expect(atAdopt.warnings).toEqual(['run log is off: EIO']);
    });

    it('puts only the error code in the warning, never the text of the error or the path it names', async () => {
      const dir = await privateDir();
      const h = harness(dir, { write: failOn('"event":"start"') });
      h.log.event(START);
      h.log.adopt(RUN_ID);
      expect(h.warnings).toEqual(['run log is off: EIO']);
    });

    it('through a clock that fails inside the write is quiet at end and loud mid-run', async () => {
      // `end` reads the clock once for `ms` (outside the write) and once more inside it: the second read is the one that fails
      const failOnRead = async (armedReads: number, run: (h: Harness) => void): Promise<string[]> => {
        const dir = await privateDir();
        let reads = 0;
        let armed = false;
        const h = harness(dir, { now: () => { if (armed && (reads += 1) >= armedReads) throw new Error('clock'); return 1000; } });
        h.log.adopt(RUN_ID);
        armed = true;
        run(h);
        return h.warnings;
      };
      expect(await failOnRead(2, (h) => h.log.end(0))).toEqual([]);
      expect(await failOnRead(1, (h) => h.log.event(warning('mid-run')))).toEqual(['run log is off: UNKNOWN']);
    });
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
  /** What a reader that sums the `dropped` of every `truncated` line reads: the one total of the events the log did not keep. */
  const droppedSum = (lines: Array<Record<string, unknown>>): number =>
    lines.filter((l) => l['event'] === 'truncated').reduce((sum, l) => sum + (typeof l['dropped'] === 'number' ? l['dropped'] : 0), 0);

  it('writes MAX_LOG_EVENTS lines, a marker with no count where the first one is dropped, the total before the end, and still the result and the end', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    for (let i = 0; i < MAX_LOG_EVENTS + 10; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
    h.log.event({ event: 'result', verdict: 'FAIL', exitCode: 1, findings: 2, gating: 1, report: '/r/report.html' });
    h.log.end(1);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines).toHaveLength(MAX_LOG_EVENTS + 4);
    expect(lines[MAX_LOG_EVENTS - 1]).toMatchObject({ event: 'round', round: MAX_LOG_EVENTS - 1 });
    expect(lines.slice(MAX_LOG_EVENTS).map((l) => l['event'])).toEqual(['truncated', 'result', 'truncated', 'end']);
    expect(lines[MAX_LOG_EVENTS]).not.toHaveProperty('dropped');
    expect(lines[MAX_LOG_EVENTS + 2]).toMatchObject({ dropped: 10 });
    // one total: the 10 events that were dropped are counted once, not 11 times
    expect(droppedSum(lines)).toBe(10);
  });

  it('marks the cut when the cap is hit, so a run that is killed before end still says its file stops short', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    for (let i = 0; i < MAX_LOG_EVENTS + 1; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
    // no end: the file is read as a killed run leaves it
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines).toHaveLength(MAX_LOG_EVENTS + 1);
    expect(lines.at(-1)).toMatchObject({ event: 'truncated' });
    expect(lines.at(-1)).not.toHaveProperty('dropped');
  });

  it('writes no truncated line for a run that stops exactly at the cap, and a marker and a total of 1 for a run that passes it by one', async () => {
    const exact = await privateDir();
    const a = harness(exact);
    a.log.adopt(RUN_ID);
    for (let i = 0; i < MAX_LOG_EVENTS; i += 1) a.log.event({ event: 'round', round: i, pages: 1 });
    a.log.end(0);
    expect(linesOf(join(exact, `${RUN_ID}.jsonl`)).map((l) => l['event'])).not.toContain('truncated');

    const over = await privateDir();
    const b = harness(over);
    b.log.adopt(RUN_ID);
    for (let i = 0; i < MAX_LOG_EVENTS + 1; i += 1) b.log.event({ event: 'round', round: i, pages: 1 });
    b.log.end(0);
    const lines = linesOf(join(over, `${RUN_ID}.jsonl`));
    expect(lines.filter((l) => l['event'] === 'truncated')).toHaveLength(2);
    expect(droppedSum(lines)).toBe(1);
  });

  it('counts the events dropped before adopt and the ones dropped at the cap once each: the sum of every `dropped` is the total', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    for (let i = 0; i < MAX_HELD_EVENTS + 5; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
    h.log.adopt(RUN_ID);
    // the held lines count as written: MAX_HELD_EVENTS of them, so this many more fit
    for (let i = 0; i < MAX_LOG_EVENTS - MAX_HELD_EVENTS + 7; i += 1) h.log.event({ event: 'round', round: 100_000 + i, pages: 1 });
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.filter((l) => l['event'] === 'truncated').map((l) => l['dropped'])).toEqual([5, undefined, 7]);
    expect(droppedSum(lines)).toBe(12);
  });

  describe('the size of the file', () => {
    // the reader (`readLog`) refuses a file over MAX_LOG_BYTES, so the writer's own bound is below it
    const WIDEST: Array<[string, (i: number) => LogEvent]> = [
      [
        'pass lines whose label, route and url are 500 characters each',
        (i) => ({ event: 'pass-start', label: `${i}`.padEnd(900, 'a'), route: `/${i}`.padEnd(900, 'b'), url: `http://localhost:3100/${i}`.padEnd(900, 'c'), width: 375, kind: 'page' }),
      ],
      ['warning lines of 500 control characters, which JSON writes as six bytes each', (i) => ({ event: 'warning', text: `${i}`.padEnd(900, '\u0001') })],
    ];

    it.each(WIDEST)('keeps a log of %s under what `logs show` reads, with the cut marked and every event counted once', async (_name, make) => {
      const dir = await privateDir();
      const h = harness(dir);
      h.log.adopt(RUN_ID);
      h.log.event(START);
      for (let i = 0; i < MAX_LOG_EVENTS; i += 1) h.log.event(make(i));
      h.log.event({ event: 'result', verdict: 'FAIL', exitCode: 1, findings: 2, gating: 1, report: '/r/report.html' });
      h.log.end(1);
      const file = join(dir, `${RUN_ID}.jsonl`);
      const lines = linesOf(file);

      // the reader accepts the file, and finds the verdict and the end after the cut
      expect(statSync(file).size).toBeLessThanOrEqual(MAX_LOG_FILE_BYTES + 64 * 1024);
      expect(statSync(file).size).toBeLessThan(MAX_LOG_BYTES);
      const read = readLog(file);
      expect(read.skipped).toBe(0);
      expect(read.result).toMatchObject({ verdict: 'FAIL' });
      expect(read.end).toMatchObject({ exitCode: 1 });
      // the cut: a marker with no count, then the one total; kept + dropped = what was sent (the start line is one of the kept)
      const kept = lines.filter((l) => l['event'] === make(0).event).length;
      expect(kept).toBeLessThan(MAX_LOG_EVENTS);
      expect(kept + droppedSum(lines)).toBe(MAX_LOG_EVENTS);
      expect(lines.filter((l) => l['event'] === 'truncated')).toHaveLength(2);
      // a start, without gaps: the kept lines are the first ones sent
      expect(lines.filter((l) => l['event'] === make(0).event).map((l) => (l['text'] ?? l['label']) as string).map((s) => Number.parseInt(s, 10))).toEqual(
        Array.from({ length: kept }, (_, i) => i),
      );
      // not far under the bound: the next line of its kind would not have fitted
      expect(statSync(file).size).toBeGreaterThan(MAX_LOG_FILE_BYTES - 4 * 1024);
    });

    it('keeps every line of a log of narrow lines, whatever their number under the line cap (control)', async () => {
      const dir = await privateDir();
      const h = harness(dir);
      h.log.adopt(RUN_ID);
      for (let i = 0; i < MAX_LOG_EVENTS; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
      h.log.end(0);
      const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
      expect(lines.filter((l) => l['event'] === 'round')).toHaveLength(MAX_LOG_EVENTS);
      expect(lines.map((l) => l['event'])).not.toContain('truncated');
    });
  });

  it('cuts a held text to MAX_HELD_TEXT, so the buffer is bounded in size; a text within it is kept whole, and a text written at once is not cut there', async () => {
    // `capText` says how many characters it left out: that number is the length of the text it was given, less the 500 of the line
    const leftOut = (text: unknown): number => Number(/\[\+(\d+) characters/.exec(String(text))?.[1]);
    const leftOutOf = async (text: string, held: boolean): Promise<number> => {
      const dir = await privateDir();
      const h = harness(dir);
      if (held) h.log.event(warning(text));
      h.log.adopt(RUN_ID);
      if (!held) h.log.event(warning(text));
      h.log.end(0);
      return leftOut(linesOf(join(dir, `${RUN_ID}.jsonl`))[0]?.['text']);
    };
    expect(await leftOutOf('x'.repeat(MAX_HELD_TEXT * 3), true)).toBe(MAX_HELD_TEXT - MAX_LOG_TEXT);
    expect(await leftOutOf('x'.repeat(MAX_HELD_TEXT), true)).toBe(MAX_HELD_TEXT - MAX_LOG_TEXT);
    expect(await leftOutOf('x'.repeat(MAX_HELD_TEXT - 100), true)).toBe(MAX_HELD_TEXT - 100 - MAX_LOG_TEXT);
    // control: the bound is for what is held; a line written at once keeps its whole text for the secrets, then the 500 cap
    expect(await leftOutOf('x'.repeat(MAX_HELD_TEXT * 3), false)).toBe(MAX_HELD_TEXT * 3 - MAX_LOG_TEXT);
  });

  it('removes a secret that stands across MAX_HELD_TEXT whole from a line written at once, so no fragment of it is left in the 500 characters', async () => {
    // the secret starts at 200 and ends past MAX_HELD_TEXT: a cut at MAX_HELD_TEXT would leave a part that no secret matches
    const secret = 'k'.repeat(MAX_HELD_TEXT);
    const dir = await privateDir();
    const h = harness(dir);
    h.log.addSecrets([secret]);
    h.log.adopt(RUN_ID);
    h.log.event(warning(`${'a'.repeat(200)}${secret}`));
    h.log.end(0);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`))[0]?.['text']).toBe(`${'a'.repeat(200)}REDACTED`);
  });

  it('still removes a secret added after the event was held, when the secret stands inside the part that is kept', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(warning(`start canary-inside-bound ${'y'.repeat(MAX_HELD_TEXT * 2)}`));
    h.log.addSecrets(['canary-inside-bound']);
    h.log.adopt(RUN_ID);
    h.log.end(0);
    const text = readFileSync(join(dir, `${RUN_ID}.jsonl`), 'utf8');
    expect(text).not.toContain('canary-inside-bound');
    expect(text).toContain('start REDACTED');
  });

  it('keeps at most MAX_LOG_ITEMS of the flags of a start line, held or written at once', async () => {
    const many = Array.from({ length: MAX_LOG_ITEMS + 50 }, (_, i) => `--flag-${i}`);
    const dir = await privateDir();
    const held = harness(dir);
    held.log.event({ ...START, flags: many });
    held.log.adopt(RUN_ID);
    held.log.end(0);
    const flags = linesOf(join(dir, `${RUN_ID}.jsonl`))[0]?.['flags'] as string[];
    expect(flags).toHaveLength(MAX_LOG_ITEMS);
    expect(flags[0]).toBe('--flag-0');
    expect(flags.at(-1)).toBe(`--flag-${MAX_LOG_ITEMS - 1}`);
  });

  it('keeps a held text without keeping the long string it was cut from, so the memory of the held events is bounded', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const SIZE = 4_000_000;
    const COUNT = 8;
    const inUse = (): number => {
      gc();
      gc();
      const usage = process.memoryUsage();
      return usage.heapUsed + usage.external;
    };
    const dir = await privateDir();
    const h = harness(dir);
    // each long string is out of reach of the test once `feed` returns: only the log can keep it
    const feed = (): void => {
      for (let i = 0; i < COUNT; i += 1) h.log.event(warning(`${String.fromCharCode(97 + i).repeat(SIZE)}`));
    };
    const before = inUse();
    feed();
    const kept = inUse() - before;
    // 8 parents of 4 MB each are 32 MB when a slice keeps its parent; the cuts are 8 x 8 KB
    expect(kept).toBeLessThan((COUNT * SIZE) / 4);
    // control: what is held is still the start of each text, written whole up to the line cap
    h.log.adopt(RUN_ID);
    h.log.end(0);
    const texts = linesOf(join(dir, `${RUN_ID}.jsonl`)).slice(0, COUNT).map((l) => String(l['text']).slice(0, MAX_LOG_TEXT));
    expect(texts).toEqual(Array.from({ length: COUNT }, (_, i) => String.fromCharCode(97 + i).repeat(MAX_LOG_TEXT)));
  });

  it('holds at most MAX_HELD_CHARS characters of text before adopt: later events are counted, not kept', async () => {
    // one held warning is its text and the 7 characters of its type
    const cost = MAX_HELD_TEXT + 'warning'.length;
    const fit = Math.floor(MAX_HELD_CHARS / cost);
    expect(fit).toBeLessThan(MAX_HELD_EVENTS); // the count cap is not what stops this run
    const dir = await privateDir();
    const h = harness(dir);
    for (let i = 0; i < fit + 5; i += 1) h.log.event(warning(`${i}`.padEnd(MAX_HELD_TEXT, 'x')));
    // a small event after the budget is hit is dropped too: what was kept stays a start without gaps
    h.log.event(warning('small'));
    h.log.adopt(RUN_ID);
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines).toHaveLength(fit + 2);
    expect(String(lines[fit - 1]?.['text']).startsWith(`${fit - 1}x`)).toBe(true);
    expect(lines[fit]).toMatchObject({ event: 'truncated', dropped: 6 });
    expect(lines[fit + 1]).toMatchObject({ event: 'end' });
  });

  it('holds events whose text is exactly MAX_HELD_CHARS and counts the first one past it', async () => {
    // a text of MAX_HELD_TEXT less the 7 characters of the type name costs exactly 8192, which divides MAX_HELD_CHARS
    const text = 'y'.repeat(MAX_HELD_TEXT - 'warning'.length);
    const fit = MAX_HELD_CHARS / MAX_HELD_TEXT;
    expect(Number.isInteger(fit)).toBe(true);
    const dir = await privateDir();
    const h = harness(dir);
    for (let i = 0; i < fit + 1; i += 1) h.log.event(warning(text));
    h.log.adopt(RUN_ID);
    h.log.end(0);
    const events = linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event']);
    expect(events.filter((name) => name === 'warning')).toHaveLength(fit);
    expect(events.slice(-2)).toEqual(['truncated', 'end']);
  });

  it('keeps a lone surrogate of a held text as it is', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(warning('a\ud800b'));
    h.log.adopt(RUN_ID);
    h.log.end(0);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`))[0]?.['text']).toBe('a\ud800b');
  });

  it('holds a result past the character budget too, so the verdict is not lost', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    for (let i = 0; i < Math.floor(MAX_HELD_CHARS / MAX_HELD_TEXT) + 5; i += 1) h.log.event(warning('x'.repeat(MAX_HELD_TEXT)));
    h.log.event({ event: 'result', verdict: 'FAIL', exitCode: 1, findings: 1, gating: 1, report: '/r/report.html' });
    h.log.adopt(RUN_ID);
    h.log.end(1);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event']).slice(-3)).toEqual(['truncated', 'result', 'end']);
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

  // what a terminal acts on: DEL and the C1 controls (U+009B is an 8-bit CSI) and the bidi embeddings, overrides and isolates (D344)
  it.each([
    ['an 8-bit CSI', 'a\u009b2Jb', 'a 2Jb'],
    ['DEL', 'a\u007fb', 'a b'],
    ['the first C1 control, as a run', 'a\u0080\u0085\u009fb', 'a b'],
    ['a bidi override', 'a\u202eb', 'ab'],
    ['a bidi embedding', 'a\u202ab\u202c', 'ab'],
    ['a bidi isolate', 'a\u2066b\u2069', 'ab'],
  ])('writes no terminal control of a text: %s', (_name, text, expected) => {
    const line = logLine(warning(text), 0);
    expect(JSON.parse(line).text).toBe(expected);
    expect(line).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
  });

  it.each([
    ['U+00A0, the first character after the C1 controls', 'a\u00a0b'],
    ['U+202F, the first character after the bidi overrides', 'a\u202fb'],
    ['U+2065, the last character before the bidi isolates', 'a\u2065b'],
    ['a newline, which JSON escapes', 'a\nb'],
    ['a lone surrogate, which JSON escapes', 'a\ud800b'],
  ])('keeps %s as it is (control for the controls stripped)', (_name, text) => {
    expect(JSON.parse(logLine(warning(text), 0)).text).toBe(text);
  });

  it('writes no terminal control of any string of an event, nested ones too', () => {
    const line = logLine({ ...START, flags: ['--a\u009bb'], os: { platform: 'l\u202einux', release: 'r', arch: 'x\u007f64' }, cwd: '/w\u2066' }, 0);
    expect(line).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(JSON.parse(line)).toMatchObject({ flags: ['--a b'], os: { platform: 'linux', arch: 'x 64' }, cwd: '/w' });
  });

  it('removes a known secret that a control character split, once the control is gone', () => {
    const SECRET = 'secret-token-1234';
    const text = 'x secret-\u202etoken-1234 y';
    expect(JSON.parse(logLine(warning(text), 0)).text).toBe('x secret-token-1234 y');
    const line = logLine(warning(text), 0, [SECRET]);
    expect(JSON.parse(line).text).toBe('x REDACTED y');
    expect(line).not.toContain('token-1234');
  });

  it('keeps at most MAX_LOG_ITEMS entries of an array', () => {
    const line = JSON.parse(logLine({ ...START, flags: Array.from({ length: MAX_LOG_ITEMS + 1 }, (_, i) => `--f${i}`) }, 0)) as { flags: string[] };
    expect(line.flags).toHaveLength(MAX_LOG_ITEMS);
    const viewports = JSON.parse(logLine({ ...FINDING, viewports: Array.from({ length: MAX_LOG_ITEMS + 1 }, (_, i) => i) }, 0)) as { viewports: number[] };
    expect(viewports.viewports).toHaveLength(MAX_LOG_ITEMS);
  });
});

/** one of each event type, every field filled: what a line may hold is exactly these keys */
const FINDING: Extract<LogEvent, { event: 'finding' }> = {
  event: 'finding', id: 'f1', source: 'overflow', severity: 'high', gating: true, status: 'new', route: '/', url: 'http://localhost:3100/', viewports: [375], ruleId: 'r',
};
const SAMPLES: LogEvent[] = [
  START,
  { event: 'run', runId: RUN_ID, runRef: 'ref', runDir: '/r/dir', mode: 'run', baseURL: 'http://localhost:3100/', git: { commit: 'abc', branch: 'main', dirty: false, changedFiles: 0 }, gitReason: 'timeout' },
  { event: 'round', round: 1, pages: 2 },
  { event: 'pass-start', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page' },
  PASS_END,
  FINDING,
  warning('w'),
  { event: 'error', text: 'e' },
  { event: 'result', verdict: 'PASS', exitCode: 0, findings: 0, gating: 0, report: '/r/report.html', app: { version: '1.2.3', source: 'meta' } },
  { event: 'truncated', dropped: 4 },
  { event: 'end', exitCode: 0, ms: 5, passes: 1 },
];

describe('logLine: what a line can hold is what the type allows, at run time too', () => {
  const EXTRA = { message: 'PAGE-TEXT-CANARY', header: 'COOKIE-CANARY', body: { deep: 'BODY-CANARY' } };
  /** an event wider than its type, held in a variable: the compiler lets it through, the line must not */
  const widen = (e: LogEvent, extra: Record<string, unknown>): LogEvent => ({ ...e, ...extra }) as LogEvent;
  const keysOf = (line: string): string[] => Object.keys(JSON.parse(line) as object);

  it.each(SAMPLES.map((e) => [e.event, e] as const))('%s: a key the type does not name is not logged', (_name, sample) => {
    const plain = logLine(sample, 1000);
    const wide = logLine(widen(sample, EXTRA), 1000);
    expect(wide).toBe(plain);
    expect(wide).not.toContain('CANARY');
    expect(JSON.parse(plain)).toMatchObject(sample); // control: every named field is there, with its value
  });

  it.each(SAMPLES.map((e) => [e.event, e] as const))('%s: a key named log, v or t cannot change the head of the line', (_name, sample) => {
    const line = logLine(widen(sample, { log: 'evil', v: 9, t: 'never' }), Date.parse('2026-12-19T22:15:00.123Z'));
    expect(line.startsWith(`${LOG_HEAD}"t":"2026-12-19T22:15:00.123Z",`)).toBe(true);
    expect(JSON.parse(line)).toMatchObject({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:00.123Z' });
  });

  it('picks the fields of the nested git, app and os objects by name', () => {
    const run = SAMPLES[1] as Extract<LogEvent, { event: 'run' }>;
    const line = JSON.parse(logLine({ ...run, git: { ...run.git!, remoteUrl: 'GIT-CANARY' } as never }, 0)) as { git: object };
    expect(line.git).toEqual({ commit: 'abc', branch: 'main', dirty: false, changedFiles: 0 });
    const result = SAMPLES[8] as Extract<LogEvent, { event: 'result' }>;
    const withApp = JSON.parse(logLine({ ...result, app: { ...result.app!, build: 'APP-CANARY' } as never }, 0)) as { app: object };
    expect(withApp.app).toEqual({ version: '1.2.3', source: 'meta' });
    const withOs = JSON.parse(logLine({ ...START, os: { ...START.os, hostname: 'OS-CANARY' } as never }, 0)) as { os: object };
    expect(withOs.os).toEqual({ platform: 'linux', release: '6.1', arch: 'x64' });
  });

  it.each([
    ['a count of 2 is kept', 2, { notCompared: 2 }],
    ['a count of 1 is kept', 1, { notCompared: 1 }],
    ['0 is left out (the report never holds it)', 0, {}],
    ['a negative count is left out', -1, {}],
    ['a fraction is left out', 1.5, {}],
    ['a text is left out', '2', {}],
    ['NaN is left out', Number.NaN, {}],
  ] as const)('the run event keeps git.notCompared only as a positive whole number: %s', (_label, value, extra) => {
    const run = SAMPLES[1] as Extract<LogEvent, { event: 'run' }>;
    const line = JSON.parse(logLine({ ...run, git: { ...run.git!, dirty: true, changedFiles: 1, notCompared: value as number } }, 0)) as { git: object };
    expect(line.git).toEqual({ commit: 'abc', branch: 'main', dirty: true, changedFiles: 1, ...extra });
  });

  it('leaves out an optional field that is not set, and keeps the one that is', () => {
    const base = { event: 'run', runId: RUN_ID, runRef: 'ref', runDir: '/r', mode: 'run', baseURL: 'http://localhost:3100/', git: null } as const;
    expect(keysOf(logLine(base, 0))).not.toContain('gitReason');
    expect(JSON.parse(logLine({ ...base, gitReason: 'no-git' }, 0))).toMatchObject({ git: null, gitReason: 'no-git' });
  });

  describe('a value that is not of the type its field names', () => {
    /** a stand-in for any-typed data that reached a field: an object with a header, and a key that is itself the secret */
    const HOSTILE = { headers: { cookie: 'COOKIE-CANARY' }, 'KEY-CANARY': 'VALUE-CANARY' };
    /** the event with every leaf (also inside `git`, `os`, `app` and each entry of an array) replaced by HOSTILE; its type stays */
    const hostile = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(hostile);
      if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hostile(item)]));
      return HOSTILE;
    };
    const lineOf = (sample: LogEvent): string => logLine({ ...(hostile(sample) as object), event: sample.event } as LogEvent, 1000);

    it.each(SAMPLES.map((e) => [e.event, e] as const))('%s: an object where a string, number or boolean belongs puts none of its keys or values in the line', (_name, sample) => {
      expect(JSON.stringify(hostile(sample))).toContain('CANARY'); // control: the input does hold the canaries
      const line = lineOf(sample);
      expect(line).not.toContain('CANARY');
      expect(line).not.toContain('cookie');
      expect(JSON.parse(line)).toMatchObject({ log: 'smokejumper', v: 1, event: sample.event });
    });

    it('an object under a string field is an empty string, and a number or a boolean there is its text', () => {
      const text = (value: unknown): unknown => (JSON.parse(logLine({ event: 'warning', text: value } as LogEvent, 0)) as { text: unknown }).text;
      expect(text({ headers: { cookie: 'x' } })).toBe('');
      expect(text(['a'])).toBe('');
      expect(text(null)).toBe('');
      expect(text(undefined)).toBe('');
      expect(text(42)).toBe('42');
      expect(text(true)).toBe('true');
      expect(text('kept')).toBe('kept'); // control
    });

    it('a value that is not a finite number under a number field is 0, and an array that is not an array is empty', () => {
      const round = JSON.parse(logLine({ event: 'round', round: '7', pages: Number.NaN } as unknown as LogEvent, 0)) as { round: number; pages: number };
      expect(round).toMatchObject({ round: 0, pages: 0 });
      expect(JSON.parse(logLine({ event: 'round', round: 3, pages: 2 }, 0))).toMatchObject({ round: 3, pages: 2 }); // control
      const start = JSON.parse(logLine({ ...START, flags: { 0: 'a', length: 1 } } as unknown as LogEvent, 0)) as { flags: unknown };
      expect(start.flags).toEqual([]);
      const finding = JSON.parse(logLine({ ...FINDING, viewports: [375, 'wide', Number.POSITIVE_INFINITY, 768] } as unknown as LogEvent, 0)) as { viewports: unknown };
      expect(finding.viewports).toEqual([375, 0, 0, 768]);
    });

    it('a boolean field is true only for true, and an object that is missing where a nested one belongs gives empty fields', () => {
      const finding = JSON.parse(logLine({ ...FINDING, gating: 'yes' } as unknown as LogEvent, 0)) as { gating: unknown };
      expect(finding.gating).toBe(false);
      const start = JSON.parse(logLine({ ...START, os: undefined } as unknown as LogEvent, 0)) as { os: unknown };
      expect(start.os).toEqual({ platform: '', release: '', arch: '' });
      const run = SAMPLES[1] as Extract<LogEvent, { event: 'run' }>;
      expect((JSON.parse(logLine({ ...run, git: undefined } as unknown as LogEvent, 0)) as { git: unknown }).git).toBeNull();
    });
  });

  it('refuses an event type it does not know', () => {
    expect(() => logLine({ event: 'metrics', cpu: 1 } as unknown as LogEvent, 0)).toThrow();
  });
});

describe('RunLog: a wider event than its type', () => {
  it('logs only the named fields, held or written at once, and ignores an event type it does not know', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    const wide = { event: 'warning' as const, text: 'held', message: 'HELD-CANARY', log: 'evil' };
    h.log.event(wide);
    h.log.event({ event: 'metrics', cpu: 1 } as unknown as LogEvent);
    h.log.adopt(RUN_ID);
    const wideLive = { event: 'warning' as const, text: 'live', message: 'LIVE-CANARY', t: 'never' };
    h.log.event(wideLive);
    h.log.end(0);
    const text = readFileSync(join(dir, `${RUN_ID}.jsonl`), 'utf8');
    expect(text).not.toContain('CANARY');
    expect(text).not.toContain('metrics');
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => [l['event'], l['text']])).toEqual([['warning', 'held'], ['warning', 'live'], ['end', undefined]]);
  });
});

describe('RunLog: an event that cannot be read', () => {
  it('is dropped alone, held or written at once: the events after it are written and the log says nothing', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(null as unknown as LogEvent);
    h.log.event(warning('held'));
    h.log.event(undefined as unknown as LogEvent);
    h.log.adopt(RUN_ID);
    h.log.event('not an event' as unknown as LogEvent);
    h.log.event(warning('live'));
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.map((l) => [l['event'], l['text']])).toEqual([['warning', 'held'], ['warning', 'live'], ['end', undefined]]);
    expect(h.warnings).toEqual([]);
  });

  it('is dropped alone when reading its fields throws, held or written at once', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    const unreadable = { event: 'warning', get text(): string { throw new Error('no text'); } } as unknown as LogEvent;
    h.log.event(unreadable);
    h.log.event(warning('held'));
    h.log.adopt(RUN_ID);
    h.log.event(unreadable);
    h.log.event(warning('live'));
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.map((l) => [l['event'], l['text']])).toEqual([['warning', 'held'], ['warning', 'live'], ['end', undefined]]);
    expect(h.warnings).toEqual([]);
  });

  it('a start that has no os, and a run that has no git, are written with empty fields, and the events after them too', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event({ ...START, os: undefined } as unknown as LogEvent);
    h.log.event({ event: 'run', runId: RUN_ID, runRef: 'r', runDir: '/r', mode: 'run', baseURL: 'http://localhost:3100/', git: undefined } as unknown as LogEvent);
    h.log.adopt(RUN_ID);
    h.log.event(warning('after'));
    h.log.end(0);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.map((l) => l['event'])).toEqual(['start', 'run', 'warning', 'end']);
    expect(lines[0]).toMatchObject({ os: { platform: '', release: '', arch: '' } });
    expect(lines[1]).toMatchObject({ git: null });
    expect(h.warnings).toEqual([]);
  });
});

describe('RunLog: keep', () => {
  it('setKeep(0) forgets the held events and their count, so a log that is raised again holds new events and a new result', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    for (let i = 0; i < MAX_HELD_EVENTS + 5; i += 1) h.log.event({ event: 'round', round: i, pages: 1 });
    h.log.event({ event: 'result', verdict: 'PASS', exitCode: 0, findings: 0, gating: 0, report: '/old/report.html' });
    h.log.setKeep(0);
    h.log.setKeep(200);
    h.log.event(warning('after'));
    h.log.event({ event: 'result', verdict: 'FAIL', exitCode: 7, findings: 1, gating: 1, report: '/new/report.html' });
    h.log.adopt(RUN_ID);
    h.log.end(7);
    const lines = linesOf(join(dir, `${RUN_ID}.jsonl`));
    expect(lines.map((l) => l['event'])).toEqual(['warning', 'result', 'end']);
    expect(lines[1]).toMatchObject({ verdict: 'FAIL', exitCode: 7, report: '/new/report.html' });
  });

  it('after adopt, setKeep(0) stops the log for good: a later setKeep does not open a second file', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.setKeep(0);
    h.log.setKeep(200);
    h.log.event(warning('late'));
    h.log.end(0);
    expect(readdirSync(dir)).toEqual([`${RUN_ID}.jsonl`]);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event'])).toEqual(['start']);
    expect(h.ids.calls).toBe(0);
    expect(h.warnings).toEqual([]);
  });

  it('the empty file that setKeep(0) leaves after adopt is removed by the pruning of a later run, once it is old', async () => {
    const dir = await privateDir();
    const stopped = harness(dir);
    stopped.log.adopt('20261219-070000-aaaa');
    stopped.log.setKeep(0);
    stopped.log.end(0);
    const left = join(dir, '20261219-070000-aaaa.jsonl');
    expect(statSync(left).size).toBe(0);
    utimesSync(left, new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR));
    const later = harness(dir, { keep: 1, now: () => NOW });
    later.log.adopt(RUN_ID);
    later.log.end(0);
    expect(readdirSync(dir)).toEqual([`${RUN_ID}.jsonl`]);
  });

  it('a keep of 0 set before adopt can be raised again before adopt, and then the log is written', async () => {
    const dir = await privateDir();
    const h = harness(dir);
    h.log.event(START);
    h.log.setKeep(0);
    h.log.setKeep(200);
    h.log.adopt(RUN_ID);
    h.log.event(warning('after'));
    h.log.end(0);
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).map((l) => l['event'])).toEqual(['warning', 'end']);
  });

  it('a keep of 0.5 is 0: nothing is written and no old log is removed', async () => {
    const dir = await privateDir();
    const old = join(dir, '20261219-070000-aaaa.jsonl');
    writeFileSync(old, `${LOG_HEAD}"t":"x","event":"start"}\n`);
    utimesSync(old, new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR));
    const h = harness(dir, { keep: 0.5, now: () => NOW });
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(readdirSync(dir)).toEqual(['20261219-070000-aaaa.jsonl']);
    expect(h.warnings).toEqual([]);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('a keep of %s is the default: the log is written and the oldest are pruned beyond it', async (keep) => {
    const dir = await privateDir();
    const total = DEFAULT_LOG_KEEP + 3;
    for (let i = 0; i < total; i += 1) {
      const file = join(dir, `20261219-07${String(Math.floor(i / 60)).padStart(2, '0')}${String(i % 60).padStart(2, '0')}-aaaa.jsonl`);
      writeFileSync(file, `${LOG_HEAD}"t":"x","event":"start"}\n`);
      utimesSync(file, new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR));
    }
    const h = harness(dir, { keep, now: () => NOW });
    h.log.adopt(RUN_ID);
    h.log.event(START);
    h.log.end(0);
    expect(readdirSync(dir)).toHaveLength(DEFAULT_LOG_KEEP);
    expect(readdirSync(dir)).toContain(`${RUN_ID}.jsonl`);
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
