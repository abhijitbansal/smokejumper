import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CONFIG_FILES = ['next.config.js', 'next.config.mjs', 'next.config.cjs', 'next.config.ts', 'next.config.mts', 'next.config.cts'];

// Every mention of the option, as a key or as a read of it.
const MENTION = /\bbasePath\b/g;
// A key whose whole value is one quoted string with no escape and no substitution: `basePath: '/docs'`.
const LITERAL = /['"]?\bbasePath\b['"]?\s*:\s*(?:'([^'"`\\$\n]*)'|"([^'"`\\$\n]*)"|`([^'"`\\$\n]*)`)(?=\s*(?:[,}]|\/[/*]|$))/g;

/**
 * The `basePath` a Next.js config sets, read from its text without running it: the literal
 * string of `basePath: '/docs'` (a trailing slash dropped), or `''` when the config never
 * mentions `basePath`. `null` when the option is there but is not one plain literal (an
 * environment variable, a ternary, a shorthand property, a template with a substitution, two
 * different values, a value Next.js rejects): the caller cannot know the prefix.
 */
export function parseBasePath(text: string): string | null {
  const mentions = text.match(MENTION)?.length ?? 0;
  if (mentions === 0) return '';
  const values = new Set<string>();
  let literals = 0;
  for (const match of text.matchAll(LITERAL)) {
    literals++;
    values.add(match[1] ?? match[2] ?? match[3] ?? '');
  }
  if (literals !== mentions || values.size !== 1) return null;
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
