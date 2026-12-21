import { capDeep, redactDeep, REDACTED } from '@smokejumper/core';
import type { GitReason, Report, RunApp, RunEvent, RunGit } from '@smokejumper/core';
import { withoutTerminalControls } from '../text';

/** Every log file starts with these bytes: `pruneLogs` removes only a file that does (D343). */
export const LOG_HEAD = '{"log":"smokejumper","v":1,';

/**
 * What a log line can hold. There is no field for a header, a cookie, a state file's content, a request or response body, a
 * finding's message or page text: what the log can hold is what this type allows (D343). `start` has no id, the file's name is it.
 */
export type LogEvent =
  | { event: 'start'; command: string; flags: string[]; tool: string; node: string; os: { platform: string; release: string; arch: string }; cwd: string }
  | { event: 'config'; dir: string; found: 'cwd' | 'above' | 'flag' }
  | { event: 'run'; runId: string; runRef: string; runDir: string; mode: 'crawl' | 'run'; baseURL: string; git: RunGit | null; gitReason?: GitReason }
  | { event: 'round'; round: number; pages: number }
  | { event: 'pass-start'; label: string; route: string; url: string; width: number; kind: 'page' | 'flows' }
  | { event: 'pass-end'; label: string; route: string; url: string; width: number; kind: 'page' | 'flows'; outcome: string; findings: number; ms: number }
  | { event: 'finding'; id: string; source: string; severity: string; gating: boolean; status: string; route: string; url: string; viewports: number[]; ruleId?: string }
  | { event: 'warning'; text: string }
  | { event: 'error'; text: string }
  | { event: 'result'; verdict: 'PASS' | 'FAIL' | 'INCOMPLETE'; exitCode: number; findings: number; gating: number; report: string; app?: RunApp }
  | { event: 'truncated'; dropped?: number }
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

/**
 * A field read as the type it is declared with. The compiler checks the type; at run time the value may be anything (an
 * any-typed `detail` put under a string field), and an object that reached the line would be walked whole: its keys are neither
 * redacted nor cut and there is no bound on how many. So a field is a string, a finite number or a boolean, or what an empty one
 * of that type is, and never an object.
 */
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const bool = (v: unknown): boolean => v === true;
/** the entries of an array, cut to MAX_LOG_ITEMS and each read by `read`; what is not an array is an empty one */
const list = <T>(v: unknown, read: (item: unknown) => T): T[] => (Array.isArray(v) ? v.slice(0, MAX_LOG_ITEMS).map(read) : []);
/** an object whose fields are read by name; what is not an object has none */
const fields = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

type EventOf<T extends LogEvent['event']> = Extract<LogEvent, { event: T }>;

function pickStart(f: Record<string, unknown>): EventOf<'start'> {
  const os = fields(f['os']);
  return {
    event: 'start', command: str(f['command']), flags: list(f['flags'], str), tool: str(f['tool']), node: str(f['node']),
    os: { platform: str(os['platform']), release: str(os['release']), arch: str(os['arch']) }, cwd: str(f['cwd']),
  };
}

function pickRun(f: Record<string, unknown>): EventOf<'run'> {
  const git = f['git'] !== null && typeof f['git'] === 'object' ? fields(f['git']) : null;
  return {
    event: 'run', runId: str(f['runId']), runRef: str(f['runRef']), runDir: str(f['runDir']), mode: str(f['mode']) as 'crawl' | 'run',
    baseURL: str(f['baseURL']),
    git: git === null ? null : {
      commit: str(git['commit']), branch: typeof git['branch'] === 'string' ? git['branch'] : null,
      dirty: typeof git['dirty'] === 'boolean' ? git['dirty'] : null,
      changedFiles: typeof git['changedFiles'] === 'number' && Number.isFinite(git['changedFiles']) ? git['changedFiles'] : null,
      // the count of git-lfs files left out of `changedFiles`: a positive whole number, as the report holds it, or absent
      ...(typeof git['notCompared'] === 'number' && Number.isInteger(git['notCompared']) && git['notCompared'] >= 1 ? { notCompared: git['notCompared'] } : {}),
    },
    ...(f['gitReason'] === undefined ? {} : { gitReason: str(f['gitReason']) as GitReason }),
  };
}

function pickResult(f: Record<string, unknown>): EventOf<'result'> {
  const app = fields(f['app']);
  return {
    event: 'result', verdict: str(f['verdict']) as 'PASS' | 'FAIL' | 'INCOMPLETE', exitCode: num(f['exitCode']),
    findings: num(f['findings']), gating: num(f['gating']), report: str(f['report']),
    ...(f['app'] === undefined || f['app'] === null ? {} : { app: { version: str(app['version']), source: str(app['source']) as RunApp['source'] } }),
  };
}

