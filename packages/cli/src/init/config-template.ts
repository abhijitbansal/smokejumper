// The text of the config file that `init` writes, made from CONFIG_REFERENCE: a setting that is added to that table shows up in the
// file by itself, with its explanation and its default. Nothing here lists a setting but the three that are left on.
import type { ConfigRow } from '@smokejumper/spec';

/** What is on in the file, and what it needs from the project: the three settings that are detected or needed for a first run. */
export interface ActiveSettings {
  baseURL: string;
  framework: string;
  authSetupFile: string;
}

/** The rows that the file writes itself, on and with their own words, so the table's rows for them are not written again. */
const ACTIVE_PATHS: readonly string[] = ['baseURL', 'framework', 'auth'];

/**
 * An example of the table whose text cannot stand in this file as it is. `crawl.auth` must name a key of `auth`, and the file's own
 * `auth` has one, `user`; the table's example names another sign-in.
 */
const EXAMPLE_OVERRIDES: Readonly<Record<string, string>> = { 'crawl.auth': "'user'" };

/** The longest an array is written on one line; a longer one (the login paths) takes a line for each entry. */
const INLINE_ARRAY_MAX = 64;

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const quote = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const keyOf = (key: string): string => (IDENTIFIER.test(key) ? key : quote(key));

/** A default as one line of code. Throws for a value that has no literal (a table that holds one is wrong, and says so here). */
function inline(value: unknown): string {
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value);
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value);
    return entries.length === 0 ? '{}' : `{ ${entries.map(([k, v]) => `${keyOf(k)}: ${inline(v)}`).join(', ')} }`;
  }
  throw new Error(`CONFIG_REFERENCE holds a default with no literal: ${String(value)}`);
}

/** The lines of a default: one, or for a long array the brackets with a line for each entry. */
function valueLines(value: unknown): string[] {
  const text = inline(value);
  if (!Array.isArray(value) || text.length <= INLINE_ARRAY_MAX) return [text];
  return ['[', ...value.map((item) => `  ${inline(item)},`), ']'];
}

interface Leaf {
  doc: string;
  /** the value as lines of code: one for almost every setting */
  value: string[];
}
type Tree = Map<string, Tree | Leaf>;

const isLeaf = (node: Tree | Leaf): node is Leaf => !(node instanceof Map);

/** `tree` with `leaf` at the dotted `path`, the sections created in the order they are first met. */
function insert(tree: Tree, path: string, leaf: Leaf): void {
  const keys = path.split('.');
  let at = tree;
  for (const key of keys.slice(0, -1)) {
    const next = at.get(key);
    if (next !== undefined && isLeaf(next)) throw new Error(`CONFIG_REFERENCE has a row at "${key}" and a row below it ("${path}")`);
    const child: Tree = next ?? new Map();
    at.set(key, child);
    at = child;
  }
  at.set(keys.at(-1) as string, leaf);
}

/** `key: value,` as lines: the key on the first, the comma on the last. */
function setting(key: string, value: string[]): string[] {
  const lines = [`${key}: ${value[0] as string}`, ...value.slice(1)];
  lines[lines.length - 1] += ',';
  return lines;
}

/** One node as code: a leaf is its explanation and its line, a section an object whose settings are indented under it. */
function code(key: string, node: Tree | Leaf): string[] {
  if (isLeaf(node)) return [`// ${node.doc}`, ...setting(keyOf(key), node.value)];
  const inner = [...node].flatMap(([k, n]) => code(k, n)).map((line) => `  ${line}`);
  return [`${keyOf(key)}: {`, ...inner, '},'];
}

/**
 * The entries of a tree as the file shows them, each preceded by a blank line: a setting of the top level has its explanation as a
 * plain comment above its commented line; a section is commented as a whole, its explanations inside it, so that a person who removes
 * the `// ` of every line of the section has code and comments that are still valid.
 */
function commentedEntries(tree: Tree): string[] {
  return [...tree].flatMap(([key, node]) => {
    const lines = isLeaf(node) ? [`// ${node.doc}`, ...setting(keyOf(key), node.value).map((line) => `// ${line}`)] : code(key, node).map((line) => `// ${line}`);
    return ['', ...lines];
  });
}

const HEADER = [
  '// smokejumper config. Every setting is shown below, at its default and commented out.',
  '// To change one, remove the `// ` in front of its line.',
  "// A setting inside a block needs the block's first and last line too.",
  '// Write each section once: copy an example into the block of the same name above, not into a second one.',
  '// The import is type-only, so Node erases it and this file loads with nothing installed.',
  '// Install smokejumper in the project to get type checks in your editor.',
  '// Every setting is explained in docs/config.md of the smokejumper repository.',
];

/** The settings that are on. The words of the explanations are pinned by the tests of `init` and by the docs. */
function activeLines(active: ActiveSettings): string[] {
  return [
    '  // The app under test. Point PREVIEW_URL at a preview deploy, or start the app at this URL.',
    `  baseURL: process.env.PREVIEW_URL ?? ${quote(active.baseURL)},`,
    '  // Impact-map adapter for `smokejumper run --changed`: nextjs-app, astro, vite or generic.',
    `  framework: ${quote(active.framework)},`,
    '  // Specs that set `auth: user` use .auth/user.json (git-ignored). The setup script signs in to make it;',
    '  // or delete `setup` and run `npx smokejumper auth from-chrome user` to copy the sign-in from your Chrome.',
    `  auth: { user: { storageState: '.auth/user.json', setup: ${quote(active.authSetupFile)} } },`,
  ];
}

/** The rows as a tree of defaults and a tree of examples. A row with neither is an error: a setting must never drop out of the file unseen. */
function sorted(rows: readonly ConfigRow[]): { defaults: Tree; examples: Tree } {
  const defaults: Tree = new Map();
  const examples: Tree = new Map();
  for (const row of rows) {
    if (ACTIVE_PATHS.includes(row.path)) continue;
    if (row.noDefault !== true && row.default !== undefined) {
      insert(defaults, row.path, { doc: row.doc, value: valueLines(row.default) });
      continue;
    }
    const example = EXAMPLE_OVERRIDES[row.path] ?? row.example;
    if (row.noDefault !== true || example === undefined) throw new Error(`CONFIG_REFERENCE row "${row.path}" has no default and no example`);
    insert(examples, row.path, { doc: row.doc, value: [example] });
  }
  return { defaults, examples };
}

/**
 * The config file: the type-only import and `satisfies` (Node erases both, so the file loads under `npx` with nothing installed, and
 * an editor checks it once the package is there), the settings that are on, every default as a commented block, and the settings
 * with no default as commented examples in a block of their own, apart from the defaults.
 */
export function renderConfigTemplate(rows: readonly ConfigRow[], active: ActiveSettings): string {
  const { defaults, examples } = sorted(rows);
  const indent = (lines: string[]): string[] => lines.map((line) => (line === '' ? '' : `  ${line}`));
  return [
    ...HEADER,
    "import type { SmokejumperConfig } from 'smokejumper';",
    '',
    'export default {',
    ...activeLines(active),
    '',
    '  // Defaults: each setting below is at its default, commented out.',
    ...indent(commentedEntries(defaults)),
    '',
    '  // Examples: these settings have no default. Each one is a pattern to copy, not a value in use.',
    '  // Keep a secret in an environment variable, never in this file.',
    ...indent(commentedEntries(examples)),
    '} satisfies SmokejumperConfig;',
    '',
  ].join('\n');
}
