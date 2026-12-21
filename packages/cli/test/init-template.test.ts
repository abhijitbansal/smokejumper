// The config that `init` writes. Two things matter most: the file loads under `npx` with nothing installed (the bug that started
// this: `import { defineConfig } from 'smokejumper'` fails with "Cannot find package"), and it is made from CONFIG_REFERENCE, so a
// setting added to that table shows up in the file by itself. The uncommenting below is this file's own simple code, not the
// generator's: a comment line whose text ends in `,` `{` or `[` is a setting line, every other comment is an explanation.
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { CONFIG_REFERENCE, loadConfig, resolveConfig, type ConfigRow } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runInit } from '../src/commands/init';
import { renderConfigTemplate } from '../src/init/config-template';
import { configTemplate } from '../src/init/templates';
import { fakeIo } from './fake-io';

const execFileAsync = promisify(execFile);
const REPOSITORY = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const AUTH_FILE = 'smokejumper/auth.setup.mts';
/** What stays on in the file: the three settings that are detected or needed for a first run, not defaults. */
const ACTIVE = ['baseURL', 'framework', 'auth'];

const SETTING_LINE = /^(\s*)\/\/ (?!\/\/)(.*[,{[])$/;

/** The line index where the examples start: the heading that follows the defaults. */
const examplesAt = (lines: string[]): number => lines.findIndex((line) => line.startsWith('  // Examples:'));

/** `text` with the `// ` taken off every setting line between `from` and `to` (line indexes), as a person does in an editor. */
function uncomment(text: string, from = 0, to = Number.POSITIVE_INFINITY): string {
  return text
    .split('\n')
    .map((line, i) => {
      const match = i >= from && i < to ? SETTING_LINE.exec(line) : null;
      return match === null ? line : `${match[1]}${match[2]}`;
    })
    .join('\n');
}

const defaultsUncommented = (text: string): string => uncomment(text, 0, examplesAt(text.split('\n')));
const examplesUncommented = (text: string): string => uncomment(text, examplesAt(text.split('\n')));

const get = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((at, key) => (typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[key] : undefined), value);

const defaultRows = (rows: readonly ConfigRow[] = CONFIG_REFERENCE): ConfigRow[] => rows.filter((r) => !ACTIVE.includes(r.path) && r.default !== undefined);
const exampleRows = (rows: readonly ConfigRow[] = CONFIG_REFERENCE): ConfigRow[] => rows.filter((r) => !ACTIVE.includes(r.path) && r.noDefault === true);

const TEMPLATE = configTemplate('generic', AUTH_FILE);

interface Loaded {
  code: number;
  stdout: string;
  stderr: string;
}

/** Imports a config in a real Node process, in a folder with no smokejumper package (vitest would hide what Node does), and gives its default export as JSON. */
async function loadInNode(dir: string, file: string, env: Record<string, string> = {}): Promise<Loaded> {
  const script = [
    "const { pathToFileURL } = await import('node:url');",
    'const config = await import(pathToFileURL(process.env.SJ_CONFIG).href);',
    'process.stdout.write(JSON.stringify(config.default));',
  ].join('\n');
  const base: NodeJS.ProcessEnv = { ...process.env, SJ_CONFIG: file, ...env };
  for (const key of ['PREVIEW_URL', 'NODE_OPTIONS', 'NODE_PATH']) delete base[key];
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, env: base });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: unknown; stdout?: string; stderr?: string };
    if (typeof err.code !== 'number') throw e;
    return { code: err.code, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

/** Writes `text` as a config in a new folder and loads it in Node; the JSON it gives, parsed. */
async function loaded(text: string, env: Record<string, string> = {}, name = 'smokejumper.config.mts'): Promise<Record<string, unknown>> {
  const dir = await makeTempDir('sj-template-');
  await writeFile(join(dir, name), text);
  const r = await loadInNode(dir, join(dir, name), env);
  expect(r.code, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as Record<string, unknown>;
}

/** Every `process.env.NAME` the text reads, set to a value, as the "variables set" run needs. */
const variablesOf = (text: string): Record<string, string> => Object.fromEntries([...text.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => [m[1] as string, 'value-of-it']));

describe('the config init writes loads with nothing installed (the bug: Cannot find package smokejumper)', () => {
  it.each([
    ['smokejumper.config.ts', '{"type":"module"}'],
    ['smokejumper.config.mts', '{"name":"site"}'],
  ])('%s, written by init into a folder with no smokejumper package, loads in Node', async (name, packageJson) => {
    const dir = await makeTempDir('sj-template-');
    await writeFile(join(dir, 'package.json'), packageJson);
    const f = fakeIo(dir);
    expect(await runInit({}, f.io)).toBe(0);

    const r = await loadInNode(dir, join(dir, name));

    expect(r.stderr).not.toContain('Cannot find package');
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      baseURL: 'http://localhost:3000',
      framework: 'generic',
      auth: { user: { storageState: '.auth/user.json', setup: name.endsWith('.mts') ? 'smokejumper/auth.setup.mts' : 'smokejumper/auth.setup.ts' } },
    });
  });

  it('loadConfig reads it, too, with no package installed', async () => {
    const dir = await makeTempDir('sj-template-');
    await runInit({}, fakeIo(dir).io);

    const config = await loadConfig(dir);

    expect(config).toMatchObject({ baseURL: 'http://localhost:3000', framework: 'generic', file: join(dir, 'smokejumper.config.mts'), warnings: [] });
  });

  it('control: the 0.3 template, which imports defineConfig, fails in the same folder, and says what Node says', async () => {
    const dir = await makeTempDir('sj-template-');
    const legacy = "import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: 'http://localhost:3000' });\n";
    await writeFile(join(dir, 'smokejumper.config.mts'), legacy);

    const r = await loadInNode(dir, join(dir, 'smokejumper.config.mts'));

    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain("Cannot find package 'smokejumper' imported from");
  });
});

