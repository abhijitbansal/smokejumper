// The YAML config that `init` writes (design 2026-12-21-yaml-config). It is made from CONFIG_REFERENCE, so a setting added to that
// table shows up in the file by itself. A setting line has one comment mark (`# `), an explanation starts with `##` and stays a
// comment when the mark is taken off, and an example has a second mark. The uncommenting below is this file's own simple code.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CONFIG_REFERENCE, loadConfig, type ConfigRow, type ResolvedConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runInit } from '../src/commands/init';
import { renderConfigTemplate } from '../src/init/config-template';
import { configTemplate } from '../src/init/templates';
import { fakeIo } from './fake-io';

const AUTH_FILE = 'smokejumper/auth.setup.mts';
/** What stays on in the file: the three settings that are detected or needed for a first run, not defaults. */
const ACTIVE = ['baseURL', 'framework', 'auth'];
const SCHEMA_LINE = '# yaml-language-server: $schema=https://unpkg.com/smokejumper/config.schema.json';
const MARK = '# ';
const TEMPLATE = configTemplate('generic', AUTH_FILE);
const lines = TEMPLATE.split('\n');

/** `text` with one mark taken off every line that has one, as a person does in an editor. The first line names the schema. */
const uncomment = (text: string): string =>
  text
    .split('\n')
    .map((line, i) => (i > 0 && line.startsWith(MARK) ? line.slice(MARK.length) : line))
    .join('\n');

/** `text` with the examples switched on too: the largest config the file can make. */
const uncommentAll = (text: string): string => uncomment(uncomment(text));

