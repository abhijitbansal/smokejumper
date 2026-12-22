// The text of a YAML config and an environment, turned into plain settings (design 2026-12-21-yaml-config, D428). Loading runs
// no code. No message holds a line or a value of the file or of the environment: the parser's own messages quote the file, so
// each problem is worded here, from the parser's code and a position.
import { isAlias, isScalar, LineCounter, parseDocument, visit, type YAMLError } from 'yaml';
import { ConfigError } from './errors';
import { LOOKS_LIKE_A_PAIR, shownPath, withReasons } from './shown-name';

export type ConfigEnv = Readonly<Record<string, string | undefined>>;

export interface YamlSettings {
  data: Record<string, unknown>;
  /** The settings whose text holds a value of `${...}`, each as `settingId` of its path: no message prints such a value. */
  fromEnv: ReadonlySet<string>;
}

/** One name for the path of a setting; a key may hold a dot (a header name), so the parts are not joined by one. */
export const settingId = (path: readonly PropertyKey[]): string => JSON.stringify(path.map(String));

type Document = ReturnType<typeof parseDocument>;

/** What the loader says for each code of the parser. A code that is not here gets `UNKNOWN_PROBLEM`. */
const PARSER_PROBLEMS: Readonly<Partial<Record<YAMLError['code'], string>>> = {
  ALIAS_PROPS: 'an alias (*name) cannot have an anchor or a tag of its own',
  BAD_ALIAS: "an alias (*name) or an anchor (&name) is not written correctly; a glob that starts with * needs quotes: '**/login'",
  BAD_COLLECTION_TYPE: 'a tag does not fit the list or the settings it stands on; remove the tag',
  BAD_DIRECTIVE: 'a line that starts with % is a YAML directive that is not known; remove it',
  BAD_DQ_ESCAPE: 'a text in double quotes has a backslash that starts no known escape; use single quotes, or write the backslash twice',
  BAD_INDENT: 'the indentation does not fit the lines around it, or a [ ] or { } is not closed',
  BAD_PROP_ORDER: 'an anchor or a tag stands in the wrong place',
  BAD_SCALAR_START: 'a value cannot start with this character; put the value in quotes',
  BLOCK_AS_IMPLICIT_KEY: 'a key and its value must be on one line each: check for a second ": " on the line, or for a wrong indentation',
  BLOCK_IN_FLOW: 'inside [ ] or { } there can be no indented block',
  KEY_OVER_1024_CHARS: 'a key is over 1024 characters long; is a ":" missing?',
  MISSING_CHAR: 'a character is missing, such as a closing quote or bracket, a comma, or a space after ":"',
  MULTILINE_IMPLICIT_KEY: 'a key must be on one line; is the space after a ":" missing?',
  MULTIPLE_ANCHORS: 'a value has two anchors (&name)',
  MULTIPLE_DOCS: 'a second document starts here (---); a config is one document',
  MULTIPLE_TAGS: 'a value has two tags',
  NON_STRING_KEY: 'a key must be plain text',
  RESOURCE_EXHAUSTION: 'the file is nested too deeply',
  TAB_AS_INDENT: 'a tab is used to indent; use spaces',
  TAG_RESOLVE_FAILED: 'a tag (such as !!name) that is not part of plain YAML; remove it',
  UNEXPECTED_TOKEN: 'something stands where it is not expected; check the quotes, brackets and indentation',
};
const UNKNOWN_PROBLEM = 'this is not valid YAML here; check the quotes, brackets and indentation';

const ALIAS_TO_NOTHING = "a value that starts with * is a YAML alias, and no anchor has that name; a glob that starts with * needs quotes: '**/login'";
const TOO_MANY_ALIASES = 'the aliases (*name) of the file expand to too many values; write the values out';
const MAX_ALIASES = 100;
const MORE_ALIASES = `the file has more than ${MAX_ALIASES} aliases (*name); write the values out`;
/** More than a file of the size limit holds when every value is written out: only aliases can pass it. */
const MAX_VALUES = 200_000;
const ANCHOR_IN_ITSELF = 'an anchor (&name) is used inside its own value; write the values out';
const UNREADABLE = 'the file cannot be turned into settings; check its anchors (&name) and aliases (*name), and how deeply it is nested';

