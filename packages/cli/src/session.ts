import { arch, release } from 'node:os';
import { resolve } from 'node:path';
import { newRunId, type RunEvent } from '@smokejumper/core';
import type { ResolvedConfig } from '@smokejumper/spec';
import { guarded, type GlobalOptions } from './commands/shared';
import type { Io } from './io';
import { logDirFor } from './log/dir';
import { fromRunEvent } from './log/events';
import { openRunLog, type RunLog } from './log/run-log';
import { knownSecrets } from './log/secrets';
import { cliVersion } from './version';

/** The commands that write a run log. The others read a run, or set a project up (D344). */
export const LOGGED_COMMANDS = ['run', 'crawl', 'baseline', 'plan', 'review', 'analyze', 'auth from-chrome', 'auth login'] as const;

export interface Session {
  /** the caller's io with `err` wrapped: what is printed is unchanged, and a `warning: ` or `error: ` line is also logged */
  io: Io;
  log: RunLog;
  /** a typed event of the run, to the log */
  onEvent(event: RunEvent): void;
}

export interface SessionDeps {
  now?: () => number;
  /** the id of a log with no run folder: by default `newRunId` with the time the command started. The log calls it only at `end`. */
  newId?: () => string;
}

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
  const where = logDirFor(io.env, io.platform);
  const log = logOnce(openRunLog({
    dir: where.dir,
    ...('why' in where && where.why !== undefined ? { why: where.why } : {}),
    newId: deps.newId ?? (() => newRunId(new Date(startMs))),
    now,
    // not printed with --quiet, and not logged: the log is what is off
    warn: (line) => {
      if (opts.quiet !== true) io.err(`warning: ${line}\n`);
    },
    platform: io.platform,
    uid: io.uid,
  }));
  const session: Session = {
    io: {
      ...io,
      err: (text) => {
        io.err(text);
        logLines(log, text);
      },
    },
    log,
    onEvent: (event) => log.event(fromRunEvent(event)),
  };
  log.event({
    event: 'start',
    command,
    flags: Object.entries(opts).filter(([, value]) => value !== undefined).map(([name]) => name),
    tool: cliVersion(),
    node: process.version,
    os: { platform: io.platform, release: release(), arch: arch() },
    cwd: resolve(io.cwd, opts.cwd ?? '.'),
  });
  let code = 2;
  try {
    code = await guarded(session.io, opts, () => body(session));
  } finally {
    log.end(code);
  }
  return code;
}

/** Keeps the values of this config out of every line of the log, from now on and in what is held back. Never throws. */
export function addConfigSecrets(session: Session | undefined, config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): void {
  if (session === undefined) return;
  try {
    session.log.addSecrets(knownSecrets(config, env));
  } catch {
    // a log that cannot learn the secrets never costs the command an exit code
  }
}

/** What a command with no run folder does as soon as it has a config: its secrets stay out of the log, and `logs.keep` is the limit. */
export function useConfig(session: Session | undefined, config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): void {
  if (session === undefined) return;
  addConfigSecrets(session, config, env);
  session.log.setKeep(config.logs.keep);
}
