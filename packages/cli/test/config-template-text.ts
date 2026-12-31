// What a person does to the config `init` writes: switch a setting on by removing its `# `, or a whole block by removing it from
// every line of the block (an editor's "toggle comment"). Explanations and settings share that mark, so this code is told which
// keys are settings (from CONFIG_REFERENCE) and never guesses it from a line.
import { CONFIG_REFERENCE } from '@smokejumper/spec';

/** What `init` leaves on: these rows are not commented out, so nothing here switches them. */
export const ACTIVE = ['baseURL', 'framework', 'auth'];
const MARK = '# ';

/** The keys of the top level that the file holds commented out, in the order of the table. */
export const commentedKeys = (): string[] => [...new Set(CONFIG_REFERENCE.filter((r) => !ACTIVE.includes(r.path)).map((r) => r.path.split('.')[0] as string))];

/** The index of the line that opens the setting or block `key`: `# key:` for defaults, `# # key:` for examples only. */
export function openingLine(lines: readonly string[], key: string): number {
  return lines.findIndex((line) => new RegExp(`^(?:# ){1,2}${key}:(?: |$)`).test(line));
}

/** `text` with the block of each of `keys` switched on: one mark taken off every line from its opening line to the blank line. */
export function toggle(text: string, keys: readonly string[]): string {
  const lines = text.split('\n');
  for (const key of keys) {
    const open = openingLine(lines, key);
    if (open === -1) throw new Error(`the template has no line that opens "${key}"`);
    for (let i = open; (lines[i] ?? '') !== ''; i += 1) {
      if (!(lines[i] as string).startsWith(MARK)) throw new Error(`line ${i + 1} of the block "${key}" has no mark`);
      lines[i] = (lines[i] as string).slice(MARK.length);
    }
  }
  return lines.join('\n');
}

/** True when no row at or under the dotted `key` has a default: the whole of it is an example, with a second mark. */
export const holdsExamplesOnly = (key: string, rows = CONFIG_REFERENCE): boolean => rows.filter((r) => r.path === key || r.path.startsWith(`${key}.`)).every((r) => r.noDefault === true);

/** `text` with every setting switched on at its default: what one toggle of each block gives. Examples stay comments. */
export const uncomment = (text: string): string => toggle(text, commentedKeys().filter((key) => !holdsExamplesOnly(key)));

/**
 * `text` (with its blocks on, `uncomment`) with the example at the dotted `path` on as well. A top-level one, or a block that holds
 * examples only, has both its marks in front; an example inside a block has its second mark at its indentation, and so have the
 * lines of its value below it. A section of examples inside a block (`checks.outside-links`) is opened as a whole.
 */
export function withExample(text: string, path: string): string {
  const [top = '', ...rest] = path.split('.');
  if (holdsExamplesOnly(top)) return toggle(toggle(text, [top]), [top]);
  const lines = text.split('\n');
  const opens = rest.length > 1 && holdsExamplesOnly(`${top}.${rest[0]}`) ? rest.slice(0, 1) : rest;
  const indent = '  '.repeat(opens.length);
  const block = lines.indexOf(`${top}:`);
  const at = lines.findIndex((line, i) => i > block && line.startsWith(`${indent}${MARK}${opens.at(-1)}:`));
  if (block === -1 || at === -1) throw new Error(`the template has no commented line for "${path}" in a block that is on`);
  const off = (line: string): string => line.replace(`${indent}${MARK}`, indent);
  lines[at] = off(lines[at] as string);
  for (let i = at + 1; (lines[i] ?? '').startsWith(`${indent}${MARK}  `); i += 1) lines[i] = off(lines[i] as string);
  return lines.join('\n');
}

/** `ci.app.serve` stands instead of `ci.app.start`: the loader refuses the two together (D676). */
export const INSTEAD_OF_ANOTHER = 'ci.app.serve';

/** `text` with every setting and every example on that can stand together: the largest config the file can make. */
export function uncommentAll(text: string): string {
  const examples = CONFIG_REFERENCE.filter((r) => !ACTIVE.includes(r.path) && r.path !== INSTEAD_OF_ANOTHER && r.noDefault === true);
  return examples.reduce((on, row) => withExample(on, row.path), uncomment(text));
}
