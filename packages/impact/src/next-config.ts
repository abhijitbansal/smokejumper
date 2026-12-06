import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CONFIG_FILES = ['next.config.js', 'next.config.mjs', 'next.config.cjs', 'next.config.ts', 'next.config.mts', 'next.config.cts'];

const OPTION = 'basePath';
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

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\w$]/.test(c);

/**
 * The text without comments (strings kept, so `'//x'` survives), and every mention of the option
 * outside a string, or as a quoted key, with its brace depth. A mention in a comment is not a mention.
 */
function scan(text: string): { stripped: string; mentions: Mention[] } {
  const mentions: Mention[] = [];
  let out = '';
  let depth = 0;
  let groupOpen = -1;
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
      if (c !== '`' && literal.slice(1, -1) === OPTION) mentions.push({ end: out.length, depth, groupOpen });
      i = j + 1;
      continue;
    }
    if (text.startsWith(OPTION, i) && !isWordChar(text[i - 1]) && !isWordChar(text[i + OPTION.length])) {
      out += OPTION;
      mentions.push({ end: out.length, depth, groupOpen });
      i += OPTION.length;
      continue;
    }
    if (c === '{') {
      depth++;
      if (depth === 1) groupOpen = out.length;
    } else if (c === '}') {
      depth--;
    }
    out += c;
    i++;
  }
  return { stripped: out, mentions };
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
 * The `basePath` a Next.js config sets, read from its text without running it: the literal
 * string of `basePath: '/docs'` (a trailing slash dropped), or `''` when the config never
 * mentions `basePath` outside a comment. `null` when the option is there but is not one plain
 * literal at the top level of the exported config (a nested object, an object that is never
 * exported, an environment variable, a ternary, a shorthand property, a template with a
 * substitution, two different values, a value Next.js rejects): the caller cannot know the prefix.
 */
export function parseBasePath(text: string): string | null {
  const { stripped, mentions } = scan(text);
  if (mentions.length === 0) return '';
  const values = new Set<string>();
  for (const mention of mentions) {
    if (mention.depth !== 1 || !isExportedConfig(stripped, mention.groupOpen)) return null;
    VALUE.lastIndex = mention.end;
    const match = VALUE.exec(stripped);
    if (match === null) return null;
    values.add(match[1] ?? match[2] ?? match[3] ?? '');
  }
  if (values.size !== 1) return null;
  const raw = [...values][0] as string;
  const basePath = raw.replace(/\/+$/, '');
  return basePath === '' || basePath.startsWith('/') ? basePath : null;
}

/** `{ basePath }` (`''` for none), or `{ unknown }` naming the config file whose basePath cannot be read as a literal. */
export type NextBasePath = { basePath: string } | { unknown: string };

/** Reads the basePath from the project's `next.config.*` files (never executed). No config means no basePath. */
export function readNextBasePath(projectRoot: string): NextBasePath {
  let basePath = '';
  for (const file of CONFIG_FILES) {
    let text: string;
    try {
      text = readFileSync(join(projectRoot, file), 'utf8');
    } catch {
      continue;
    }
    const parsed = parseBasePath(text);
    if (parsed === null || (basePath !== '' && parsed !== '' && parsed !== basePath)) return { unknown: file };
    if (parsed !== '') basePath = parsed;
  }
  return { basePath };
}