const DUPLICATE_KEY = 'the same key is written twice; keep one';
const EMPTY_NAME = 'a name (a key) cannot be empty';
const MERGE_KEY = 'merge keys (<<) are not supported; write the settings out';
const CONTROL_NAME = 'a name (a key) cannot hold a control character';
/** A character that moves the cursor, ends a line or ends a string. */
export const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/** What is wrong with a key of one block, or null. `seen` holds the keys before it, each as `toJS` writes it: `1` and `"1"` are one. */
function nameProblem(name: string, seen: ReadonlySet<string>): string | null {
  if (name === '') return EMPTY_NAME;
  if (name === '<<') return MERGE_KEY;
  if (CONTROL_CHARACTER.test(name)) return CONTROL_NAME;
  return seen.has(name) ? DUPLICATE_KEY : null;
}

/** `}` that closes a `${...}` are not brackets of YAML. */
const REFERENCE_SPAN = /\$\{[^}\n]*\}/g;
const FLOW_HINT = '; inside [ ] or { }, put quotes around ${...}';

/** True when the first `${` of the line at `line` stands inside `[ ]` or `{ }`: there the braces of a reference read as YAML. */
function isReferenceInFlow(lines: readonly string[], line: number): boolean {
  const at = lines[line - 1]?.indexOf('${') ?? -1;
  if (at === -1) return false;
  const before = [...lines.slice(0, line - 1), (lines[line - 1] as string).slice(0, at)].join('\n').replace(REFERENCE_SPAN, '');
  return (before.match(/[[{]/g)?.length ?? 0) > (before.match(/[\]}]/g)?.length ?? 0);
}

/** `line N, column M: <what>` for an offset of the text. */
type At = (offset: number | undefined, what: string) => string;

/** The first thing in the parsed document that stops it from being turned into settings, or null. */
function documentProblem(doc: Document, text: string, lines: LineCounter, at: At): string | null {
  const error = doc.errors[0] ?? doc.warnings[0];
  if (error !== undefined) {
    const inFlow = isReferenceInFlow(text.split('\n'), lines.linePos(error.pos[0]).line);
    return at(error.pos[0], `${PARSER_PROBLEMS[error.code] ?? UNKNOWN_PROBLEM}${inFlow ? FLOW_HINT : ''}`);
  }
  let problem: string | null = null;
  let aliases = 0;
  visit(doc, {
    // checked here and not by the parser, which compares values and not texts, one key with every other
    Map(_key, map) {
      const seen = new Set<string>();
      for (const { key } of map.items) {
        // a key that is no plain text is named by `Pair`
        if (!isScalar(key)) continue;
        const name = key.value === null ? '' : String(key.value);
        const what = nameProblem(name, seen);
        if (what !== null) {
          problem = at(key.range?.[0], what);
          return visit.BREAK;
        }
        seen.add(name);
      }
      return undefined;
    },
    // a key that is a list, a block or an alias would be turned into its own text, which holds values of the file
    Pair(_index, pair) {
      if (isScalar(pair.key)) return undefined;
      problem = at((pair.key as { range?: [number, number, number] } | null)?.range?.[0], 'a key must be plain text');
      return visit.BREAK;
    },
    Alias(_key, alias) {
      if (!isAlias(alias)) return undefined;
      // counted before it is resolved: each `resolve` walks the whole document
      aliases += 1;
      if (aliases <= MAX_ALIASES && alias.resolve(doc) !== undefined) return undefined;
      problem = at(alias.range?.[0], aliases > MAX_ALIASES ? MORE_ALIASES : ALIAS_TO_NOTHING);
      return visit.BREAK;
    },
  });
  return problem;
}

/** The document as JavaScript values. Throws a `ConfigError` for every problem, in our own words. */
function parsed(source: string, where: string): unknown {
  const text = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = new LineCounter();
  const at: At = (offset, what) => {
    const { line, col } = lines.linePos(offset ?? 0);
    return `line ${line}, column ${col}: ${what}`;
  };
  try {
    // `schema` and `resolveKnownTags` keep the reading to YAML 1.2 and its plain types, also under a `%YAML 1.1` line
    const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false, uniqueKeys: false, schema: 'core', resolveKnownTags: false, logLevel: 'error' });
    const problem = documentProblem(doc, text, lines, at);
    if (problem !== null) throw new ConfigError(`${where}: ${problem}`);
    return doc.toJS();
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    // what `toJS` throws holds text of the file (`Unresolved alias ...: <text>`), so it is not passed on
    const isAliasLimit = e instanceof ReferenceError && e.message.startsWith('Excessive alias count');
    throw new ConfigError(`${where}: ${isAliasLimit ? TOO_MANY_ALIASES : UNREADABLE}`);
  }
}

