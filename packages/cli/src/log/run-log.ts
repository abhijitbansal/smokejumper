import { closeSync, constants, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_ID_PATTERN } from '@smokejumper/core';
import { errorCode, normaliseKeep, prepareLogDir, pruneLogs } from './dir';
import { cutEvent, logLine, pickEvent, textSize, type LogEvent } from './events';

export interface RunLog {
  /** never throws; `end` and `truncated` are written by the log itself, so an event of those types is ignored */
  event(e: LogEvent): void;
  /** from now the file is <runId>.jsonl: makes and checks the folder, opens the file, writes what was held back, then appends each event as it comes */
  adopt(runId: string): void;
  /**
   * 0: write nothing (what was held back is dropped), make nothing and remove nothing. A fraction is cut down (0.5 is 0); a value
   * that is not a finite number of 0 or more is the default. Once the file is open, 0 stops the log for good: the file stays as it is.
   */
  setKeep(keep: number): void;
  /** literal values no later line may hold; held-back events are turned into lines when written, so they are covered too */
  addSecrets(values: readonly string[]): void;
  /** writes `end`; a log that was never adopted is opened now under `newId()`; closes; prunes */
  end(exitCode: number): void;
  /** the file, once it exists */
  path(): string | null;
}

/** The most events held in memory before `adopt`; more are counted and one `truncated` line says how many. */
export const MAX_HELD_EVENTS = 2000;
/**
 * The most characters of text (every string of an event, counted after the cut to `MAX_HELD_TEXT`) held in memory before `adopt`.
 * Past it an event is counted like one past `MAX_HELD_EVENTS`, so the held buffer is bounded in size by this, not by the product
 * of the count, the entries of an array and the cut.
 */
export const MAX_HELD_CHARS = 2 * 1024 * 1024;
/**
 * The most lines written to one file besides the first `result`, `truncated` and `end`; the rest are dropped and counted. One
 * `truncated` marker (with no `dropped`) is written where the first is dropped, and `end` writes the one total, `dropped: <n>`, before
 * its own line. A reader that sums the `dropped` of every `truncated` line reads each dropped event once (the lines held before `adopt`
 * have a `truncated` line of their own, with their own count).
 */
export const MAX_LOG_EVENTS = 20000;
/**
 * The most bytes of the lines counted against `MAX_LOG_EVENTS` (every line but the first `result`, `truncated` and `end`). A line is
 * up to about 3 KB (500 characters, a C0 control is six bytes in JSON), so 20,000 lines can pass the 16 MiB that `logs show` reads; the
 * file stops 1 MiB short of that, which is room for the three lines past the budget (each under 10 KB).
 */
export const MAX_LOG_FILE_BYTES = 15 * 1024 * 1024;

const INVALID_ID = 'the run id is not valid';
const FILE_SUFFIX = '.jsonl';
/** read and write for the owner only, whatever the umask */
const FILE_MODE = 0o600;

interface TruncatedMark {
  event: 'truncated';
  dropped: number;
}

