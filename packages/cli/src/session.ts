import { arch, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { newRunId, scrubDeep, type RunEvent } from '@smokejumper/core';
import type { ResolvedConfig } from '@smokejumper/spec';
import { runUser } from './commands/run-name';
import { guarded, type GlobalOptions } from './commands/shared';
import type { GivenFlag } from './given-flags';
import type { Io } from './io';
import { logDirFor } from './log/dir';
import { fromRunEvent } from './log/events';
import { openRunLog, type RunLog } from './log/run-log';
import { knownSecrets, secretForms } from './log/secrets';
import { scrubberFor, type Scrub } from './provenance/known-secrets';
import { renderBanner, type BannerInput } from './ui/banner';
import { renderPassLine } from './ui/live';
import { createLiveArea, intervalTicker, type LiveArea, type Ticker, type TtyOut } from './ui/live-area';
import { fitLine, renderResultLine, styleLine } from './ui/lines';
import { uiMode, type UiMode } from './ui/mode';
import { styleFor, type Style } from './ui/style';
import { cliVersion } from './version';

/** The commands that write a run log. The others read a run, or set a project up (D344). */
export const LOGGED_COMMANDS = ['run', 'crawl', 'baseline', 'plan', 'review', 'analyze', 'auth from-chrome', 'auth login'] as const;

export interface Session {
  /** the caller's io with `err` wrapped: the secrets the session was told are masked, and a `warning: ` or `error: ` line is also logged */
  io: Io;
  log: RunLog;
  /** how this command shows itself on stderr, decided once when it starts (D340) */
  mode: UiMode;
  style: Style;
  /** a typed event of the run, to the log; in the rich layout also to the live area, and a finished pass or a round prints its line */
  onEvent(event: RunEvent): void;
  /** the lines that open a run, in the rich layout; nothing in the plain one */
  banner(input: BannerInput): void;
  /** erases the live area and stops its ticker; what is printed after it is plain lines. Safe to call again. */
  stopLive(): void;
  /**
   * The raw user name, or null for none, for the name of this command's own log file when it has no run folder (D339):
   * the default `newId` reads it at `end`. The last call wins. Writes nothing, never throws.
   */
  setRunUser(user: string | null): void;
  /**
   * Keeps these values, in every form of them, out of what this session prints from now on: the lines of `io.err`, the errors,
   * the banner and the live area (D427). The log is told apart, with `log.addSecrets`.
   */
  hide(secrets: readonly string[]): void;
}

export interface SessionDeps {
  now?: () => number;
  /** the id of a log with no run folder: by default `newRunId` with the time the command started. The log calls it only at `end`. */
  newId?: () => string;
  /** what redraws the live area: by default a timer that does not keep the process alive. A test passes one it fires by hand. */
  ticker?: Ticker;
  /** where the rich layout writes (it is the terminal): by default the caller's `io.err` */
  out?: TtyOut;
  /**
   * The flags the user typed (`givenFlags` of the command the action received). Their names go to the log as `start.flags`, never a value.
   * Left out, `start.flags` is empty: the options a command got cannot tell a typed `--no-model` from Commander's default.
   */
  given?: readonly GivenFlag[];
}

/** The long names of the options in `given`; an argument (`<url>`) is not an option and is left out. */
function optionNames(given: readonly GivenFlag[]): string[] {
  return given.map((g) => g.flag).filter((flag) => !flag.startsWith('<'));
}

/** The commands that print no run banner and no closing box, so a terminal gets a header and a result line from the session itself (D349). */
const HEADED_COMMANDS: ReadonlySet<string> = new Set(['plan', 'review', 'analyze', 'auth from-chrome', 'auth login']);

const LINE_PREFIXES = [
  ['warning: ', 'warning'],
  ['error: ', 'error'],
] as const;

/** The most distinct warning and error texts remembered to log each once; past it a text is passed on as it comes (the log has its own caps). */
const MAX_REMEMBERED_TEXTS = 2000;

/**
 * The log, with each `warning` and `error` text let through once: a warning that was printed as a line and is also in the
 * report's list is one entry of the log, not two. What is printed is not touched.
 */
function logOnce(log: RunLog): RunLog {
  const seen = new Set<string>();
  return {
    ...log,
    event(e) {
      if ((e.event === 'warning' || e.event === 'error') && typeof e.text === 'string') {
        const key = `${e.event}\u0000${e.text}`;
        if (seen.has(key)) return;
        if (seen.size < MAX_REMEMBERED_TEXTS) seen.add(key);
      }
      log.event(e);
    },
  };
}

/** Logs each complete line of `text` that starts with `warning: ` or `error: `, with the rest of the line. The log redacts it. */
function logLines(log: RunLog, text: string): void {
  const lines = text.split('\n');
  // the last piece has no newline after it: it is not a complete line
  lines.pop();
  for (const line of lines) {
    for (const [prefix, event] of LINE_PREFIXES) {
      if (line.startsWith(prefix)) log.event({ event, text: line.slice(prefix.length) });
    }
  }
}

/** `{ columns: n }` when the terminal said a number, else nothing (an exact-optional property is left out, not undefined). */
function optionalSize<K extends 'columns' | 'rows'>(key: K, value: number | undefined): { [P in K]?: number } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: number });
}

