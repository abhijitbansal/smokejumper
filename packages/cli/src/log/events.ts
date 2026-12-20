import { capDeep, redactDeep, REDACTED } from '@smokejumper/core';
import type { GitReason, Report, RunApp, RunEvent, RunGit } from '@smokejumper/core';

/** Every log file starts with these bytes: `pruneLogs` removes only a file that does (D343). */
export const LOG_HEAD = '{"log":"smokejumper","v":1,';

/**
 * What a log line can hold. There is no field for a header, a cookie, a state file's content, a request or response body, a
 * finding's message or page text: what the log can hold is what this type allows (D343). `start` has no id, the file's name is it.
 */
export type LogEvent =
  | { event: 'start'; command: string; flags: string[]; tool: string; node: string; os: { platform: string; release: string; arch: string }; cwd: string }
  | { event: 'run'; runId: string; runRef: string; runDir: string; mode: 'crawl' | 'run'; baseURL: string; git: RunGit | null; gitReason?: GitReason }
  | { event: 'round'; round: number; pages: number }
  | { event: 'pass-start'; label: string; route: string; url: string; width: number; kind: 'page' | 'flows' }
  | { event: 'pass-end'; label: string; route: string; url: string; width: number; kind: 'page' | 'flows'; outcome: string; findings: number; ms: number }
  | { event: 'finding'; id: string; source: string; severity: string; gating: boolean; status: string; route: string; url: string; viewports: number[]; ruleId?: string }
  | { event: 'warning'; text: string }
  | { event: 'error'; text: string }
  | { event: 'result'; verdict: 'PASS' | 'FAIL' | 'INCOMPLETE'; exitCode: number; findings: number; gating: number; report: string; app?: RunApp }
  | { event: 'truncated'; dropped: number }
  | { event: 'end'; exitCode: number; ms: number; passes: number };

/** The longest a string of a line is, before the cap (`capText`) cuts it and says how much it left out. */
export const MAX_LOG_TEXT = 500;
/**
 * The longest a string of an event is while it is held in memory before `adopt`. It is far above `MAX_LOG_TEXT` and above any
 * secret of a header, so a secret added later still stands whole inside the part that is kept; it bounds the memory of the held events.
 */
export const MAX_HELD_TEXT = 8192;
/** The most entries of an array of a line (`flags`, `viewports`). */
export const MAX_LOG_ITEMS = 256;
/** A secret shorter than this is not replaced by its value: a short text would be taken out of every line that holds it. */
export const MIN_SECRET_LENGTH = 8;

/** A copy of `value` with `change` applied to every string in it (object keys are kept as they are). */
function mapStrings<T>(value: T, change: (text: string) => string): T {
  if (typeof value === 'string') return change(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => mapStrings(item, change)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)])) as T;
  }
  return value;
}

/** `text` with each of `secrets` (longest first) replaced by its literal text; `split`/`join` takes it as text, never as a pattern. */
function removeSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) out = out.split(secret).join(REDACTED);
  return out;
}

const items = <T>(list: readonly T[]): T[] => list.slice(0, MAX_LOG_ITEMS);

/**
 * The event with the fields its type names and no others, each one picked by name (also inside `git`, `app` and `os`), and the
 * arrays cut to MAX_LOG_ITEMS. The type is checked by the compiler only: an object that is wider than its type (held in a
 * variable, or built with a spread) still logs the named fields and nothing else. `null` for an event of a type that is not
 * listed here.
 */
