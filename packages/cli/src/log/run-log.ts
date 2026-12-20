import { closeSync, constants, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_ID_PATTERN } from '@smokejumper/core';
import { DEFAULT_LOG_KEEP, errorCode, prepareLogDir, pruneLogs } from './dir';
import { logLine, type LogEvent } from './events';

export interface RunLog {
  /** never throws; `end` and `truncated` are written by the log itself, so an event of those types is ignored */
  event(e: LogEvent): void;
  /** from now the file is <runId>.jsonl: makes and checks the folder, opens the file, writes what was held back, then appends each event as it comes */
  adopt(runId: string): void;
  /** 0: write nothing (what was held back is dropped), make nothing and remove nothing */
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
/** The most lines written to one file besides the first `result`, `truncated` and `end`; the rest are dropped and counted. */
export const MAX_LOG_EVENTS = 20000;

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
}): RunLog {
  let startMs = 0;
  try {
    startMs = input.now();
  } catch {
    // a broken clock costs the duration of the `end` line, not the log
  }
  let keep = input.keep ?? DEFAULT_LOG_KEEP;
  let secrets: string[] = [];
  /** events before the file exists, the mark of the ones that did not fit, and how many are held */
  let held: LogEvent[] = [];
  let heldCount = 0;
  let heldMark: TruncatedMark | null = null;
  let heldResult = false;
  let fd: number | null = null;
  let file: string | null = null;
  /** the first failure turns the log off for the rest of the command; `ended` after `end` */
  let off = false;
  let ended = false;
  let warned = false;
  let written = 0;
  let resultWritten = false;
  let droppedAfterCap = 0;
  let passes = 0;

  const stopped = (): boolean => off || ended || keep === 0;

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

  /** The log is off from now on. `quiet`: the command is ending and the last stderr line must stay as it is. */
  function fail(why: string, quiet: boolean): void {
    off = true;
    held = [];
    closeQuietly();
    if (!quiet) warnOnce(why);
  }

  function writeLine(e: LogEvent, quiet: boolean): void {
    if (fd === null || off) return;
    // the log's own `end` and `truncated` and the first `result` go past the cap: one line each, and they say how the run ended
    const isFirstResult = e.event === 'result' && !resultWritten;
    if (isFirstResult) resultWritten = true;
    if (!isFirstResult && e.event !== 'end' && e.event !== 'truncated') {
      if (written >= MAX_LOG_EVENTS) {
        droppedAfterCap += 1;
        return;
      }
      written += 1;
    }
    try {
      writeSync(fd, logLine(e, input.now(), secrets));
    } catch (err) {
      fail(errorCode(err), quiet);
    }
  }

  /**
   * Makes and checks the folder, creates the file (never an existing one, never through a link) and writes what was held back.
   * A failure of the folder or the file is warned about; a failed write of the backlog is, unless the command is ending.
   */
  function open(getId: () => string, atEnd: boolean): boolean {
    if (input.dir === null) {
      off = true;
      held = [];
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
    held = [];
    for (const e of backlog) writeLine(e, atEnd);
    return !off;
  }

  function hold(e: LogEvent): void {
    // one `result` is held past the cap: it says how the run ended
    if (e.event === 'result' && !heldResult) {
      heldResult = true;
      held.push(e);
      return;
    }
    if (heldCount >= MAX_HELD_EVENTS) {
      if (heldMark === null) {
        heldMark = { event: 'truncated', dropped: 0 };
        held.push(heldMark);
      }
      heldMark.dropped += 1;
      return;
    }
    heldCount += 1;
    held.push(e);
  }

  /** A bug in the log is never the reason a command fails: the log goes off, quietly. */
  function guard(run: () => void): void {
    try {
      run();
    } catch {
      off = true;
      held = [];
      closeQuietly();
    }
  }

  return {
    event(e) {
      guard(() => {
        if (e.event === 'pass-end') passes += 1;
        if (stopped() || e.event === 'end' || e.event === 'truncated') return;
        if (fd !== null) writeLine(e, false);
        else hold(e);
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
        keep = Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_LOG_KEEP;
        if (keep === 0) {
          held = [];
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
