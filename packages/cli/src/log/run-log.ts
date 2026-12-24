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
/** How often a log with no run folder draws an id before it gives up. */
const MAX_ID_DRAWS = 5;
/** read and write for the owner only, whatever the umask */
const FILE_MODE = 0o600;

interface TruncatedMark {
  event: 'truncated';
  dropped: number;
}

/** What `openRunLog` is given. */
interface RunLogInput {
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
}

/** The state of one log and the steps that change it. `openRunLog` is the only way to make one, and it hands out the `RunLog` interface. */
class FileRunLog implements RunLog {
  private readonly write: (fd: number, text: string) => void;
  private startMs = 0;
  private keep: number;
  private secrets: string[] = [];
  /** events before the file exists, the mark of the ones that did not fit, and how many are held */
  private held: LogEvent[] = [];
  private heldCount = 0;
  private heldChars = 0;
  private heldMark: TruncatedMark | null = null;
  private heldResult = false;
  private fd: number | null = null;
  private file: string | null = null;
  /** the first failure turns the log off for the rest of the command; `ended` after `end` */
  private off = false;
  private ended = false;
  private warned = false;
  private written = 0;
  /** the bytes of the lines counted in `written` */
  private bytes = 0;
  private resultWritten = false;
  /** the cut has begun (the line cap or the byte bound was passed): every later event is dropped and counted */
  private capped = false;
  private droppedAfterCap = 0;
  private passes = 0;

  constructor(private readonly input: RunLogInput) {
    this.write = input.write ?? ((fd: number, text: string): void => { writeSync(fd, text); });
    try {
      this.startMs = input.now();
    } catch {
      // a broken clock costs the duration of the `end` line, not the log
    }
    this.keep = normaliseKeep(input.keep);
  }

  /** a file that was made and has no descriptor any more was stopped (`setKeep(0)` after `adopt`, a failure): it is not opened again */
  private stopped(): boolean {
    return this.off || this.ended || this.keep === 0 || (this.file !== null && this.fd === null);
  }

  private warnOnce(why: string): void {
    if (this.warned) return;
    this.warned = true;
    try {
      this.input.warn(`run log is off: ${why}`);
    } catch {
      // a printer that fails costs the line, never the command
    }
  }

  private closeQuietly(): void {
    if (this.fd === null) return;
    const open = this.fd;
    this.fd = null;
    try {
      closeSync(open);
    } catch {
      // nothing to do: the file is complete up to its last write
    }
  }

  /** Forgets every held event and all that is counted about them: a later event is held as the first one. */
  private forgetHeld(): void {
    this.held = [];
    this.heldCount = 0;
    this.heldChars = 0;
    this.heldMark = null;
    this.heldResult = false;
  }

  /** The log is off from now on. `quiet`: the command is ending and the last stderr line must stay as it is. */
  private fail(why: string, quiet: boolean): void {
    this.off = true;
    this.forgetHeld();
    this.closeQuietly();
    if (!quiet) this.warnOnce(why);
  }

  private writeLine(e: LogEvent, quiet: boolean): void {
    if (this.fd === null || this.off) return;
    // the log's own `end` and `truncated` and the first `result` go past the cap: one line each, and they say how the run ended
    const isFirstResult = e.event === 'result' && !this.resultWritten;
    if (isFirstResult) this.resultWritten = true;
    const pastCap = isFirstResult || e.event === 'end' || e.event === 'truncated';
    // once one event is dropped every later one is, without a line being made for it: what is kept is a start, without gaps
    if (!pastCap && (this.capped || this.written >= MAX_LOG_EVENTS)) {
      this.drop(quiet);
      return;
    }
    try {
      const text = logLine(e, this.input.now(), this.secrets);
      if (!pastCap) {
        const size = Buffer.byteLength(text);
        // the reader refuses a file over its own bound: a line that would pass the writer's bound is dropped like one past the line cap
        if (this.bytes + size > MAX_LOG_FILE_BYTES) {
          this.drop(quiet);
          return;
        }
        this.written += 1;
        this.bytes += size;
      }
      this.write(this.fd, text);
    } catch (err) {
      this.fail(errorCode(err), quiet);
    }
  }

  /** One event is left out. The first writes the marker, with no count: the total is not known yet, and `end` writes it once. */
  private drop(quiet: boolean): void {
    this.droppedAfterCap += 1;
    if (this.capped) return;
    this.capped = true;
    // the mark stands where the cut begins: a run that is killed before `end` still says its file stops short
    this.writeLine({ event: 'truncated' }, quiet);
  }

