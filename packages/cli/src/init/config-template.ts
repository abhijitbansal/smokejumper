// The text of the YAML config that `init` writes, made from CONFIG_REFERENCE: a setting that is added to that table shows up in
// the file by itself, with its explanation and its default. Nothing here lists a setting but the three that are left on.
//
// Everything that is off has one comment mark (`# `) in front of it. A block is commented as a whole, its explanations as comments
// inside it, so that toggling the comment of its lines gives YAML with its defaults on. An example has a second mark.
import type { ConfigRow } from '@smokejumper/spec';
import { SIGN_IN_VARIABLES } from './ci-login';

/** What is on in the file, and what it needs from the project: the three settings that are detected or needed for a first run. */
export interface ActiveSettings {
  baseURL: string;
  framework: string;
  authSetupFile: string;
  /** what `init --ci` sets below `ci`, by dotted path, each as it stands in the file; without it the block is off like any other */
  ci?: Readonly<Record<string, string>>;
}

/** The first line of the file: an editor with the YAML language server reads the schema from it. Only an editor fetches it. */
const SCHEMA_LINE = '# yaml-language-server: $schema=https://unpkg.com/smokejumper/config.schema.json';

/** The rows that the file writes itself, on and with their own words, so the table's rows for them are not written again. */
const ACTIVE_PATHS: readonly string[] = ['baseURL', 'framework', 'auth'];

/**
 * An example of the table whose value cannot stand in this file as it is. `crawl.auth` must name a key of `auth`, and the file's own
 * `auth` has one, `user`; the table's example names another sign-in.
 */
const EXAMPLE_OVERRIDES: Readonly<Record<string, unknown>> = { 'crawl.auth': 'user' };

/** The longest a list is written on one line; a longer one (the login paths) takes a line for each entry. */
const INLINE_LIST_MAX = 64;

/** A text that reads back as itself without quotes: a plain word, a path, an address or a `${NAME}` reference. */
const PLAIN = /^(?:[A-Za-z_./]|\$\{)[A-Za-z0-9_./${}:-]*$/;
/** Words that a YAML reader, this one or an older one, takes for something other than text. */
const MISREAD = /^(?:y|n|yes|no|on|off|true|false|null|\.nan|\.inf)$/i;

const isPlain = (text: string): boolean => PLAIN.test(text) && !text.endsWith(':') && !MISREAD.test(text) && Number.isNaN(Number(text));

/** One value as YAML. Throws for a value that has no literal (a table that holds one is wrong, and says so here). */
export function scalar(value: unknown): string {
  if (typeof value === 'string') return isPlain(value) ? value : `'${value.replaceAll("'", "''")}'`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  throw new Error(`CONFIG_REFERENCE holds a value with no literal: ${String(value)}`);
}

/** `key: value` as lines of YAML, a list or a block indented under its key. */
function yaml(key: string, value: unknown): string[] {
  const name = scalar(key);
  if (Array.isArray(value)) {
    // inside brackets a `${...}` would read as YAML, so a list of references is written one a line
    const inline = `[${value.map(scalar).join(', ')}]`;
    if (inline.length <= INLINE_LIST_MAX && !inline.includes('$')) return [`${name}: ${inline}`];
    return [`${name}:`, ...value.map((item) => `  - ${scalar(item)}`)];
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value);
    if (entries.length === 0) return [`${name}: {}`];
    return [`${name}:`, ...entries.flatMap(([k, v]) => yaml(k, v)).map((line) => `  ${line}`)];
  }
  return [`${name}: ${scalar(value)}`];
}

interface Leaf {
  doc: string;
  value: unknown;
  /** a setting with no default: written with a second comment mark, so that removing one mark leaves it a comment */
  example: boolean;
}

type Tree = Map<string, Tree | Leaf>;

const isLeaf = (node: Tree | Leaf): node is Leaf => !(node instanceof Map);
const holdsExamplesOnly = (node: Tree | Leaf): boolean => (isLeaf(node) ? node.example : [...node.values()].every(holdsExamplesOnly));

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

const comment = (line: string): string => `# ${line}`;

/** The explanations under a node, one for each setting. */
const docs = (node: Tree | Leaf): string[] => (isLeaf(node) ? [`${node.example ? 'Example. ' : ''}${node.doc}`] : [...node.values()].flatMap(docs));

const valueOf = (node: Tree | Leaf): unknown => (isLeaf(node) ? node.value : Object.fromEntries([...node].map(([k, n]) => [k, valueOf(n)])));

/** True for a section with at least one default: it is one block, commented as a whole. */
const isBlock = (node: Tree | Leaf): node is Tree => !isLeaf(node) && !holdsExamplesOnly(node);