/** `text` (uncommented once) with the example of `row` switched on: its line and the block lines that are still comments. */
function withExample(text: string, row: ConfigRow): string {
  const all = text.split('\n');
  const explained = all.findIndex((l) => l.replace(/^## +/, '') === `Example. ${row.doc}`);
  expect(explained, row.path).toBeGreaterThan(-1);
  for (let i = explained + 1; (all[i] ?? '').startsWith(MARK); i += 1) all[i] = (all[i] as string).slice(MARK.length);
  // the header of a block that holds examples only carries the second mark too
  const header = all.indexOf(`${MARK}${row.path.split('.')[0]}:`);
  if (row.path.includes('.') && header !== -1) all[header] = (all[header] as string).slice(MARK.length);
  return all.join('\n');
}

const get = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((at, key) => (typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[key] : undefined), value);

const defaultRows = (rows: readonly ConfigRow[] = CONFIG_REFERENCE): ConfigRow[] => rows.filter((r) => !ACTIVE.includes(r.path) && r.default !== undefined);
const exampleRows = (rows: readonly ConfigRow[] = CONFIG_REFERENCE): ConfigRow[] => rows.filter((r) => !ACTIVE.includes(r.path) && r.noDefault === true);

/** `text` as `smokejumper.config.yaml` through the real loader, with `env` as the environment of the command. */
async function loaded(text: string, env: Record<string, string> = {}): Promise<ResolvedConfig> {
  const dir = await makeTempDir('sj-template-');
  await writeFile(join(dir, 'smokejumper.config.yaml'), text);
  return (await loadConfig(dir, undefined, { env })) as ResolvedConfig;
}

/** Every `${NAME}` of the text, set to a value. */
const variablesOf = (text: string): Record<string, string> => Object.fromEntries([...text.matchAll(/\$\{([A-Z_]+)\}/g)].map((m) => [m[1] as string, 'value-of-it']));

const renderWith = (rows: readonly ConfigRow[]): string => renderConfigTemplate(rows, { baseURL: 'http://localhost:3000', framework: 'generic', authSetupFile: AUTH_FILE });

/** The file without what differs from one load to the next. */
const settings = ({ file: _file, root: _root, ...rest }: ResolvedConfig): Omit<ResolvedConfig, 'file' | 'root'> => rest;

describe('the config init writes', () => {
  it.each([
    ['{"type":"module"}', 'smokejumper/auth.setup.ts'],
    ['{"name":"site"}', AUTH_FILE],
  ])('is smokejumper.config.yaml in a package %s, and the loader reads it with nothing installed', async (packageJson, setup) => {
    const dir = await makeTempDir('sj-template-');
    await writeFile(join(dir, 'package.json'), packageJson);

    expect(await runInit({}, fakeIo(dir).io)).toBe(0);

    expect(await loadConfig(dir, undefined, { env: {} })).toMatchObject({
      baseURL: 'http://localhost:3000',
      framework: 'generic',
      auth: { user: { storageState: '.auth/user.json', setup } },
      file: join(dir, 'smokejumper.config.yaml'),
      warnings: [],
    });
  });

  it('names the schema for an editor in its first line', () => {
    expect(lines[0]).toBe(SCHEMA_LINE);
  });

  it('takes the address from PREVIEW_URL when it is set', async () => {
    expect((await loaded(TEMPLATE, { PREVIEW_URL: 'https://preview.example.com' })).baseURL).toBe('https://preview.example.com');
  });

  it('keeps baseURL, framework and auth on, and every other setting off', () => {
    expect(parse(TEMPLATE)).toEqual({
      baseURL: '${PREVIEW_URL:-http://localhost:3000}',
      framework: 'generic',
      auth: { user: { storageState: '.auth/user.json', setup: AUTH_FILE } },
    });
  });

  it('with every line uncommented once, gives the value of every default row, and no example is on', () => {
    const data = parse(uncomment(TEMPLATE)) as Record<string, unknown>;

    const wrong = defaultRows().filter((r) => JSON.stringify(get(data, r.path)) !== JSON.stringify(r.default)).map((r) => r.path);
    const on = exampleRows().filter((r) => get(data, r.path) !== undefined).map((r) => r.path);
    expect(wrong).toEqual([]);
    expect(on).toEqual([]);
  });

  it('with every line uncommented once, resolves to the same config as with none (the defaults are the defaults)', async () => {
    const written = settings(await loaded(TEMPLATE));
    const all = settings(await loaded(uncomment(TEMPLATE)));

    // http.ignoreHTTPSErrors is the one default the schema leaves absent: its row says false, and false is what an absent value does
    expect(written.http.ignoreHTTPSErrors).toBeUndefined();
    expect(all.http.ignoreHTTPSErrors).toBe(false);
    expect({ ...all, http: { ...all.http, ignoreHTTPSErrors: undefined } }).toEqual({ ...written, http: { ...written.http, ignoreHTTPSErrors: undefined } });
  });

  it.each(exampleRows().map((r) => [r.path, r] as const))('with the example "%s" switched on, loads with it and no other example', async (_path, row) => {
    const text = withExample(uncomment(TEMPLATE), row);

    const config = await loaded(text, variablesOf(text));

    const data = parse(text) as Record<string, unknown>;
    expect(get(data, row.path)).not.toBeUndefined();
    expect(exampleRows().filter((r) => r.path !== row.path && get(data, r.path) !== undefined).map((r) => r.path)).toEqual([]);
    if (row.path === 'crawl.auth') expect(config.crawl.auth).toBe('user');
    if (row.path === 'http.headers') expect(config.http.headers).toEqual({ 'x-vercel-protection-bypass': 'value-of-it' });
    if (row.path === 'http.credentials') expect(config.http.credentials).toEqual({ username: 'ci', password: 'value-of-it' });
    if (row.path === 'app.version') expect(config.app.version).toBe('1.4.2');
  });

  it('with every mark removed, loads and holds every row of the table', async () => {
    const everything = uncommentAll(TEMPLATE);

    // the loader refuses a key written twice, so this also proves that no setting or block is repeated
    await loaded(everything, variablesOf(everything));

    const data = parse(everything) as Record<string, unknown>;
    expect(CONFIG_REFERENCE.filter((r) => !ACTIVE.includes(r.path) && get(data, r.path) === undefined).map((r) => r.path)).toEqual([]);
  });

  it('control: an example whose variable is unset stops the load, naming the variable', async () => {
    const text = withExample(uncomment(TEMPLATE), exampleRows().find((r) => r.path === 'http.headers') as ConfigRow);

    await expect(loaded(text)).rejects.toThrow('the environment variable PREVIEW_BYPASS is not set or is empty');
  });

  it('says in the line above the headers example that its variable must be set first (M12)', () => {
    const at = lines.findIndex((l) => /Example\. Headers /.test(l));

    expect(lines[at]).toMatch(/Set the variable first, or every command exits 2\./);
    expect(lines.slice(at + 1, at + 3)).toEqual(['# #   headers:', '# #     x-vercel-protection-bypass: ${PREVIEW_BYPASS}']);
  });

  it('keeps a secret out of the file: an example names an environment variable', () => {
    const secrets = lines.filter((l) => /^# .*(?:password|bypass)\S*: /i.test(l));

    expect(secrets.map((l) => l.split(': ')[1])).toEqual(['${PREVIEW_BYPASS}', '${PREVIEW_PASSWORD}']);
  });

  it('quotes what YAML would misread: globs that start with *', () => {
    expect(TEMPLATE).toContain("\n#   - '**/login'\n");
  });
});

describe('the config template is made from CONFIG_REFERENCE', () => {
  const explanations = lines.filter((l) => l.startsWith('##')).map((l) => l.replace(/^## *(?:Example\. )?/, ''));

  it('has the text of the doc of every row once', () => {
    const wrong = CONFIG_REFERENCE.filter((r) => !ACTIVE.includes(r.path))
      .map((r) => ({ path: r.path, count: explanations.filter((l) => l === r.doc).length }))
      .filter((r) => r.count !== 1);

    expect(wrong).toEqual([]);
  });

  it('marks the explanation of exactly the rows with no default as an Example', () => {
    const marked = lines.filter((l) => /^## +Example\. /.test(l)).length;

    expect(marked).toBe(exampleRows().length);
    expect(marked).toBeGreaterThan(0);
  });

  const ADDED: ConfigRow[] = [
    { path: 'budget.maxToolCalls', section: 'budget', doc: 'The most tool calls one run may make.', report: 'value', elsewhere: 'same', default: 25 },
    { path: 'freshTopLevel', section: 'freshTopLevel', doc: 'A new top-level setting.', report: 'value', elsewhere: 'same', default: ['a', '@b', 'off', '7'] },
    { path: 'budget.note', section: 'budget', doc: 'A note for the run.', report: 'value', elsewhere: 'same', noDefault: true, example: 'x' },
    { path: 'freshExample', section: 'freshExample', doc: 'A new setting with no default.', report: 'value', elsewhere: 'same', noDefault: true, example: 7 },
  ];

  it('shows a row that is added to the table, with its explanation and its value, without a change of the generator', () => {
    const text = renderWith([...CONFIG_REFERENCE, ...ADDED]);

    expect(text).toContain('##   The most tool calls one run may make.\n#   maxToolCalls: 25\n');
    expect(text).toContain("## A new top-level setting.\n# freshTopLevel: [a, '@b', 'off', '7']\n");
    expect(text).toContain('##   Example. A note for the run.\n# #   note: x\n');
    expect(text).toContain('## Example. A new setting with no default.\n# # freshExample: 7\n');
  });

  it('writes a row added to a section inside the block of that section, never in a second block', () => {
    const text = renderWith([...CONFIG_REFERENCE, ...ADDED]);

    expect(text.split('\n').filter((l) => l === '# budget:')).toHaveLength(1);
    expect(Object.keys((parse(uncommentAll(text)) as { budget: object }).budget)).toEqual(['maxUsdPerRun', 'maxMinutes', 'maxToolCalls', 'note']);
  });

  it('refuses a row with neither a default nor an example, so a setting is never left out silently', () => {
    const bad: ConfigRow = { path: 'oops', section: 'oops', doc: 'Nothing to show.', report: 'value', elsewhere: 'same' };

    expect(() => renderWith([...CONFIG_REFERENCE, bad])).toThrow('CONFIG_REFERENCE row "oops" has no default and no example');
  });

  const sections = ['model', 'budget', 'crawl', 'impact', 'perf', 'lighthouse'];

  it.each(sections)('uncommenting the first line of "%s" and two of its settings gives those two, and not the last one only', (section) => {
    const open = lines.indexOf(`# ${section}:`);
    const keys = lines.flatMap((l, i) => (i > open && /^# {3}[A-Za-z]+:/.test(l) ? [i] : [])).slice(0, 2) as [number, number];
    const chosen = keys.map((i) => (lines[i] as string).replace(/^# {3}([A-Za-z]+):.*$/, '$1'));

    const text = lines.map((l, i) => (i === open || keys.includes(i) ? l.slice(MARK.length) : l)).join('\n');

    expect(Object.keys((parse(text) as Record<string, object>)[section] as object)).toEqual(chosen);
  });

  it('is one block for each section of the table: none is opened twice and none is left out', () => {
    const opened = lines.flatMap((l) => /^(?:# ){1,2}([A-Za-z]+):$/.exec(l)?.[1] ?? []);
    const ofTable = [...new Set(CONFIG_REFERENCE.filter((r) => !ACTIVE.includes(r.path) && r.path.includes('.')).map((r) => r.path.split('.')[0]))];

    expect(opened.filter((key) => ofTable.includes(key))).toEqual(ofTable);
  });
});

describe('the config template reads well', () => {
  const header = lines.slice(1, lines.indexOf(''));

  it('has a short comment at the top that names the docs and says the two rules', () => {
    expect(header.length).toBeLessThanOrEqual(8);
    expect(header.join('\n')).toContain('docs/config.md');
    expect(header.join('\n')).toContain("A setting inside a block needs the block's first line too.");
    expect(header.join('\n')).toContain('A setting with no default is marked Example, and its line has a second `# `: remove that one too.');
  });

  it('has only settings, marked settings and explanations that end as a sentence does', () => {
    const strays = lines.slice(1).filter((l) => l.startsWith('##') && !/[.:;]$/.test(l));

    expect(strays).toEqual([]);
  });

  it('keeps every line under 120 characters, and indents by two spaces a level under its marks', () => {
    const long = lines.filter((l) => l.length >= 120);
    const odd = lines.filter((l) => {
      const code = l.replace(/^(?:## ?|(?:# )+)/, '');
      return (code.length - code.trimStart().length) % 2 === 1;
    });

    expect(long).toEqual([]);
    expect(odd).toEqual([]);
  });

  it('puts one line of explanation above each setting of the top level', () => {
    for (const row of CONFIG_REFERENCE.filter((r) => !ACTIVE.includes(r.path) && !r.path.includes('.'))) {
      const isExample = row.noDefault === true;
      const at = lines.indexOf(`## ${isExample ? 'Example. ' : ''}${row.doc}`);
      expect(at, row.path).toBeGreaterThan(-1);
      expect(lines[at + 1], row.path).toMatch(new RegExp(`^${isExample ? '# # ' : '# '}${row.path}:`));
    }
  });
});