/**
 * The wrapped stderr of the rich layout: each complete line goes through `styleLine` and then `emit` (with its line end). Text
 * after the last line end of a write is held and put in front of the next write; `flush` writes what is still held to `raw` as
 * it is, with no line end added.
 */
function styledStderr(style: Style, emit: (text: string) => void, raw: (text: string) => void): { write(text: string): void; flush(): void } {
  let held = '';
  return {
    write(text) {
      const all = held + text;
      const end = all.lastIndexOf('\n');
      held = all.slice(end + 1);
      if (end < 0) return;
      emit(`${all.slice(0, end).split('\n').map((line) => styleLine(line, style)).join('\n')}\n`);
    },
    flush() {
      if (held === '') return;
      const rest = held;
      held = '';
      raw(rest);
    },
  };
}

/** The text of a `round` event, as the plain layout's progress line says it. */
function roundLine(event: Extract<RunEvent, { type: 'round' }>): string {
  return `round ${event.round}: ${event.pages} new ${event.pages === 1 ? 'page' : 'pages'}`;
}

interface Terminal {
  /** `text` (whole lines, each with its line end) above the live area when it is up, else straight to the terminal */
  emit(text: string): void;
  /** `text` as it is, no line end added: what a partial last line leaves */
  raw(text: string): void;
  event(event: RunEvent): void;
  banner(input: BannerInput): void;
  stop(): void;
}

/**
 * The rich layout's one stream to the terminal. Every byte goes through `out`; while the live area is up a line goes through
 * its `print`, so the erase counts only the frame, and after `stop` a line is written as it is (the area then ignores calls).
 * The area is made at the first pass, so a command that runs no pass never has a timer.
 */
function richTerminal(args: { out: TtyOut; ticker: Ticker; now: () => number; style: Style; size: () => { columns?: number; rows?: number } }): Terminal {
  const { out, style } = args;
  let live: LiveArea | null = null;
  let stopped = false;
  // a crawl says so with a `round` event before its first pass
  let crawl = false;
  const emit = (text: string): void => {
    if (live !== null && !stopped) live.print(text.endsWith('\n') ? text.slice(0, -1) : text);
    else out.write(text);
  };
  const area = (): LiveArea => (live ??= createLiveArea({ out, ticker: args.ticker, now: args.now, style, crawl, size: args.size }));
  return {
    emit,
    raw: (text) => out.write(text),
    event(event) {
      if (event.type === 'round') {
        crawl = true;
        emit(`${style.tone('dim', fitLine(roundLine(event), style))}\n`);
        return;
      }
      if (!stopped) area().onEvent(event);
      if (event.type === 'pass-end') emit(`${renderPassLine(event, style)}\n`);
    },
    banner: (input) => emit(`${renderBanner(input, style).join('\n')}\n`),
    stop() {
      stopped = true;
      live?.stop();
    },
  };
}

/** What the parts of one session share while it is set up: the user's name for the log's file name, and where a line of the session goes. */
interface SessionLines {
  /** the user's name for the log's own file name: set by the command once it has a config (`useConfig`), for none before */
  logUser: string | null;
  /** where a line of the session itself goes: the terminal's one stream once the rich layout has it */
  write: (text: string) => void;
}

/** The run log of a session: opened (it touches nothing yet), with each warning and error text let through once. */
function openSessionLog(io: Io, opts: GlobalOptions, deps: SessionDeps, now: () => number, startMs: number, lines: SessionLines): RunLog {
  const where = logDirFor(io.env, io.platform);
  return logOnce(openRunLog({
    dir: where.dir,
    ...('why' in where && where.why !== undefined ? { why: where.why } : {}),
    newId: deps.newId ?? (() => newRunId(new Date(startMs), lines.logUser)),
    now,
    // not printed with --quiet, and not logged: the log is what is off
    warn: (line) => {
      if (opts.quiet !== true) lines.write(`warning: ${line}\n`);
    },
    platform: io.platform,
    uid: io.uid,
  }));
}

/** How this command shows itself on stderr, decided once when it starts (D340). */
function modeFor(io: Io, opts: GlobalOptions & { json?: boolean }): UiMode {
  return uiMode({
    env: io.env,
    stderrIsTTY: io.stderrIsTTY === true,
    platform: io.platform,
    ...(opts.json === true ? { json: true } : {}),
    ...(opts.quiet === true ? { quiet: true } : {}),
    ...optionalSize('columns', io.stderrColumns?.()),
    ...optionalSize('rows', io.stderrRows?.()),
  });
}

/** Logs the `start` of the command, and arranges for the config file it runs as to be logged when it is used. */
function logStart(log: RunLog, io: Io, opts: GlobalOptions, command: string, deps: SessionDeps): void {
  // the file that this command line runs as its config goes to the log when it is used, whatever `--quiet` hides on the terminal
  if (io.invocation !== undefined) io.invocation.onConfigFile = (file, found) => log.event({ event: 'config', dir: dirname(file), found });
  log.event({
    event: 'start',
    command,
    flags: optionNames(deps.given ?? []),
    tool: cliVersion(),
    node: process.version,
    os: { platform: io.platform, release: release(), arch: arch() },
    cwd: resolve(io.cwd, opts.cwd ?? '.'),
  });
}

