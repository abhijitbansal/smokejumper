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

/**
 * The text without comments (strings kept, so `'//x'` survives), every mention of the option
 * outside a string, or as a quoted key, with its brace depth, and every top-level group with
 * whether it spreads another object into itself. A mention in a comment is not a mention.
 */
function scan(text: string, option: string): { stripped: string; mentions: Mention[]; groups: Group[] } {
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
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close < 0 ? text.length : close + 2;
      out += ' ';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      const literal = text.slice(i, j + 1);
      out += literal;
      if (c !== '`' && literal.slice(1, -1) === option) mentions.push({ end: out.length, depth, groupOpen });
      i = j + 1;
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
  const { stripped, mentions, groups } = scan(text, option);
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
 * `unreadable` (the file exists but reading it failed: permissions, a directory of that name).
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