describe('the config template is made from CONFIG_REFERENCE', () => {
  it('starts with a type-only import and ends with satisfies, so Node erases both', () => {
    expect(TEMPLATE).toContain("\nimport type { SmokejumperConfig } from 'smokejumper';\n");
    expect(TEMPLATE.endsWith('} satisfies SmokejumperConfig;\n')).toBe(true);
    expect(TEMPLATE).not.toContain('defineConfig');
  });

  it('keeps baseURL, framework and auth on, and every other setting off', async () => {
    const config = await loaded(TEMPLATE);

    expect(config).toEqual({
      baseURL: 'http://localhost:3000',
      framework: 'generic',
      auth: { user: { storageState: '.auth/user.json', setup: AUTH_FILE } },
    });
  });

  it('has the text of the doc of every row once, in the file', () => {
    const missing = CONFIG_REFERENCE.filter((r) => !ACTIVE.includes(r.path)).map((r) => ({ path: r.path, count: TEMPLATE.split(`// ${r.doc}\n`).length - 1 })).filter((r) => r.count !== 1);

    expect(missing).toEqual([]);
  });

  it('shows a row that is added to the table, with its explanation and its default, without a change of the generator', () => {
    const added: ConfigRow = { path: 'budget.maxToolCalls', section: 'budget', doc: 'The most tool calls one run may make.', report: 'value', elsewhere: 'same', default: 25 };
    const another: ConfigRow = { path: 'freshTopLevel', section: 'freshTopLevel', doc: 'A new top-level setting.', report: 'value', elsewhere: 'same', default: ['a', 'b'] };
    const text = renderConfigTemplate([...CONFIG_REFERENCE, added, another], { baseURL: 'http://localhost:3000', framework: 'generic', authSetupFile: AUTH_FILE });

    expect(text).toContain('  //   // The most tool calls one run may make.\n  //   maxToolCalls: 25,\n');
    expect(text).toContain("  // A new top-level setting.\n  // freshTopLevel: ['a', 'b'],\n");
  });

  it('refuses a row with neither a default nor an example, so a setting is never left out silently', () => {
    const bad: ConfigRow = { path: 'oops', section: 'oops', doc: 'Nothing to show.', report: 'value', elsewhere: 'same' };

    expect(() => renderConfigTemplate([...CONFIG_REFERENCE, bad], { baseURL: 'http://localhost:3000', framework: 'generic', authSetupFile: AUTH_FILE })).toThrow(
      'CONFIG_REFERENCE row "oops" has no default and no example',
    );
  });

  it('with the defaults uncommented, loads and gives the value of every default row', async () => {
    const config = await loaded(defaultsUncommented(TEMPLATE));

    const wrong = defaultRows().filter((r) => JSON.stringify(get(config, r.path)) !== JSON.stringify(r.default)).map((r) => r.path);
    expect(wrong).toEqual([]);
  });

  it('with the defaults uncommented, resolves to the same config as with none (the defaults are the defaults)', async () => {
    const dir = '/project';
    const written = resolveConfig(await loaded(TEMPLATE), dir, null);
    const all = resolveConfig(await loaded(defaultsUncommented(TEMPLATE)), dir, null);

    // http.ignoreHTTPSErrors is the one default the schema leaves absent (T1, deviation 4): its row says false, and false is what an absent value does
    expect(written.http.ignoreHTTPSErrors).toBeUndefined();
    expect(all.http.ignoreHTTPSErrors).toBe(false);
    expect({ ...all, http: { ...all.http, ignoreHTTPSErrors: undefined } }).toEqual({ ...written, http: { ...written.http, ignoreHTTPSErrors: undefined } });
  });

  it('with the examples uncommented and their variables set, loads and resolves, and every example row has a value', async () => {
    const text = examplesUncommented(TEMPLATE);
    const config = await loaded(text, variablesOf(text));

    const resolved = resolveConfig(config, '/project', null);

    const absent = exampleRows().filter((r) => get(config, r.path) === undefined).map((r) => r.path);
    expect(absent).toEqual([]);
    expect(resolved.crawl.auth).toBe('user');
    expect(resolved.http.headers).toEqual({ 'x-vercel-protection-bypass': 'value-of-it' });
  });

  it('control: the same examples with their variables unset load, and the config then fails on the empty header, loudly', async () => {
    const config = await loaded(examplesUncommented(TEMPLATE));

    expect(() => resolveConfig(config, '/project', null)).toThrow(/invalid config key "http\.headers/);
  });

  it('accounts for every row of the table: each is on, a default or an example', async () => {
    const defaults = await loaded(defaultsUncommented(TEMPLATE));
    const examples = await loaded(examplesUncommented(TEMPLATE), variablesOf(examplesUncommented(TEMPLATE)));

    const missing = CONFIG_REFERENCE.filter((r) => !ACTIVE.includes(r.path))
      .filter((r) => get(defaults, r.path) === undefined && get(examples, r.path) === undefined)
      .map((r) => r.path);

    expect(missing).toEqual([]);
  });

  // The dangerous form is one line per key (`// crawl: { maxPages: 50 },`): two of them are two `crawl` keys, and the last one wins
  // with no error. A section is a block, so the keys of it that a person uncomments are all in the one object.
  const blockOf = (section: string): { open: number; close: number; keyLines: number[] } => {
    const open = TEMPLATE.split('\n').findIndex((l) => l === `  // ${section}: {`);
    const close = TEMPLATE.split('\n').findIndex((l, i) => i > open && l === '  // },');
    const keyLines = TEMPLATE.split('\n').flatMap((l, i) => (i > open && i < close && /^ {2}\/\/ {3}[A-Za-z]+: .*,$/.test(l) ? [i] : []));
    return { open, close, keyLines };
  };
  const sections = ['model', 'budget', 'crawl', 'impact', 'perf', 'lighthouse'];

  it.each(sections)('uncommenting the block of "%s" and two of its keys gives those two keys, and not the last one only', async (section) => {
    const { open, close, keyLines } = blockOf(section);
    const [first, second] = keyLines as [number, number];
    const lines = TEMPLATE.split('\n');
    const chosen = [first, second].map((i) => (lines[i] as string).replace(/^ {2}\/\/ {3}([A-Za-z]+):.*$/, '$1'));

    const text = lines.map((l, i) => (i === open || i === close || i === first || i === second ? l.replace('// ', '') : l)).join('\n');
    const config = await loaded(text);

    expect(keyLines.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(config[section] as object)).toEqual(chosen);
  });

  it('has a block for each section that holds two or more default settings, so the list above is the table\'s', () => {
    const multi = [...new Set(defaultRows().filter((r) => r.path.includes('.')).map((r) => r.section))].filter((s) => defaultRows().filter((r) => r.section === s).length >= 2);

    expect(sections.filter((s) => !multi.includes(s))).toEqual([]);
    expect(multi.filter((s) => !sections.includes(s) && s !== 'checks')).toEqual([]);
  });

  it('is one block for each section of the defaults: no section is written twice', () => {
    const defaults = TEMPLATE.split('\n').slice(0, examplesAt(TEMPLATE.split('\n')));
    const opened = defaults.filter((l) => /^ {2}\/\/ [A-Za-z]+: [{[]$/.test(l));

    expect(new Set(opened).size).toBe(opened.length);
  });
});

describe('the config template reads well', () => {
  const lines = TEMPLATE.split('\n');

  it('has a short comment at the top, and every comment line is a setting or one sentence that ends in a full stop', () => {
    const header = lines.slice(0, lines.indexOf("import type { SmokejumperConfig } from 'smokejumper';"));
    const strays = lines.filter((l) => /^\s*\/\/ /.test(l) && !SETTING_LINE.test(l) && !/[.:;]$/.test(l));

    expect(header.length).toBeLessThanOrEqual(7);
    expect(strays).toEqual([]);
  });

  it('keeps every line under 120 characters, and indents by two spaces a level', () => {
    const long = lines.filter((l) => l.length >= 120);
    const odd = lines.filter((l) => (l.length - l.trimStart().length) % 2 === 1);

    expect(long).toEqual([]);
    expect(odd).toEqual([]);
  });

  it('puts one line of explanation above each setting, never two settings under one', () => {
    const settings = defaultRows().filter((r) => !r.path.includes('.'));

    for (const row of settings) {
      const at = lines.findIndex((l) => l === `  // ${row.doc}`);
      expect(lines[at + 1], row.path).toMatch(new RegExp(`^ {2}// ${row.path}: `));
    }
  });

  it('keeps a secret out of the file: an example reads it from an environment variable, with an empty fallback', () => {
    const secrets = TEMPLATE.split('\n').filter((l) => /password|bypass/i.test(l) && SETTING_LINE.test(l));

    expect(secrets.length).toBeGreaterThan(0);
    for (const line of secrets) expect(line).toMatch(/process\.env\.[A-Z_]+ \?\? ''/);
  });

  it('names the docs, and says the section rule and the examples rule', () => {
    expect(TEMPLATE).toContain('docs/config.md');
    expect(TEMPLATE).toContain("A setting inside a block needs the block's first and last line too.");
    expect(TEMPLATE).toContain('  // Examples: these settings have no default.');
  });
});

describe('the config template type-checks against SmokejumperConfig', () => {
  const variants: Record<string, string> = {
    'as written': TEMPLATE,
    'with the defaults uncommented': defaultsUncommented(TEMPLATE),
    'with the examples uncommented': examplesUncommented(TEMPLATE),
    // the control: a type error in a value is reported, so a clean result means something
    'control: a string where a number belongs': defaultsUncommented(TEMPLATE).replace('maxMinutes: 10,', "maxMinutes: '10',"),
  };
  const diagnostics = new Map<string, string[]>();

  beforeAll(async () => {
    const dir = await makeTempDir('sj-template-types-');
    await writeFile(join(dir, 'package.json'), '{"type":"module"}');
    const files = Object.keys(variants).map((name, i) => ({ name, file: join(dir, `variant-${i}.mts`) }));
    for (const { name, file } of files) await writeFile(file, variants[name] as string);
    const program = ts.createProgram(
      files.map((f) => f.file),
      {
        noEmit: true,
        strict: true,
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        skipLibCheck: true,
        types: ['node'],
        typeRoots: [join(REPOSITORY, 'node_modules', '@types')],
        paths: { smokejumper: [join(REPOSITORY, 'packages', 'cli', 'src', 'index.ts')] },
      },
    );
    for (const { name, file } of files) {
      const source = program.getSourceFile(file);
      diagnostics.set(name, ts.getPreEmitDiagnostics(program, source).map((d) => `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`));
    }
  }, 120_000);

  it.each(['as written', 'with the defaults uncommented', 'with the examples uncommented'])('%s: no type error', (name) => {
    expect(diagnostics.get(name)).toEqual([]);
  });

  it('control: a value of the wrong type is reported', () => {
    const found = diagnostics.get('control: a string where a number belongs') ?? [];

    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^2322: .*string.*number/);
  });
});