/** The rich layout's terminal for a terminal that shows it, else null. */
function terminalFor(io: Io, deps: SessionDeps, mode: UiMode, style: Style, now: () => number): Terminal | null {
  if (mode.layout !== 'rich') return null;
  return richTerminal({
    out: deps.out ?? { write: (text) => io.err(text) },
    ticker: deps.ticker ?? intervalTicker,
    now,
    style,
    size: () => ({ ...optionalSize('columns', io.stderrColumns?.()), ...optionalSize('rows', io.stderrRows?.()) }),
  });
}

/** What may not reach the terminal: the values the session was told, masked in each text on its way there. */
function screenMask(): { hide(secrets: readonly string[]): void; mask: Scrub } {
  let known: string[] = [];
  let mask: Scrub = (text) => text;
  return {
    hide: (secrets) => {
      known = [...new Set([...known, ...secrets])];
      mask = scrubberFor(known);
    },
    mask: (text) => mask(text),
  };
}

/** The session a command's body gets: its `err` also logs, and its events go to the log first and then to the terminal. */
function sessionOf(io: Io, log: RunLog, mode: UiMode, style: Style, terminal: Terminal | null, stderr: { write(text: string): void }, lines: SessionLines): Session {
  const screen = screenMask();
  return {
    io: {
      ...io,
      err: (text) => {
        const shown = screen.mask(text);
        stderr.write(shown);
        logLines(log, shown);
      },
    },
    log,
    mode,
    style,
    onEvent: (event) => {
      // the log first: a listener of the terminal that throws must not cost the log an event
      log.event(fromRunEvent(event));
      // masked before the terminal fits it to its width, so that no cut leaves a part of a value
      terminal?.event(scrubDeep(event, screen.mask));
    },
    banner: (input) => terminal?.banner(scrubDeep(input, screen.mask)),
    stopLive: () => terminal?.stop(),
    setRunUser: (user) => {
      lines.logUser = user;
    },
    hide: screen.hide,
  };
}

/**
 * Does what `guarded` does (the same error lines, exit 2), and around it: opens the run log (which touches nothing yet), logs
 * `start`, and in `finally` logs `end` with the exit code (D344). Only the names of the options are logged, never a value.
 */
export async function withSession(
  io: Io,
  opts: GlobalOptions & { json?: boolean },
  command: (typeof LOGGED_COMMANDS)[number],
  body: (session: Session) => Promise<number>,
  deps: SessionDeps = {},
): Promise<number> {
  const now = deps.now ?? Date.now;
  const startMs = now();
  const lines: SessionLines = { logUser: null, write: (text) => io.err(text) };
  const log = openSessionLog(io, opts, deps, now, startMs, lines);
  const mode = modeFor(io, opts);
  const style = styleFor(mode, () => io.stderrColumns?.());
  const terminal = terminalFor(io, deps, mode, style, now);
  if (terminal !== null) lines.write = terminal.emit;
  const stderr = terminal !== null ? styledStderr(style, terminal.emit, terminal.raw) : { write: (text: string) => io.err(text), flush: () => {} };
  const session = sessionOf(io, log, mode, style, terminal, stderr, lines);
  logStart(log, io, opts, command, deps);
  const headed = terminal !== null && HEADED_COMMANDS.has(command);
  if (headed) session.banner({ version: cliVersion(), command });
  let code = 2;
  try {
    // the area is erased before `guarded` prints an error line, so that line stays under no frame
    code = await guarded(session.io, opts, async () => {
      try {
        return await body(session);
      } finally {
        session.stopLive();
      }
    });
  } finally {
    session.stopLive();
    // a partial last line is never lost
    stderr.flush();
    const elapsedMs = now() - startMs;
    try {
      // a log first opened here may warn: that line comes before the result line, which is the last thing printed (D349)
      log.end(code);
    } finally {
      if (headed && terminal !== null) terminal.emit(`${renderResultLine(code, elapsedMs, style)}\n`);
    }
  }
  return code;
}

/** Keeps the values of this config out of every line of the log, from now on and in what is held back, and off the terminal. Never throws. */
export function addConfigSecrets(session: Session | undefined, config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): void {
  if (session === undefined) return;
  try {
    const secrets = knownSecrets(config, env);
    session.log.addSecrets(secretForms(secrets));
    session.hide(secrets);
  } catch {
    // a log that cannot learn the secrets never costs the command an exit code
  }
}

/**
 * What a command with no run folder does as soon as it has a config: its secrets stay out of the log, `logs.keep` is the limit,
 * and the log's own file name carries the user's short name unless `runIdHost` is off (D339, D409).
 */
export function useConfig(session: Session | undefined, config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): void {
  if (session === undefined) return;
  addConfigSecrets(session, config, env);
  session.log.setKeep(config.logs.keep);
  session.setRunUser(runUser(config, env));
}
