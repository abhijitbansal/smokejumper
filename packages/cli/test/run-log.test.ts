import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { LOG_HEAD, MAX_HELD_TEXT, MAX_LOG_ITEMS, MAX_LOG_TEXT, type LogEvent } from '../src/log/events';
import { MAX_LOG_BYTES, readLog } from '../src/log/read';
import { MAX_HELD_CHARS, MAX_HELD_EVENTS, MAX_LOG_EVENTS, MAX_LOG_FILE_BYTES } from '../src/log/run-log';
import { RUN_ID, OWN_ID, POSIX, CAN_REFUSE, NOW, HOUR, START, PASS_END, warning, harness, privateDir, linesOf, type Harness } from './run-log-shared';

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

  it('takes another id of its own when two commands of one second drew the same, and leaves the other file alone', async () => {
    const dir = await privateDir();
    writeFileSync(join(dir, `${OWN_ID}.jsonl`), 'earlier\n');
    const drawn = [OWN_ID, OWN_ID, RUN_ID];
    const h = harness(dir, { newId: () => drawn.shift() as string });
    h.log.end(0);
    expect(readFileSync(join(dir, `${OWN_ID}.jsonl`), 'utf8')).toBe('earlier\n');
    expect(linesOf(join(dir, `${RUN_ID}.jsonl`)).at(-1)).toMatchObject({ event: 'end', exitCode: 0 });
    expect(h.warnings).toEqual([]);
  });

  it('gives up with one warning when every id it draws is taken', async () => {
    const dir = await privateDir();
    writeFileSync(join(dir, `${OWN_ID}.jsonl`), 'earlier\n');
    const h = harness(dir);
    h.log.end(0);
    expect(h.warnings).toEqual(['run log is off: EEXIST']);
    expect(h.log.path()).toBeNull();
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