/**
 * The event with the fields its type names and no others, each one picked by name (also inside `git`, `app` and `os`), each
 * read as the type it is declared with (`str`, `num`, `bool`: an object where a string belongs is an empty string) and the
 * arrays cut to MAX_LOG_ITEMS. The type is checked by the compiler only: an object that is wider than its type (held in a
 * variable, or built with a spread) or a field that holds another type still logs the named fields as their own type and
 * nothing else. A missing field is an empty one, and a value that is not an object, or has no listed type, gives `null`.
 */
export function pickEvent(e: LogEvent): LogEvent | null {
  // each case reads the fields by name from `f`, so a field that is missing or of another type is read as its own type
  const f = fields(e);
  switch (f['event']) {
    case 'start':
      return pickStart(f);
    case 'config':
      // the folder of the config the command ran, and how it was found: in the working directory, above it, or named with --config.
      // The file name is left out: the leak test of the run setup keeps `smokejumper.config.*` out of every log.
      return { event: 'config', dir: str(f['dir']), found: str(f['found']) as 'cwd' | 'above' | 'flag' };
    case 'run':
      return pickRun(f);
    case 'round':
      return { event: 'round', round: num(f['round']), pages: num(f['pages']) };
    case 'pass-start':
      return {
        event: 'pass-start', label: str(f['label']), route: str(f['route']), url: str(f['url']), width: num(f['width']),
        kind: str(f['kind']) as 'page' | 'flows',
      };
    case 'pass-end':
      return {
        event: 'pass-end', label: str(f['label']), route: str(f['route']), url: str(f['url']), width: num(f['width']),
        kind: str(f['kind']) as 'page' | 'flows', outcome: str(f['outcome']), findings: num(f['findings']), ms: num(f['ms']),
      };
    case 'finding':
      return {
        event: 'finding', id: str(f['id']), source: str(f['source']), severity: str(f['severity']), gating: bool(f['gating']),
        status: str(f['status']), route: str(f['route']), url: str(f['url']), viewports: list(f['viewports'], num),
        ...(f['ruleId'] === undefined ? {} : { ruleId: str(f['ruleId']) }),
      };
    case 'warning':
      return { event: 'warning', text: str(f['text']) };
    case 'error':
      return { event: 'error', text: str(f['text']) };
    case 'result':
      return pickResult(f);
    case 'truncated':
      // `dropped` is the count of events left out; the marker of a cut that is still going on has none
      return f['dropped'] === undefined ? { event: 'truncated' } : { event: 'truncated', dropped: num(f['dropped']) };
    case 'end':
      return { event: 'end', exitCode: num(f['exitCode']), ms: num(f['ms']), passes: num(f['passes']) };
    default:
      return null;
  }
}

/**
 * A copy of an event with each string cut to MAX_HELD_TEXT and copied flat, for an event that waits in memory: a held buffer is
 * bounded in size and not only in count. A cut string (`slice`) is a view of the whole string it was cut from, which it keeps
 * alive, so each string is copied out through a buffer: what is held is then the 8192 characters and not their parent. Only a
 * held event is cut: a line that is written at once is cut by the line cap alone, after the secrets are removed. Redaction
 * waits for the line, because a secret may be added before then. UTF-16 keeps every code unit as it is, a lone surrogate too.
 */
export function cutEvent(event: LogEvent): LogEvent {
  return mapStrings(event, (text) => Buffer.from(text.length > MAX_HELD_TEXT ? text.slice(0, MAX_HELD_TEXT) : text, 'utf16le').toString('utf16le'));
}

/** The characters of every string of an event (its type name too): what it adds to the held text of the log. */
export function textSize(event: LogEvent): number {
  let size = 0;
  mapStrings(event, (text) => {
    size += text.length;
    return text;
  });
  return size;
}

/**
 * One line with its "\n": `{"log":"smokejumper","v":1,"t":"<ISO time>",...event}`. Only the fields the type names are written
 * (`pickEvent`), so the head keys cannot be overwritten. Every string of the event first has each entry of `secrets` (those of
 * MIN_SECRET_LENGTH characters or more, longest first) replaced by `REDACTED`, then loses the DEL, C1 and bidi controls that
 * JSON does not escape (`withoutTerminalControls`; the secrets are removed again after it), then goes through `redactDeep` and
 * `capDeep(…, MAX_LOG_TEXT)`. An event of a type that is not listed is a bug of the caller: it throws.
 */
export function logLine(event: LogEvent, timeMs: number, secrets: readonly string[] = []): string {
  const picked = pickEvent(event);
  if (picked === null) throw new TypeError('not a log event');
  const known = [...new Set(secrets)].filter((s) => s.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length);
  // A control that a secret holds or that splits one is gone after the strip, so the secrets are removed on both sides of it
  const plain = (text: string): string => removeSecrets(withoutTerminalControls(removeSecrets(text, known)), known);
  const clean = capDeep(redactDeep(mapStrings(picked, plain)), MAX_LOG_TEXT);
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