/**
 * One node as it reads inside a block that is switched on: explanations and examples are comments, defaults are YAML. A section
 * that holds examples only is explained above and commented whole, or removing one mark would leave a block with no value.
 */
function body(key: string, node: Tree | Leaf): string[] {
  if (isBlock(node)) return [`${scalar(key)}:`, ...[...node].flatMap(([k, n]) => body(k, n)).map((line) => `  ${line}`)];
  const setting = yaml(key, valueOf(node));
  return [...docs(node).map(comment), ...(holdsExamplesOnly(node) ? setting.map(comment) : setting)];
}

/** One entry of the top level: every line has one mark more, but the explanation of a setting that is no block has one only. */
function entry(key: string, node: Tree | Leaf): string[] {
  if (isBlock(node)) return body(key, node).map(comment);
  const explanations = docs(node);
  return [...explanations.map(comment), ...body(key, node).slice(explanations.length).map(comment)];
}

/** A block that is on, with the settings of `values` on and every other one commented inside it. */
function activeBlock(key: string, node: Tree, values: Readonly<Record<string, string>>, path = ''): string[] {
  const lines = [...node].flatMap(([k, n]) => {
    const at = `${path}${k}`;
    const value = values[at];
    // set, so it is no example any more
    if (value !== undefined && isLeaf(n)) return [comment(n.doc), `${scalar(k)}: ${value}`];
    if (!isLeaf(n) && Object.keys(values).some((set) => set.startsWith(`${at}.`))) return activeBlock(k, n, values, `${at}.`);
    return isLeaf(n) ? [...docs(n), ...yaml(k, n.value)].map(comment) : body(k, n).map(comment);
  });
  return [`${scalar(key)}:`, ...lines.map((line) => `  ${line}`)];
}

const HEADER = [
  'Every setting of smokejumper, explained in docs/config.md of its repository. One that is off shows its default.',
  'To switch a setting on, remove the `# ` in front of its line; for a block, toggle the comment of all its lines.',
  "One setting of a block needs the block's first line too.",
  'An Example has no default and has a second `# `: remove that one too.',
  'Keep a secret in an environment variable and name it here as ${NAME}, never its value.',
  '${NAME:-text} gives text when the variable is not set or is empty.',
].map(comment);

/** The settings that are on. The words of the explanations are pinned by the tests of `init` and by the docs. */
function activeLines(active: ActiveSettings): string[] {
  return [
    '# The app under test. Point PREVIEW_URL at a preview deploy, or start the app at this URL.',
    ...yaml('baseURL', `\${PREVIEW_URL:-${active.baseURL}}`),
    '# Impact-map adapter for `smokejumper run --changed`: nextjs-app, astro, vite or generic.',
    ...yaml('framework', active.framework),
    '# Specs that set `auth: user` use .auth/user.json (git-ignored). The setup script signs in to make it;',
    '# or delete `setup` and `env`, and run `npx smokejumper auth from-chrome user` to copy the sign-in of your Chrome.',
    '# `env` names the variables that the script reads, never their values.',
    ...yaml('auth', { user: { storageState: '.auth/user.json', setup: active.authSetupFile, env: SIGN_IN_VARIABLES } }),
  ];
}

/** The rows as one tree, in the order of the table, so that each section is met, and written, once. A row with neither a default nor an example is an error: a setting must never drop out of the file unseen. */
function sorted(rows: readonly ConfigRow[]): Tree {
  const tree: Tree = new Map();
  for (const row of rows) {
    if (ACTIVE_PATHS.includes(row.path)) continue;
    if (row.noDefault !== true && row.default !== undefined) {
      insert(tree, row.path, { doc: row.doc, value: row.default, example: false });
      continue;
    }
    const example = EXAMPLE_OVERRIDES[row.path] ?? row.example;
    if (row.noDefault !== true || example === undefined) throw new Error(`CONFIG_REFERENCE row "${row.path}" has no default and no example`);
    insert(tree, row.path, { doc: row.doc, value: example, example: true });
  }
  return tree;
}

/**
 * The config file: the schema line, the settings that are on, then every other setting once, in the order of the table: a default as
 * a commented setting, a setting with no default as a commented example with a second mark. A section is one block.
 */
export function renderConfigTemplate(rows: readonly ConfigRow[], active: ActiveSettings): string {
  const { ci } = active;
  const entries = [...sorted(rows)].flatMap(([key, node]) => ['', ...(key === 'ci' && ci !== undefined && !isLeaf(node) ? activeBlock(key, node, ci) : entry(key, node))]);
  return [SCHEMA_LINE, ...HEADER, '', ...activeLines(active), ...entries, ''].join('\n');
}