function pick(e: LogEvent): LogEvent | null {
  switch (e.event) {
    case 'start':
      return {
        event: 'start', command: e.command, flags: items(e.flags), tool: e.tool, node: e.node,
        os: { platform: e.os.platform, release: e.os.release, arch: e.os.arch }, cwd: e.cwd,
      };
    case 'run':
      return {
        event: 'run', runId: e.runId, runRef: e.runRef, runDir: e.runDir, mode: e.mode, baseURL: e.baseURL,
        git: e.git === null ? null : { commit: e.git.commit, branch: e.git.branch, dirty: e.git.dirty, changedFiles: e.git.changedFiles },
        ...(e.gitReason === undefined ? {} : { gitReason: e.gitReason }),
      };
    case 'round':
      return { event: 'round', round: e.round, pages: e.pages };
    case 'pass-start':
      return { event: 'pass-start', label: e.label, route: e.route, url: e.url, width: e.width, kind: e.kind };
    case 'pass-end':
      return {
        event: 'pass-end', label: e.label, route: e.route, url: e.url, width: e.width, kind: e.kind,
        outcome: e.outcome, findings: e.findings, ms: e.ms,
      };
    case 'finding':
      return {
        event: 'finding', id: e.id, source: e.source, severity: e.severity, gating: e.gating, status: e.status,
        route: e.route, url: e.url, viewports: items(e.viewports),
        ...(e.ruleId === undefined ? {} : { ruleId: e.ruleId }),
      };
    case 'warning':
      return { event: 'warning', text: e.text };
    case 'error':
      return { event: 'error', text: e.text };
    case 'result':
      return {
        event: 'result', verdict: e.verdict, exitCode: e.exitCode, findings: e.findings, gating: e.gating, report: e.report,
        ...(e.app === undefined ? {} : { app: { version: e.app.version, source: e.app.source } }),
      };
    case 'truncated':
      return { event: 'truncated', dropped: e.dropped };
    case 'end':
      return { event: 'end', exitCode: e.exitCode, ms: e.ms, passes: e.passes };
    default:
      return null;
  }
}

/**
 * What is kept of an event that waits in memory: its named fields (see `pick`) and each string cut to MAX_HELD_TEXT, so a
 * held buffer is bounded in size and not only in count. Redaction waits for the line, because a secret may be added before then.
 * `null` for an event of a type that is not listed: it is not kept.
 */
export function boundEvent(event: LogEvent): LogEvent | null {
  const picked = pick(event);
  if (picked === null) return null;
  return mapStrings(picked, (text) => (text.length > MAX_HELD_TEXT ? text.slice(0, MAX_HELD_TEXT) : text));
}

/**
 * One line with its "\n": `{"log":"smokejumper","v":1,"t":"<ISO time>",...event}`. Only the fields the type names are written
 * (`pick`), so the head keys cannot be overwritten. Every string of the event first has each entry of `secrets` (those of
 * MIN_SECRET_LENGTH characters or more, longest first) replaced by `REDACTED`, then goes through `redactDeep` and
 * `capDeep(…, MAX_LOG_TEXT)`. An event of a type that is not listed is a bug of the caller: it throws.
 */
export function logLine(event: LogEvent, timeMs: number, secrets: readonly string[] = []): string {
  const picked = pick(event);
  if (picked === null) throw new TypeError('not a log event');
  const known = [...new Set(secrets)].filter((s) => s.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length);
  const clean = capDeep(redactDeep(mapStrings(picked, (text) => removeSecrets(text, known))), MAX_LOG_TEXT);
  return `${JSON.stringify({ log: 'smokejumper', v: 1, t: new Date(timeMs).toISOString(), ...clean })}\n`;
}

/** The log line of a run event: `durationMs` becomes `ms`, the counters (`finished`, `scheduled`) are dropped. Each field is named, so a field added to `RunEvent` is not logged by accident. */
export function fromRunEvent(event: RunEvent): LogEvent {
  switch (event.type) {
    case 'round':
      return { event: 'round', round: event.round, pages: event.pages };
    case 'pass-start':
      return { event: 'pass-start', label: event.label, route: event.route, url: event.url, width: event.width, kind: event.kind };
    case 'pass-end':
      return {
        event: 'pass-end', label: event.label, route: event.route, url: event.url, width: event.width, kind: event.kind,
        outcome: event.outcome, findings: event.findings, ms: event.durationMs,
      };
  }
}

/** One `finding` event for each finding of the built report (already redacted); no message, selector or evidence. `ruleId` comes from `details.ruleId` when it is a string. */
export function findingEvents(report: Report): LogEvent[] {
  return report.findings.map((f): LogEvent => {
    const ruleId = f.details?.['ruleId'];
    return {
      event: 'finding', id: f.id, source: f.source, severity: f.severity, gating: f.gating, status: f.status,
      route: f.route, url: f.url, viewports: [...f.viewports],
      ...(typeof ruleId === 'string' ? { ruleId } : {}),
    };
  });
}