export function openRunLog(input: {
  dir: string | null;
  why?: string;
  newId: () => string;
  keep?: number;
  now: () => number;
  warn: (line: string) => void;
  platform: NodeJS.Platform;
  uid: number | undefined;
  /** writes one line to the open file; `writeSync` when not given. A seam for a test: a real disk does not fail on demand. */
  write?: (fd: number, text: string) => void;
}): RunLog {
  const write = input.write ?? ((fd: number, text: string): void => { writeSync(fd, text); });
  let startMs = 0;
  try {
    startMs = input.now();
  } catch {
    // a broken clock costs the duration of the `end` line, not the log
  }
  let keep = normaliseKeep(input.keep);
  let secrets: string[] = [];
  /** events before the file exists, the mark of the ones that did not fit, and how many are held */
  let held: LogEvent[] = [];
  let heldCount = 0;
  let heldChars = 0;
  let heldMark: TruncatedMark | null = null;
  let heldResult = false;
  let fd: number | null = null;
  let file: string | null = null;
  /** the first failure turns the log off for the rest of the command; `ended` after `end` */
  let off = false;
  let ended = false;
  let warned = false;
  let written = 0;
  /** the bytes of the lines counted in `written` */
  let bytes = 0;
  let resultWritten = false;
  /** the cut has begun (the line cap or the byte bound was passed): every later event is dropped and counted */
  let capped = false;
  let droppedAfterCap = 0;
  let passes = 0;

  /** a file that was made and has no descriptor any more was stopped (`setKeep(0)` after `adopt`, a failure): it is not opened again */
  const stopped = (): boolean => off || ended || keep === 0 || (file !== null && fd === null);

  function warnOnce(why: string): void {
    if (warned) return;
    warned = true;
    try {
      input.warn(`run log is off: ${why}`);
    } catch {
      // a printer that fails costs the line, never the command
    }
  }

  function closeQuietly(): void {
    if (fd === null) return;
    const open = fd;
    fd = null;
    try {
      closeSync(open);
    } catch {
      // nothing to do: the file is complete up to its last write
    }
  }

  /** Forgets every held event and all that is counted about them: a later event is held as the first one. */
  function forgetHeld(): void {
    held = [];
    heldCount = 0;
    heldChars = 0;
    heldMark = null;
    heldResult = false;
  }

  /** The log is off from now on. `quiet`: the command is ending and the last stderr line must stay as it is. */
  function fail(why: string, quiet: boolean): void {
    off = true;
    forgetHeld();
    closeQuietly();
    if (!quiet) warnOnce(why);
  }

  function writeLine(e: LogEvent, quiet: boolean): void {
    if (fd === null || off) return;
    // the log's own `end` and `truncated` and the first `result` go past the cap: one line each, and they say how the run ended
    const isFirstResult = e.event === 'result' && !resultWritten;
    if (isFirstResult) resultWritten = true;
    const pastCap = isFirstResult || e.event === 'end' || e.event === 'truncated';
    // once one event is dropped every later one is, without a line being made for it: what is kept is a start, without gaps
    if (!pastCap && (capped || written >= MAX_LOG_EVENTS)) {
      drop(quiet);
      return;
    }
    try {
      const text = logLine(e, input.now(), secrets);
      if (!pastCap) {
        const size = Buffer.byteLength(text);
        // the reader refuses a file over its own bound: a line that would pass the writer's bound is dropped like one past the line cap
        if (bytes + size > MAX_LOG_FILE_BYTES) {
          drop(quiet);
          return;
        }
        written += 1;
        bytes += size;
      }
      write(fd, text);
    } catch (err) {
      fail(errorCode(err), quiet);
    }
  }

  /** One event is left out. The first writes the marker, with no count: the total is not known yet, and `end` writes it once. */
  function drop(quiet: boolean): void {
    droppedAfterCap += 1;
    if (capped) return;
    capped = true;
    // the mark stands where the cut begins: a run that is killed before `end` still says its file stops short
    writeLine({ event: 'truncated' }, quiet);
  }

  /**
   * Makes and checks the folder, creates the file (never an existing one, never through a link) and writes what was held back.
   * A failure of the folder or the file is warned about; a failed write of the backlog is, unless the command is ending.
   */
  function open(getId: () => string, atEnd: boolean): boolean {
    if (input.dir === null) {
      off = true;
      forgetHeld();
      if (input.why !== undefined) warnOnce(input.why);
      return false;
    }
    const id = getId();
    if (!RUN_ID_PATTERN.test(id)) {
      fail(INVALID_ID, false);
      return false;
    }
    const prepared = prepareLogDir(input.dir, input.platform, input.uid);
    if (!prepared.ok) {
      fail(prepared.why, false);
      return false;
    }
    const path = join(input.dir, `${id}${FILE_SUFFIX}`);
    try {
      fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0), FILE_MODE);
    } catch (e) {
      fail(errorCode(e), false);
      return false;
    }
    file = path;
    const backlog = held;
    forgetHeld();
    for (const e of backlog) writeLine(e, atEnd);
    return !off;
  }

  function hold(e: LogEvent): void {
    // one `result` is held past the cap: it says how the run ended
    if (e.event === 'result' && !heldResult) {
      heldResult = true;
      held.push(cutEvent(e));
      return;
    }
    // once one event is dropped every later one is: what is kept is a start, without gaps
    if (heldMark === null && heldCount < MAX_HELD_EVENTS) {
      // a held event is bounded in size, not only in count: each string is cut and copied (the line cap comes later, after the secrets)
      const cut = cutEvent(e);
      const size = textSize(cut);
      if (heldChars + size <= MAX_HELD_CHARS) {
        heldCount += 1;
        heldChars += size;
        held.push(cut);
        return;
      }
    }
    if (heldMark === null) {
      heldMark = { event: 'truncated', dropped: 0 };
      held.push(heldMark);
    }
    heldMark.dropped += 1;
  }

  /** A bug in the log is never the reason a command fails: the log goes off, quietly. */
  function guard(run: () => void): void {
    try {
      run();
    } catch {
      off = true;
      forgetHeld();
      closeQuietly();
    }
  }

  return {
    event(e) {
      guard(() => {
        // only the named fields: a wider object logs no more than its type, and an event of an unknown type is ignored
        let picked: LogEvent | null;
        try {
          picked = pickEvent(e);
        } catch {
          // an event that cannot be read is dropped alone: the log goes on with the next one
          return;
        }
        if (picked === null) return;
        if (picked.event === 'pass-end') passes += 1;
        if (stopped() || picked.event === 'end' || picked.event === 'truncated') return;
        if (fd !== null) writeLine(picked, false);
        else hold(picked);
      });
    },
    adopt(runId) {
      guard(() => {
        if (stopped() || file !== null) return;
        open(() => runId, false);
      });
    },
    setKeep(value) {
      guard(() => {
        keep = normaliseKeep(value);
        if (keep === 0) {
          forgetHeld();
          closeQuietly();
        }
      });
    },
    addSecrets(values) {
      guard(() => {
        secrets = [...new Set([...secrets, ...values.filter((v) => v !== '')])];
      });
    },
    end(exitCode) {
      guard(() => {
        if (ended) return;
        const wasStopped = stopped();
        const wasOpen = fd !== null;
        ended = true;
        if (wasStopped) {
          closeQuietly();
          return;
        }
        // a log first opened here warns when it cannot be opened; one that was already open does not say a word
        if (!wasOpen && !open(input.newId, true)) return;
        // the mark written where the cut began has no count: this line is the one total
        if (droppedAfterCap > 0) writeLine({ event: 'truncated', dropped: droppedAfterCap }, true);
        writeLine({ event: 'end', exitCode, ms: Math.max(0, input.now() - startMs), passes }, true);
        closeQuietly();
        if (!off && input.dir !== null) pruneLogs(input.dir, keep, input.now());
      });
    },
    path() {
      return file;
    },
  };
}
