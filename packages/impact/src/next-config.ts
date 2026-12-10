import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The scanner below reads one top-level option (Next.js `basePath`, Astro `base`) out of a
// framework config without running it. Both configs share the shape it understands.
const NEXT_CONFIG_FILES = ['next.config.js', 'next.config.mjs', 'next.config.cjs', 'next.config.ts', 'next.config.mts', 'next.config.cts'];
const ASTRO_CONFIG_FILES = ['astro.config.js', 'astro.config.mjs', 'astro.config.cjs', 'astro.config.ts', 'astro.config.mts', 'astro.config.cts'];

// What follows the key: `: '/docs'`, one quoted string with no escape and no substitution, then the end of the entry.
const VALUE = /\s*:\s*(?:'([^'"`\\$\n]*)'|"([^'"`\\$\n]*)"|`([^'"`\\$\n]*)`)(?=\s*(?:[,}]|$))/y;
// The export of the config object: `export default {`, `module.exports = {`, or wrapped in calls (`withX({`).
const DIRECT_EXPORT = /(?:export\s+default|module\.exports\s*=)\s*(?:[\w$.]+\s*\(\s*)*$/;
// A config bound to a name, to be exported later: `const nextConfig = {` or `const nextConfig: NextConfig = {`.
const NAMED_BINDING = /\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=\s*(?:[\w$.]+\s*\(\s*)*$/;

interface Mention {
  /** Index in the stripped text just after the word (and its closing quote). */
  end: number;
  /** Brace depth at the mention: 1 is the top level of a config object. */
  depth: number;
  /** Index in the stripped text of the `{` that opened the top-level group holding the mention. */
  groupOpen: number;
}

/** A `{ ... }` group opened at brace depth 0: a candidate for the exported config object. */
interface Group {
  /** Index in the stripped text of its `{`. */
  open: number;
  /** True when it holds `...x` as one of its own entries (not inside a call, an array or a nested object). */
  spreads: boolean;
}

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\w$]/.test(c);

/** Index just after the quoted string (or backtick-free text) that opens at `start`, an unterminated one running to the end. */
function skipQuoted(text: string, start: number): number {
  const quote = text[start];
  let j = start + 1;
  while (j < text.length && text[j] !== quote) j += text[j] === '\\' ? 2 : 1;
  return Math.min(j + 1, text.length);
}

/** Index just after the template literal that opens at `start`; a `${ ... }` substitution may hold strings and templates of its own. */
function skipTemplate(text: string, start: number): number {
  let j = start + 1;
  while (j < text.length) {
    const c = text[j];
    if (c === '\\') {
      j += 2;
    } else if (c === '`') {
      return j + 1;
    } else if (c === '$' && text[j + 1] === '{') {
      j = skipSubstitution(text, j + 2);
    } else {
      j++;
    }
  }
  return text.length;
}

/** Index just after the `}` that closes a template substitution whose body starts at `start`. */
function skipSubstitution(text: string, start: number): number {
  let braces = 1;
  let j = start;
  while (j < text.length && braces > 0) {
    const c = text[j];
    if (c === "'" || c === '"') {
      j = skipQuoted(text, j);
      continue;
    }
    if (c === '`') {
      j = skipTemplate(text, j);
      continue;
    }
    if (c === '{') braces++;
    else if (c === '}') braces--;
    j++;
  }
  return j;
}

/** True when a `/` after the text `before` starts a regular expression, not a division: it follows an operator, an opening bracket, `return` or `typeof`, or starts a line. */
function startsRegex(before: string): boolean {
  let k = before.length - 1;
  while (k >= 0 && (before[k] === ' ' || before[k] === '\t')) k--;
  if (k < 0) return true;
  const prev = before[k] as string;
  if (prev === '\n' || '(,=:[!&|?{};'.includes(prev)) return true;
  if (prev === '>') return before[k - 1] === '=';
  return /(?:^|[^\w$.])(?:return|typeof)$/.test(before.slice(0, k + 1));
}

/** True when the last code character before the `/` (on its line) is a `}`: after an object literal it is a division, after a block a regex. */
function followsClosingBrace(before: string): boolean {
  let k = before.length - 1;
  while (k >= 0 && (before[k] === ' ' || before[k] === '\t')) k--;
  return k >= 0 && before[k] === '}';
}

/** Index just after the regular expression literal (flags included) that opens at `start`, or -1 when it does not close on its line. */
function skipRegex(text: string, start: number): number {
  let j = start + 1;
  let inClass = false;
  while (j < text.length && text[j] !== '\n') {
    const c = text[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
    } else if (c === '[') {
      inClass = true;
    } else if (c === '/') {
      j++;
      while (isWordChar(text[j])) j++;
      return j;
    }
    j++;
  }
  return -1;
}

interface Token {
  /** Index just after the token. */
  end: number;
  /** What the stripped text keeps: nothing for a line comment, a space for a block comment, the text of a string or template, a plain `0` operand for a regex. */
  keep: string;
  /** The content of a quoted string (not a template), which may be a quoted key. */
  quoted?: string;
}

/**
 * The comment, string, template or regex literal that starts at `start`, or null. Each is one token:
 * a quote, `//` or a bracket inside a regex, or a backtick inside a template substitution, is not code.
 * `before` is the stripped text so far, which tells a regex from a division.
 */
function skipToken(text: string, start: number, before: string, slash: SlashReading): Token | null {
  const c = text[start];
  if (c === '/' && text[start + 1] === '/') {
    const newline = text.indexOf('\n', start);
    return { end: newline < 0 ? text.length : newline, keep: '' };
  }
  if (c === '/' && text[start + 1] === '*') {
    const close = text.indexOf('*/', start + 2);
    return { end: close < 0 ? text.length : close + 2, keep: ' ' };
  }
  if (c === '`') {
    const end = skipTemplate(text, start);
    return { end, keep: text.slice(start, end) };
  }
  if (c === "'" || c === '"') {
    const end = skipQuoted(text, start);
    const literal = text.slice(start, end);
    return { end, keep: literal, ...(literal.length > 1 && literal.endsWith(c) ? { quoted: literal.slice(1, -1) } : {}) };
  }
  if (c === '/' && startsRegex(before)) {
    const end = skipRegex(text, start);
    if (end > 0) {
      // `{} / 2 / 3` is a division and `function f() {} /x/.test(y)` a regex: only the reading of the whole file shows
      // which, so note it and read it the way `slash` says (D228)
      if (followsClosingBrace(before)) {
        slash.ambiguous = true;
        if (!slash.braceIsRegex) return null;
      }
      return { end, keep: '0' };
    }
  }
  return null;
}

/** How `scan` reads a `/` after a `}` that a regex could close on its line, and whether it met one. */
interface SlashReading {
  braceIsRegex: boolean;
  ambiguous: boolean;
}

/**
 * The text without comments (strings kept, so `'//x'` survives), every mention of the option
 * outside a string, or as a quoted key, with its brace depth, and every top-level group with
 * whether it spreads another object into itself. A mention in a comment is not a mention.
 */
function scan(text: string, option: string, slash: SlashReading): { stripped: string; mentions: Mention[]; groups: Group[] } {
  const mentions: Mention[] = [];
  const groups: Group[] = [];
  let out = '';
  let depth = 0;
  let groupOpen = -1;
  let current: Group | undefined;
  // Parentheses and brackets open since the start; a spread counts only at the nesting its group opened at.
  let nest = 0;
  let nestAtOpen = 0;
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    const token = skipToken(text, i, out, slash);
    if (token !== null) {
      out += token.keep;
      if (token.quoted === option) mentions.push({ end: out.length, depth, groupOpen });
      i = token.end;
      continue;
    }
    if (text.startsWith(option, i) && !isWordChar(text[i - 1]) && !isWordChar(text[i + option.length])) {
      out += option;
      mentions.push({ end: out.length, depth, groupOpen });
      i += option.length;
      continue;
    }
    if (depth === 1 && current !== undefined && nest === nestAtOpen && text.startsWith('...', i)) current.spreads = true;
    if (c === '{') {
      depth++;
      if (depth === 1) {
        groupOpen = out.length;
        current = { open: out.length, spreads: false };
        groups.push(current);
        nestAtOpen = nest;
      }
    } else if (c === '}') {
      depth--;
      if (depth === 0) current = undefined;
    } else if (c === '(' || c === '[') {
      nest++;
    } else if (c === ')' || c === ']') {
      nest--;
    }
    out += c;
    i++;
  }
  return { stripped: out, mentions, groups };
}

/** True when the object opened at `open` is what the file exports as the config. */
function isExportedConfig(stripped: string, open: number): boolean {
  const prefix = stripped.slice(0, open);
  if (DIRECT_EXPORT.test(prefix)) return true;
  const name = NAMED_BINDING.exec(prefix)?.[1];
  if (name === undefined) return false;
  const escaped = name.replace(/[$]/g, '\\$&');
  return new RegExp(`(?:export\\s+default|module\\.exports\\s*=)[^;{}]*(?<![\\w$])${escaped}(?![\\w$])`).test(stripped.slice(open));
}

/**
 * The reading of one option: its literal value (a trailing slash dropped, `''` for none), or why
 * it is unknown. `value`: the option is there but is not one plain literal at the top level of
 * the exported config. `config`: the exported value is not one object literal without a
 * top-level spread (a call, a `require`, a function, a name bound to a call, `{ ...shared }`), so
 * the option may be set anywhere.
 */
type OptionReading = { value: string } | { unknown: 'value' | 'config' | 'unreadable' };

function readOption(text: string, option: string): OptionReading {
  const slash: SlashReading = { braceIsRegex: true, ambiguous: false };
  const asRegex = readScanned(scan(text, option, slash));
  if (!slash.ambiguous) return asRegex;
  // A `/` after a `}` could be a regex or a division, and a wrong choice can swallow the option into a string or a regex:
  // read the file both ways, and trust the value only when they agree (D228). Otherwise the prefix is unknown.
  const asDivision = readScanned(scan(text, option, { braceIsRegex: false, ambiguous: false }));
  return JSON.stringify(asRegex) === JSON.stringify(asDivision) ? asRegex : { unknown: 'unreadable' };
}

function readScanned({ stripped, mentions, groups }: ReturnType<typeof scan>): OptionReading {
  const exported = groups.filter((group) => isExportedConfig(stripped, group.open));
  if (exported.length === 0 || exported.some((group) => group.spreads)) return { unknown: 'config' };
  if (mentions.length === 0) return { value: '' };
  const values = new Set<string>();
  for (const mention of mentions) {
    if (mention.depth !== 1 || !isExportedConfig(stripped, mention.groupOpen)) return { unknown: 'value' };
    VALUE.lastIndex = mention.end;
    const match = VALUE.exec(stripped);
    if (match === null) return { unknown: 'value' };
    values.add(match[1] ?? match[2] ?? match[3] ?? '');
  }
  if (values.size !== 1) return { unknown: 'value' };
  const raw = [...values][0] as string;
  const basePath = raw.replace(/\/+$/, '');
  return basePath === '' || basePath.startsWith('/') ? { value: basePath } : { unknown: 'value' };
}

/**
 * The `basePath` a Next.js config sets, read from its text without running it: the literal
 * string of `basePath: '/docs'` (a trailing slash dropped), or `''` when the exported config is
 * one object literal that never mentions `basePath` outside a comment. `null` when the prefix
 * cannot be known: the option is not one plain literal at the top level of the exported config (a
 * nested object, an object that is never exported, an environment variable, a ternary, a
 * shorthand property, a template with a substitution, two different values, a value Next.js
 * rejects), or the export is not an object literal (a `require`, a call, a function) or spreads
 * another object into itself.
 */
export function parseBasePath(text: string): string | null {
  const reading = readOption(text, 'basePath');
  return 'value' in reading ? reading.value : null;
}

/** The `base` an Astro config sets: the same reading as `parseBasePath`, for the option `base`. */
export function parseAstroBase(text: string): string | null {
  const reading = readOption(text, 'base');
  return 'value' in reading ? reading.value : null;
}

/**
 * `{ basePath }` (`''` for none), or `{ unknown }` naming the config file whose prefix cannot be
 * read: `option` is the option name, `why` is `value` (the option is not a string literal),
 * `config` (the file exports something that is not one object literal without a spread) or
 * `unreadable` (the file exists but reading it failed: permissions, a directory of that name; or the text holds a `/`
 * after a `}` that reads as a regex and as a division with different results, D228).
 */
export type BasePath = { basePath: string } | { unknown: string; option: string; why: 'value' | 'config' | 'unreadable' };

function readFromConfigs(projectRoot: string, files: readonly string[], option: string): BasePath {
  let basePath = '';
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(join(projectRoot, file), 'utf8');
    } catch (error) {
      // Only a missing file means "no config"; any other failure leaves the prefix unknown.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return { unknown: file, option, why: 'unreadable' };
    }
    const reading = readOption(text, option);
    if (!('value' in reading)) return { unknown: file, option, why: reading.unknown };
    if (basePath !== '' && reading.value !== '' && reading.value !== basePath) return { unknown: file, option, why: 'value' };
    if (reading.value !== '') basePath = reading.value;
  }
  return { basePath };
}

/** Reads the basePath from the project's `next.config.*` files (never executed). No config means no basePath. */
export function readNextBasePath(projectRoot: string): BasePath {
  return readFromConfigs(projectRoot, NEXT_CONFIG_FILES, 'basePath');
}

/** Reads the `base` from the project's `astro.config.*` files (never executed). No config means no base. */
export function readAstroBase(projectRoot: string): BasePath {
  return readFromConfigs(projectRoot, ASTRO_CONFIG_FILES, 'base');
}