const OPENING = /\$\$\{|\$\{/g;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NOT_A_NAME =
  '"${" must be followed by the name of an environment variable (letters, digits and _, not starting with a digit) and "}", or by ":-", a default and "}"; write "$${" for a literal "${"';
const UNCLOSED = '"${" has no closing "}"; write "$${" for a literal "${"';
const NESTED_DEFAULT = 'a default, after ":-", cannot hold "${": references are not nested';

type Fail = (problem: string) => never;

/** The value of the inside of one `${...}`: `NAME` or `NAME:-default`. Only the environment's own names count, never `constructor`. */
function valueOf(inside: string, env: ConfigEnv, fail: Fail): string {
  const at = inside.indexOf(':-');
  const name = at === -1 ? inside : inside.slice(0, at);
  if (!VARIABLE_NAME.test(name)) return fail(NOT_A_NAME);
  const fallback = at === -1 ? undefined : inside.slice(at + 2);
  if (fallback?.includes('${') === true) return fail(NESTED_DEFAULT);
  const value = Object.hasOwn(env, name) ? env[name] : undefined;
  if (value !== undefined && value !== '') return value;
  return fallback ?? fail(`the environment variable ${name} is not set or is empty; set it, or give a default: \${${name}:-text}`);
}

/** `text` with each `${...}` replaced, once, and each `$${` written as `${`; `isFromEnv` when one was replaced. */
function substitute(text: string, env: ConfigEnv, fail: Fail): { text: string; isFromEnv: boolean } {
  const opening = new RegExp(OPENING);
  let out = '';
  let from = 0;
  let isFromEnv = false;
  for (let match = opening.exec(text); match !== null; match = opening.exec(text)) {
    out += text.slice(from, match.index);
    if (match[0] === '$${') {
      out += '${';
      from = opening.lastIndex;
      continue;
    }
    const close = text.indexOf('}', opening.lastIndex);
    if (close === -1) fail(UNCLOSED);
    out += valueOf(text.slice(opening.lastIndex, close), env, fail);
    isFromEnv = true;
    from = close + 1;
    opening.lastIndex = from;
  }
  return { text: out + text.slice(from), isFromEnv };
}

/** The settings that are an address with a place for user info, and what else than percent-encoding helps there. */
const ADDRESSES: ReadonlyMap<string, string> = new Map([
  [settingId(['baseURL']), ', or give it in http.credentials'],
  [settingId(['model', 'baseURL']), ''],
]);
/** A reference or a literal `$${`, as `substitute` reads them in a text that it took. */
const REFERENCE = /\$\$\{|\$\{([^}]*)\}/g;
/** Stands in for a value while the shape of an address is read: it can be a user name, a password, a host or a port. */
const HARMLESS = '1';
/** A value that is only the scheme of an address, with or without its `://`. */
const SCHEME_ONLY = /^https?(?::\/*)?$/i;
/** A value that is an address with its host. */
const WITH_HOST = /^https?:\/\/[^/?#\\]/i;

const parsedAddress = (text: string): URL | null => (URL.canParse(text) ? new URL(text) : null);

interface Reference {
  at: number;
  inside: string;
}

/**
 * The references that stand before the last `@` written in `text`. Not one at its start whose value can move no host: a scheme, or
 * an address with its host that the text ends with `/`, `?` or `#`.
 */
function referencesBeforeAt(text: string, env: ConfigEnv, fail: Fail): Reference[] {
  // each reference as letters of its length: an `@` that a default holds is not one that is written
  const end = text.replace(REFERENCE, (reference) => 'x'.repeat(reference.length)).lastIndexOf('@');
  return [...text.matchAll(REFERENCE)].flatMap((match) => {
    const [reference, inside] = match;
    if (inside === undefined || match.index >= end) return [];
    if (match.index === 0) {
      const value = valueOf(inside, env, fail);
      if (SCHEME_ONLY.test(value) || (WITH_HOST.test(value) && /^[/?#]/.test(text.slice(reference.length)))) return [];
    }
    return [{ at: match.index, inside }];
  });
}

/**
 * The last `@` before the path ends the user info, so a value before it must leave the host and the scheme as the text writes them:
 * a `/`, `?` or `#` in it would end the user info early, and the host would be read from the value itself. The address is compared
 * with the one that has a harmless word in place of each such value.
 */
function checkUserInfo(text: string, env: ConfigEnv, fail: Fail, otherWay: string): void {
  const references = referencesBeforeAt(text, env, fail);
  if (references.length === 0) return;
  // the address with every value, but `HARMLESS` for each of `references` after the first `given`
  const address = (given: number): string =>
    text.replace(REFERENCE, (_reference, inside: string | undefined, at: number) => {
      if (inside === undefined) return '${';
      return references.slice(given).some((r) => r.at === at) ? HARMLESS : valueOf(inside, env, fail);
    });
  const meant = parsedAddress(address(0));
  // no user info: the `@` stands in the path or the query
  if (meant !== null && meant.username === '' && meant.password === '') return;
  // no address either way: the schema says so
  if (meant === null && parsedAddress(address(references.length)) === null) return;
  const moves = (given: number): boolean => {
    const got = parsedAddress(address(given));
    return got === null || meant === null || got.host !== meant.host || got.protocol !== meant.protocol;
  };
  if (!moves(references.length)) return;
  const culprit = references.find((_reference, i) => moves(i + 1)) as Reference;
  const name = culprit.inside.split(':-', 1)[0] as string;
  fail(
    `the value of the environment variable ${name} stands before the "@" of the address and moves it to another host or scheme, or leaves it no address; write /, \\, ? and # percent-encoded (%2F, %5C, %3F, %23)${otherWay}`,
  );
}

interface Walk {
  env: ConfigEnv;
  where: string;
  fromEnv: Set<string>;
  /** The lists and blocks above the value being read: an alias can put one inside itself. */
  above: Set<object>;
  /** The values read so far: an alias stands for its value again each time. */
  values: number;
}

const settingName = (path: readonly string[]): string => `config key "${shownPath(path)}"`;

/** The error for a setting with nothing after its colon. A key written as `key:value` is not printed. */
function noValue(path: readonly string[], where: string): ConfigError {
  const last = path.at(-1) as string;
  if (!LOOKS_LIKE_A_PAIR.test(last)) return new ConfigError(`${where}: ${settingName(path)} has no value: give it one, or remove the line`);
  const block = path.length > 1 ? settingName(path.slice(0, -1)) : 'the config';
  return new ConfigError(`${where}: ${block} holds a key with no value that looks like a key and its value: put a space after the ":" (key: value)`);
}

/** A new value with each text substituted. Keys are never changed, and nothing that was put in is read again. */
function settle(value: unknown, path: readonly string[], walk: Walk): unknown {
  walk.values += 1;
  if (walk.values > MAX_VALUES) throw new ConfigError(`${walk.where}: ${TOO_MANY_ALIASES}`);
  if (value === null) throw noValue(path, walk.where);
  if (typeof value === 'string') {
    const fail: Fail = (problem) => {
      throw new ConfigError(`${walk.where}: ${settingName(path)}: ${problem}`);
    };
    const result = substitute(value, walk.env, fail);
    const otherWay = ADDRESSES.get(settingId(path));
    if (otherWay !== undefined) checkUserInfo(value, walk.env, fail, otherWay);
    if (result.isFromEnv) walk.fromEnv.add(settingId(path));
    return result.text;
  }
  if (typeof value !== 'object') return value;
  if (walk.above.has(value)) throw new ConfigError(`${walk.where}: ${ANCHOR_IN_ITSELF}`);
  walk.above.add(value);
  const settled = Array.isArray(value)
    ? value.map((item, index) => settle(item, [...path, String(index)], walk))
    : // `fromEntries` defines each key as the object's own, so `__proto__` is a plain name and reaches no prototype
      Object.fromEntries(Object.entries(value).map(([key, item]) => [key, settle(item, [...path, key], walk)]));
  walk.above.delete(value);
  return settled;
}

/**
 * The settings of the YAML text of a config. `accepted` is what the message of a file with no settings names.
 * @throws ConfigError that starts with `where`: YAML that does not parse, a file that is no `key: value` block, a setting with no
 * value, or a `${...}` that cannot be replaced.
 */
export function readConfigYaml(text: string, env: ConfigEnv, where: string, accepted: readonly string[]): YamlSettings {
  const value = parsed(text, where);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ConfigError(`${where}: the config must be settings (\`key: value\`); accepted keys: ${accepted.join(', ')}`);
  }
  const walk: Walk = { env, where, fromEnv: new Set(), above: new Set(), values: 0 };
  return { data: withReasons(() => settle(value, [], walk)) as Record<string, unknown>, fromEnv: walk.fromEnv };
}
