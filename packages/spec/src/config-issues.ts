// The message for what the schema refuses in a config. It never echoes a secret: nothing under `http` or `apiOrigins`, and no
// value that came from `${...}` (design 2026-12-21-yaml-config).
import type { z } from 'zod';
import { settingId } from './config-yaml';
import { ConfigError } from './errors';
import { shownName, shownPath } from './shown-name';

type Issue = z.ZodError['issues'][number];

/** What an issue of the schema is said as: the setting and the words. */
interface Said {
  path: string;
  problem: string;
}

const notFromEnv = (what: string): string => `${what} cannot come from the environment (\${...} always gives text); write it in the file`;
const HIDDEN = 'the value from ${...} is not one this setting accepts (it is not shown)';
/** Said for a path setting, without the value: it would carry the character onto the terminal. */
export const PATH_HOLDS_CONTROL = 'a path cannot hold a line break or another control character';

/** What a setting takes when it takes no text, or null. */
function takes(issue: Issue): string | null {
  if (issue.code === 'invalid_type') {
    if (issue.expected === 'boolean') return 'true or false';
    return issue.expected === 'number' || issue.expected === 'int' ? 'a number' : null;
  }
  if (issue.code !== 'invalid_value') return null;
  return issue.values.every((value) => typeof value === 'boolean') ? 'true or false' : null;
}

/**
 * The words for a custom issue of `viewports` or `ignore`, whose own text may quote a value, when a value of the same screen list
 * (two screens are named in one message) or of the same ignore entry came from `${...}`; null otherwise.
 */
function hidden(issue: Issue, fromEnv: ReadonlySet<string>): Said | null {
  const [section, index] = issue.path;
  if (issue.code !== 'custom' || (section !== 'viewports' && section !== 'ignore')) return null;
  const under = section === 'viewports' ? [section] : [section, String(index)];
  const prefix = settingId(under).slice(0, -1);
  if (![...fromEnv].some((id) => id.startsWith(prefix))) return null;
  const size = ['width', 'height'].find((key) => fromEnv.has(settingId([section, String(index), key])));
  if (section === 'viewports' && size !== undefined) return { path: `viewports.${String(index)}.${size}`, problem: notFromEnv('a number') };
  return { path: shownPath(issue.path), problem: HIDDEN };
}

/** The words of the schema for a key it does not know quote that key, so they are written here with the key as it may be named. */
function words(issue: Issue): string {
  if (issue.code !== 'unrecognized_keys') return issue.message;
  return `Unrecognized key${issue.keys.length > 1 ? 's' : ''}: ${issue.keys.map((key) => `"${shownName(key)}"`).join(', ')}`;
}

function said(issue: Issue, value: unknown, fromEnv: ReadonlySet<string>): Said {
  const masked = hidden(issue, fromEnv);
  if (masked !== null) return masked;
  const path = shownPath(issue.path);
  const what = fromEnv.has(settingId(issue.path)) ? takes(issue) : null;
  if (what !== null) return { path, problem: notFromEnv(what) };
  const isNotText = issue.code === 'invalid_type' && issue.expected === 'string' && (typeof value === 'number' || typeof value === 'boolean');
  return { path, problem: isNotText ? 'must be text; put it in quotes' : words(issue) };
}

/** The value of the file at the path of an issue, by its own keys only. */
function valueAt(data: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>((at, key) => (typeof at === 'object' && at !== null && Object.hasOwn(at, key) ? (at as Record<PropertyKey, unknown>)[key] : undefined), data);
}

/** The error for the first schema issue (and the other header issues after it), never echoing a secret. */
export function schemaError(error: z.ZodError, data: Record<string, unknown>, where: string, fromEnv: ReadonlySet<string>): ConfigError {
  const issue = error.issues[0]!;
  const value = valueAt(data, issue.path);
  if (value === undefined) return new ConfigError(`${where}: missing required config key "${shownPath(issue.path)}"`);
  const { path, problem } = said(issue, value, fromEnv);
  // http holds secrets (header values, a password) and an apiOrigins entry may carry user info: neither is echoed. An instruction of review may be long, and its message says what is wrong with it
  const isSecret = issue.path[0] === 'http' || issue.path[0] === 'apiOrigins' || issue.path[0] === 'review' || fromEnv.has(settingId(issue.path));
  const got = typeof value === 'string' && !isSecret && issue.message !== PATH_HOLDS_CONTROL ? ` (got "${value}")` : '';
  // a config with several bad headers is fixed in one pass: the other header issues follow, each naming its key and
  // never a value (the messages do not hold one)
  const inHeaders = (i: { path: PropertyKey[] }): boolean => i.path[0] === 'http' && i.path[1] === 'headers';
  const others = inHeaders(issue) ? error.issues.slice(1).filter(inHeaders) : [];
  const also = others.map((i) => `; also invalid config key "${shownPath(i.path)}": ${said(i, valueAt(data, i.path), fromEnv).problem}`).join('');
  return new ConfigError(`${where}: invalid config key "${path}": ${problem}${got}${also}`);
}