  /**
   * Makes and checks the folder, creates the file (never an existing one, never through a link) and writes what was held back.
   * A failure of the folder or the file is warned about; a failed write of the backlog is, unless the command is ending.
   */
  private open(getId: () => string, atEnd: boolean): boolean {
    const dir = this.input.dir;
    if (dir === null) {
      this.off = true;
      this.forgetHeld();
      if (this.input.why !== undefined) this.warnOnce(this.input.why);
      return false;
    }
    let id = getId();
    if (!RUN_ID_PATTERN.test(id)) {
      this.fail(INVALID_ID, false);
      return false;
    }
    const prepared = prepareLogDir(dir, this.input.platform, this.input.uid);
    if (!prepared.ok) {
      this.fail(prepared.why, false);
      return false;
    }
    let path = '';
    for (let draws = 1; this.fd === null; draws += 1) {
      path = join(dir, `${id}${FILE_SUFFIX}`);
      try {
        this.fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0), FILE_MODE);
      } catch (e) {
        // two commands of one second can draw the same id: a log with no run folder takes another one, never the file of the other
        const again = atEnd && draws < MAX_ID_DRAWS && errorCode(e) === 'EEXIST' ? getId() : null;
        if (again === null || !RUN_ID_PATTERN.test(again)) {
          this.fail(errorCode(e), false);
          return false;
        }
        id = again;
      }
    }
    this.file = path;
    const backlog = this.held;
    this.forgetHeld();
    for (const e of backlog) this.writeLine(e, atEnd);
    return !this.off;
  }

  private hold(e: LogEvent): void {
    // one `result` is held past the cap: it says how the run ended
    if (e.event === 'result' && !this.heldResult) {
      this.heldResult = true;
      this.held.push(cutEvent(e));
      return;
    }
    // once one event is dropped every later one is: what is kept is a start, without gaps
    if (this.heldMark === null && this.heldCount < MAX_HELD_EVENTS) {
      // a held event is bounded in size, not only in count: each string is cut and copied (the line cap comes later, after the secrets)
      const cut = cutEvent(e);
      const size = textSize(cut);
      if (this.heldChars + size <= MAX_HELD_CHARS) {
        this.heldCount += 1;
        this.heldChars += size;
        this.held.push(cut);
        return;
      }
    }
    if (this.heldMark === null) {
      this.heldMark = { event: 'truncated', dropped: 0 };
      this.held.push(this.heldMark);
    }
    this.heldMark.dropped += 1;
  }

  /** A bug in the log is never the reason a command fails: the log goes off, quietly. */
  private guard(run: () => void): void {
    try {
      run();
    } catch {
      this.off = true;
      this.forgetHeld();
      this.closeQuietly();
    }
  }

  event(e: LogEvent): void {
    this.guard(() => {
      // only the named fields: a wider object logs no more than its type, and an event of an unknown type is ignored
      let picked: LogEvent | null;
      try {
        picked = pickEvent(e);
      } catch {
        // an event that cannot be read is dropped alone: the log goes on with the next one
        return;
      }
      if (picked === null) return;
      if (picked.event === 'pass-end') this.passes += 1;
      if (this.stopped() || picked.event === 'end' || picked.event === 'truncated') return;
      if (this.fd !== null) this.writeLine(picked, false);
      else this.hold(picked);
    });
  }

  adopt(runId: string): void {
    this.guard(() => {
      if (this.stopped() || this.file !== null) return;
      this.open(() => runId, false);
    });
  }

  setKeep(value: number): void {
    this.guard(() => {
      this.keep = normaliseKeep(value);
      if (this.keep === 0) {
        this.forgetHeld();
        this.closeQuietly();
      }
    });
  }

  addSecrets(values: readonly string[]): void {
    this.guard(() => {
      this.secrets = [...new Set([...this.secrets, ...values.filter((v) => v !== '')])];
    });
  }

  end(exitCode: number): void {
    this.guard(() => {
      if (this.ended) return;
      const wasStopped = this.stopped();
      const wasOpen = this.fd !== null;
      this.ended = true;
      if (wasStopped) {
        this.closeQuietly();
        return;
      }
      // a log first opened here warns when it cannot be opened; one that was already open does not say a word
      if (!wasOpen && !this.open(this.input.newId, true)) return;
      // the mark written where the cut began has no count: this line is the one total
      if (this.droppedAfterCap > 0) this.writeLine({ event: 'truncated', dropped: this.droppedAfterCap }, true);
      this.writeLine({ event: 'end', exitCode, ms: Math.max(0, this.input.now() - this.startMs), passes: this.passes }, true);
      this.closeQuietly();
      if (!this.off && this.input.dir !== null) pruneLogs(this.input.dir, this.keep, this.input.now());
    });
  }

  path(): string | null {
    return this.file;
  }
}

export function openRunLog(input: RunLogInput): RunLog {
  const log = new FileRunLog(input);
  // plain functions, not methods: a caller may hand `log.event` on without its owner, as it could with the closures this replaced
  return {
    event: (e) => log.event(e),
    adopt: (runId) => log.adopt(runId),
    setKeep: (keep) => log.setKeep(keep),
    addSecrets: (values) => log.addSecrets(values),
    end: (exitCode) => log.end(exitCode),
    path: () => log.path(),
  };
}
