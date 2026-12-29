// The YAML config (design 2026-12-21-yaml-config, D428), through the real loader: what a file gives, what `${NAME}` does, and
// one plain error for each mistake, which never holds a line or a value of the file and never a value of the environment.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fc, it as prop } from '@fast-check/vitest';
import { readConfigYaml } from '../src/config-yaml';
import { CONFIG_REFERENCE, ConfigError, loadConfig, loadConfigFile, TOP_KEYS, type ResolvedConfig } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

type Env = Record<string, string | undefined>;

const ACCEPTED = TOP_KEYS.join(', ');

async function write(text: string, name = 'smokejumper.config.yaml'): Promise<string> {
  const file = join(await makeTempDir('sj-yaml-'), name);
  await writeFile(file, text);
  return file;
}

const load = async (text: string, env: Env = {}): Promise<ResolvedConfig> => loadConfigFile(await write(text), env);

/** A valid config with `lines` after its `baseURL`. */
const withBase = (lines: string): string => `baseURL: http://x\n${lines}`;

/** The message of the `ConfigError` that loading `text` throws, without the file name it starts with. */
async function refused(text: string, env: Env = {}): Promise<string> {
  const file = await write(text);
  const error = await loadConfigFile(file, env).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ConfigError);
  const { message } = error as ConfigError;
  expect(message.startsWith(`${file}: `), message).toBe(true);
  return message.slice(file.length + 2);
}

describe('a YAML config', () => {
  it('gives the settings of the file, nested and in lists, with the defaults for the rest', async () => {
    const config = await load(
      [
        '# the app',
        'baseURL: http://localhost:3100',
        'framework: nextjs-app',
        'auth:',
        '  user:',
        '    storageState: .auth/user.json',
        '    setup: smokejumper/auth.setup.ts',
        'exclude:',
        "  - '/admin/**'",
        'budget: { maxMinutes: 3 }',
        '',
      ].join('\n'),
    );

    expect(config).toMatchObject({
      baseURL: 'http://localhost:3100',
      framework: 'nextjs-app',
      auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
      exclude: ['/admin/**'],
      budget: { maxMinutes: 3, maxUsdPerRun: 0.5 },
      runsDir: '.smokejumper/runs',
    });
  });

  it.each(['smokejumper.config.yaml', 'smokejumper.config.yml', 'other.YAML'])('reads %s as YAML', async (name) => {
    expect((await loadConfigFile(await write('baseURL: http://y\n', name), {})).baseURL).toBe('http://y');
  });

  it('reads a byte order mark and CRLF line endings', async () => {
    const config = await load('﻿baseURL: http://x\r\nloginPaths:\r\n  - /in\r\n');

    expect([config.baseURL, config.loginPaths]).toEqual(['http://x', ['/in']]);
  });

  it('is read again on every load: nothing is kept', async () => {
    const file = await write('baseURL: http://first\n');
    const first = await loadConfigFile(file, {});
    await writeFile(file, 'baseURL: http://second\n');

    expect([first.baseURL, (await loadConfigFile(file, {})).baseURL]).toEqual(['http://first', 'http://second']);
  });

  it('reads the words of YAML 1.2: off and yes are text', async () => {
    const config = await load(withBase('specsDir: off\nrunsDir: yes\n'));

    expect([config.specsDir, config.runsDir]).toEqual(['off', 'yes']);
  });

  it('reads by YAML 1.2 under a %YAML 1.1 line too', async () => {
    const config = await load('%YAML 1.1\n---\nbaseURL: http://x\nspecsDir: off\nrunsDir: 2026-12-21\n');

    expect([config.specsDir, config.runsDir]).toEqual(['off', '2026-12-21']);
  });

  it('that is nested far too deeply is refused in our words', async () => {
    expect(await refused(`a: ${'['.repeat(20_000)}${']'.repeat(20_000)}\n`)).toMatch(/nested|brackets|anchors/);
  });

  it('takes anchors and aliases', async () => {
    const config = await load(withBase('impact:\n  ignore: &files [a.md]\n  global: *files\n'));

    expect(config.impact).toEqual({ ignore: ['a.md'], global: ['a.md'] });
  });

  it.each(['["!"]', '[""]'])('refuses an impact.ignore entry that names no path: %s', async (list) => {
    expect(await refused(withBase(`impact:\n  ignore: ${list}\n`))).toContain('must name a path (put an entry that starts with ! in quotes)');
  });

  it('is found by the lookup and reads the variables of the environment it is given', async () => {
    const file = await write('baseURL: ${SJ_ADDRESS}\n');

    const config = await loadConfig(join(file, '..'), undefined, { env: { SJ_ADDRESS: 'http://from-env' } });

    expect([config?.baseURL, config?.file]).toEqual(['http://from-env', file]);
  });

  it('that cannot be read says so with the error code', async () => {
    const file = join(await makeTempDir('sj-yaml-'), 'gone.yaml');

    await expect(loadConfigFile(file, {})).rejects.toThrow(`could not load ${file}: ENOENT`);
  });
});

describe('${NAME} in a text value', () => {
  it.each([
    ['the value of the variable', '${A}', { A: 'one' }, 'one'],
    ['anywhere in the text, more than once', 'x-${A}-${B}-${A}', { A: 'one', B: 'two' }, 'x-one-two-one'],
    ['the default when unset', '${A:-fall back}', {}, 'fall back'],
    ['the default when empty', '${A:-fall back}', { A: '' }, 'fall back'],
    ['the variable over the default', '${A:-fall back}', { A: 'one' }, 'one'],
    ['an empty default', 'x${A:-}y', {}, 'xy'],
    ['a default that holds : - and $', '${A:-http://h:1/a-$b}', {}, 'http://h:1/a-$b'],
    ['$${ as a literal ${', '$${A} and $${', { A: 'one' }, '${A} and ${'],
    ['$$${ as $ and a literal ${', '$$${A}', { A: 'one' }, '$${A}'],
    ['a $ without a brace as plain text', 'cost $5, $A and $$', { A: 'one' }, 'cost $5, $A and $$'],
    ['a value that is itself a reference, not read again', '${A}', { A: '${B}', B: 'no' }, '${B}'],
    ['a value with $ patterns of a replacement', '${A}', { A: "$& $1 $$ $'" }, "$& $1 $$ $'"],
    ['a value that would be YAML', '${A}', { A: 'x\nruns: [1]' }, 'x\nruns: [1]'],
  ])('gives %s', async (_case, written, env, expected) => {
    // `model.name` takes any text, a line break too; a path setting does not
    const config = await load(withBase(`model:\n  name: ${JSON.stringify(written)}\n`), env);

    expect(config.model.name).toBe(expected);
  });

  it('works without quotes in a block value, and in a list', async () => {
    const config = await load('baseURL: ${A:-http://x}\nloginPaths:\n  - /${B}\n', { B: 'in' });

    expect([config.baseURL, config.loginPaths]).toEqual(['http://x', ['/in']]);
  });

  it('is never replaced in a key', async () => {
    const config = await load(withBase("auth:\n  '${A}':\n    storageState: s.json\n"), { A: 'user' });

    expect(Object.keys(config.auth)).toEqual(['${A}']);
  });

  it.each(['constructor', '__proto__', 'toString'])('does not take %s for a set variable: only the environment\'s own names count', async (name) => {
    expect(await refused(withBase(`specsDir: \${${name}}\n`), {})).toBe(
      `config key "specsDir": the environment variable ${name} is not set or is empty; set it, or give a default: \${${name}:-text}`,
    );
  });

  it.each([
    ['unset', {}],
    ['empty', { TOKEN: '' }],
  ])('names the setting and the variable when the variable is %s', async (_case, env) => {
    expect(await refused(withBase('http:\n  headers:\n    x-bypass: ${TOKEN}\n'), env)).toBe(
      'config key "http.headers.x-bypass": the environment variable TOKEN is not set or is empty; set it, or give a default: ${TOKEN:-text}',
    );
  });

  it('names the place in a list', async () => {
    expect(await refused(withBase("loginPaths:\n  - /a\n  - '/${B}'\n"))).toBe(
      'config key "loginPaths.1": the environment variable B is not set or is empty; set it, or give a default: ${B:-text}',
    );
  });

  const NOT_A_NAME =
    'config key "specsDir": "${" must be followed by the name of an environment variable (letters, digits and _, not starting with a digit) and "}", or by ":-", a default and "}"; write "$${" for a literal "${"';

  it.each(['${1A}', '${a-b}', '${}', '${ A }', '${A:x}', '${A-x}', '${:-x}', '${hunter2 secret}'])('refuses %s as no variable name, and does not print it', async (written) => {
    expect(await refused(withBase(`specsDir: '${written}'\n`), { A: 'one' })).toBe(NOT_A_NAME);
  });

  it.each(['${A', 'x${A:-y', '${', 'a${b'])('refuses %s, which has no closing brace', async (written) => {
    expect(await refused(withBase(`specsDir: '${written}'\n`), { A: 'one', b: '2' })).toBe(
      'config key "specsDir": "${" has no closing "}"; write "$${" for a literal "${"',
    );
  });

  it('refuses a reference inside a default', async () => {
    expect(await refused(withBase("specsDir: '${A:-${B}}'\n"), { B: 'two' })).toBe(
      'config key "specsDir": a default, after ":-", cannot hold "${": references are not nested',
    );
  });

  prop.prop([fc.string()])('leaves every text without "${" as it is', async (text) => {
    fc.pre(!text.includes('${'));
    const config = await load(withBase(`model:\n  name: ${JSON.stringify(`m${text}`)}\n`), {});

    expect(config.model.name).toBe(`m${text}`);
  });

  prop.prop([fc.string()])('gives a text back whole when every "${" is written "$${"', async (text) => {
    const written = `m${text}`.replaceAll('${', () => '$${');
    const config = await load(withBase(`model:\n  name: ${JSON.stringify(written)}\n`), {});

    expect(config.model.name).toBe(`m${text}`);
  });
});

describe('a mistake in the file', () => {
  const SECRET = 'S3cretValue';

  it.each([
    ['a key twice', `a: 1\na: ${SECRET}\n`, 'line 2, column 1: the same key is written twice; keep one'],
    ['a key twice inside a block', `http:\n  headers: {}\n  headers: ${SECRET}\n`, 'line 3, column 3: the same key is written twice; keep one'],
    ['a tab as indentation', `http:\n\theaders: ${SECRET}\n`, 'line 2, column 1: a tab is used to indent; use spaces'],
    ['two documents', `baseURL: http://x\n---\nx: ${SECRET}\n`, 'line 2, column 1: a second document starts here (---); a config is one document'],
    ['an unknown tag', `baseURL: !!js/function ${SECRET}\n`, 'line 1, column 10: a tag (such as !!name) that is not part of plain YAML; remove it'],
    ['a tag of YAML 1.1', `baseURL: !!binary ${SECRET}\n`, 'line 1, column 10: a tag (such as !!name) that is not part of plain YAML; remove it'],
    ['a tag of its own', `baseURL: !secret ${SECRET}\n`, 'line 1, column 10: a tag (such as !!name) that is not part of plain YAML; remove it'],
    ['an unknown directive', `%FOO ${SECRET}\n---\nbaseURL: http://x\n`, 'line 1, column 1: a line that starts with % is a YAML directive that is not known; remove it'],
    ['a value that starts with @', `baseURL: @${SECRET}\n`, 'line 1, column 10: a value cannot start with this character; put the value in quotes'],
    ['an unclosed quote', `baseURL: "${SECRET}\n`, 'line 2, column 1: a character is missing, such as a closing quote or bracket, a comma, or a space after ":"'],
    ['an unknown escape', `baseURL: "${SECRET}\\q"\n`, 'line 1, column 22: a text in double quotes has a backslash that starts no known escape; use single quotes, or write the backslash twice'],
    ['a second ": " on a line', `baseURL: a: ${SECRET}\n`, 'line 1, column 10: a key and its value must be on one line each: check for a second ": " on the line, or for a wrong indentation'],
  ])('%s: the position and what is wrong, in our words', async (_case, text, message) => {
    const said = await refused(text);

    expect(said).toBe(message);
  });

  it.each([
    ['in a list', 'exclude: [${SECRET}]\n'],
    ['in braces', 'http: {headers: {a: ${SECRET}}}\n'],
    ['in a list over two lines', 'exclude: [\n  ${SECRET}, b]\n'],
  ])('a ${...} without quotes %s: says to put quotes around it', async (_case, text) => {
    const said = await refused(withBase(text), { SECRET });

    expect(said).toMatch(/^line \d+, column \d+: .*; inside \[ \] or \{ \}, put quotes around \$\{\.\.\.\}$/);
    expect(said).not.toContain(SECRET);
  });

  const STAR = 'a value that starts with * is a YAML alias, and no anchor has that name; a glob that starts with * needs quotes: \'**/login\'';

  it.each([
    ['a glob in a list', 'exclude:\n  - **/login\n', 'line 3, column 5'],
    ['a glob in brackets', 'exclude: [**/login]\n', 'line 2, column 11'],
    ['an alias to no anchor', `specsDir: *${SECRET}\n`, 'line 2, column 11'],
  ])('%s: the position, and that a glob needs quotes', async (_case, text, at) => {
    expect(await refused(withBase(text))).toBe(`${at}: ${STAR}`);
  });

  it('refuses aliases that expand to too many values, in our words', async () => {
    const bomb = ['a: &a [x,x,x,x,x,x,x,x,x]'];
    for (const [name, of] of [['b', 'a'], ['c', 'b'], ['d', 'c'], ['e', 'd'], ['f', 'e']]) bomb.push(`${name}: &${name} [*${of},*${of},*${of},*${of},*${of},*${of},*${of},*${of},*${of}]`);

    expect(await refused(bomb.join('\n'))).toBe('the aliases (*name) of the file expand to too many values; write the values out');
  });

  it('refuses an anchor that is used inside its own value', async () => {
    expect(await refused(withBase('impact: &again\n  ignore: [a]\n  again: *again\n'))).toBe('an anchor (&name) is used inside its own value; write the values out');
  });

  const EMPTY_NAME = 'a name (a key) cannot be empty';
  const CONTROL_NAME = 'a name (a key) cannot hold a control character';

  // the settings are an object, so a key is its text: `1` and `"1"` are one key, and `~` is the empty one
  it.each([
    ['a number and the same text', 'http:\n  headers:\n    1: a\n    "1": b\n', 'the same key is written twice; keep one'],
    ['true and the same text', 'auth:\n  true: { storageState: a }\n  "true": { storageState: b }\n', 'the same key is written twice; keep one'],
    ['nothing and an empty text', 'auth:\n  ~: { storageState: a }\n  "": { storageState: b }\n', EMPTY_NAME],
    ['a sign-in named with nothing', 'auth:\n  ~: { storageState: a }\n', EMPTY_NAME],
    ['a sign-in named with an empty text', 'auth:\n  "": { storageState: a }\n', EMPTY_NAME],
    ['a merge key', 'auth:\n  a: &a { storageState: a }\n  b:\n    <<: *a\n', 'merge keys (<<) are not supported; write the settings out'],
    ['an escape in a name', 'auth:\n  "a\\eb": { storageState: a }\n', CONTROL_NAME],
    ['a line break in a name', 'model:\n  pricing:\n    "a\\nb": { inputPerMTok: 1, outputPerMTok: 1 }\n', CONTROL_NAME],
  ])('%s: refused at its position', async (_case, text, what) => {
    const said = await refused(withBase(text));

    expect(said.replace(/^line \d+, column \d+: /, '')).toBe(what);
    expect(said).toMatch(/^line \d+, column \d+: /);
  });

  // a name that only looks odd stays a name
  it('control: takes a model id with a colon and a slash, and a sign-in named with digits', async () => {
    const config = await load(withBase('model:\n  pricing:\n    llama3:8b/q4: { inputPerMTok: 1, outputPerMTok: 1 }\nauth:\n  1: { storageState: a }\n'), {});

    expect([Object.keys(config.model.pricing), Object.keys(config.auth)]).toEqual([['llama3:8b/q4'], ['1']]);
  });

  it.each<[string, string]>([
    ['specsDir', 'specsDir: "a\\0b"\n'],
    ['runsDir', 'runsDir: "a\\eb"\n'],
    ['cache.dir', 'cache: { dir: "a\\nb" }\n'],
    ['baseline.file', 'baseline: { file: "a\\tb" }\n'],
    ['auth.a.storageState', 'auth: { a: { storageState: "a\\rb" } }\n'],
    ['auth.a.setup', 'auth: { a: { storageState: s, setup: "a\\0b" } }\n'],
  ])('a control character in %s is refused', async (path, text) => {
    expect(await refused(withBase(text))).toBe(`invalid config key "${path}": a path cannot hold a line break or another control character`);
  });

  // a block scalar keeps the line break at its end, which nobody sees, and the value is not printed
  it.each<[string, string]>([
    ['a block', 'specsDir: |\n  smokejumper/specs\n'],
    ['a value of the environment', 'specsDir: ${SPECS}\n'],
  ])('names the line break of a path that ends in one, in %s', async (_case, text) => {
    expect(await refused(withBase(text), { SPECS: 'smokejumper/specs\n' })).toBe('invalid config key "specsDir": a path cannot hold a line break or another control character');
  });

  it.each([
    ['a list', `[${SECRET}]: 1\n`],
    ['a block of settings', `{${SECRET}: 1}: 2\n`],
    ['an alias', `a: &k ${SECRET}\n*k : 2\n`],
  ])('refuses a key that is %s, and prints no warning of the parser', async (_case, text) => {
    const warnings: string[] = [];
    const seen = (warning: Error): void => void warnings.push(warning.message);
    process.on('warning', seen);

    const said = await refused(text);
    await new Promise((resolve) => setImmediate(resolve));
    process.off('warning', seen);

    expect(said).toMatch(/^line \d+, column \d+: a key must be plain text$/);
    expect(warnings).toEqual([]);
  });

  it.each([
    ['an empty file', ''],
    ['only comments', '# baseURL: http://x\n'],
    ['a list', `- ${SECRET}\n`],
    ['a plain text', `${SECRET}\n`],
  ])('%s: the config must be settings, with the accepted keys', async (_case, text) => {
    expect(await refused(text)).toBe(`the config must be settings (\`key: value\`); accepted keys: ${ACCEPTED}`);
  });

  it.each([
    ['a setting', 'baseURL:\n', 'baseURL'],
    ['a block', withBase('budget:\n'), 'budget'],
    ['a setting in a block', withBase('budget:\n  maxMinutes:\n'), 'budget.maxMinutes'],
    ['a list entry', withBase('exclude:\n  -\n'), 'exclude.0'],
    ['~', withBase('specsDir: ~\n'), 'specsDir'],
    ['null', withBase('crawl: {auth: null}\n'), 'crawl.auth'],
  ])('%s with nothing after the colon: it has no value', async (_case, text, path) => {
    expect(await refused(text)).toBe(`config key "${path}" has no value: give it one, or remove the line`);
  });

  it.each([
    ['a password', `http:\n  credentials: {username: ci, password:${SECRET}}\n`, 'http.credentials'],
    ['a header', `http:\n  headers: {x-bypass:${SECRET}}\n`, 'http.headers'],
    ['a key with a space', `http:\n  headers: {x-bypass ${SECRET}}\n`, 'http.headers'],
  ])('does not print a key that holds %s written without the space after ":"', async (_case, text, block) => {
    const said = await refused(withBase(text));

    expect(said).toBe(`config key "${block}" holds a key with no value that looks like a key and its value: put a space after the ":" (key: value)`);
  });

  it.each([
    ['app:\n  version: 1.4\n', 'app.version'],
    ['model:\n  name: 5\n', 'model.name'],
    ['specsDir: true\n', 'specsDir'],
    ['http:\n  headers:\n    x-a: 12345\n', 'http.headers.x-a'],
  ])('a number or a switch where text is needed (%j): says to put it in quotes', async (text, path) => {
    expect(await refused(withBase(text))).toBe(`invalid config key "${path}": must be text; put it in quotes`);
  });

  it('a tag or code runs nothing', async () => {
    const holder = globalThis as { __sjYamlRan?: boolean };
    holder.__sjYamlRan = false;

    await refused('baseURL: !!js/function "function(){ globalThis.__sjYamlRan = true }"\n');
    await load("baseURL: http://x\nspecsDir: 'globalThis.__sjYamlRan = true'\n");

    expect(holder.__sjYamlRan).toBe(false);
  });
});

describe('a value that came from ${...} is never printed', () => {
  const VALUE = 'zz-from-the-environment';

  it.each([
    ['baseURL: ${V}\n', 'invalid config key "baseURL": must be an absolute http(s) URL'],
    ['baseURL: http://x\nframework: ${V}\n', 'invalid config key "framework": must be one of nextjs-app, nextjs-pages, remix, react-router, generic, astro, vite'],
    ['baseURL: http://x\nmodel:\n  judge: ${V}\n', 'invalid config key "model.judge": must be one of off, advisory'],
  ])('%j: the error says what is accepted and no "got"', async (text, message) => {
    expect(await refused(text, { V: VALUE })).toBe(message);
  });

  it('control: the same text written in the file is printed', async () => {
    expect(await refused(`baseURL: ${VALUE}\n`)).toBe(`invalid config key "baseURL": must be an absolute http(s) URL (got "${VALUE}")`);
  });

  it('a default counts as from ${...}, and a literal $${ does not', async () => {
    expect(await refused(`baseURL: \${UNSET:-${VALUE}}\n`)).toBe('invalid config key "baseURL": must be an absolute http(s) URL');
    expect(await refused("baseURL: '$${V}'\n")).toBe('invalid config key "baseURL": must be an absolute http(s) URL (got "${V}")');
  });

  const NOT_FROM_ENV = (path: string, what: string): string =>
    `invalid config key "${path}": ${what} cannot come from the environment (\${...} always gives text); write it in the file`;

  it.each(CONFIG_REFERENCE.filter((r) => typeof r.default === 'number' || r.path === 'concurrency').map((r) => r.path))('%s from ${...}: a number cannot come from the environment', async (path) => {
    expect(await refused(withBase(nested(path, '${V}')), { V: '5' })).toBe(NOT_FROM_ENV(path, 'a number'));
  });

  it.each(CONFIG_REFERENCE.filter((r) => typeof r.default === 'boolean').map((r) => r.path))('%s from ${...}: a switch cannot come from the environment', async (path) => {
    expect(await refused(withBase(nested(path, '${V}')), { V: 'true' })).toBe(NOT_FROM_ENV(path, 'true or false'));
  });

  it('a price from ${...}: a number cannot come from the environment', async () => {
    expect(await refused(withBase('model:\n  pricing:\n    m:\n      inputPerMTok: ${V}\n      outputPerMTok: 1\n'), { V: '1' })).toBe(
      NOT_FROM_ENV('model.pricing.m.inputPerMTok', 'a number'),
    );
  });

  it.each(['width', 'height'])('a screen %s from ${...}: a number cannot come from the environment', async (key) => {
    const screen = { name: 'mine', width: 800, height: 600, [key]: '${V}' };

    expect(await refused(withBase(`viewports:\n  - ${JSON.stringify(screen)}\n`), { V: '800' })).toBe(NOT_FROM_ENV(`viewports.0.${key}`, 'a number'));
  });

  const HIDDEN = (path: string): string => `invalid config key "${path}": the value from \${...} is not one this setting accepts (it is not shown)`;

  it.each([
    ['a screen name', 'viewports:\n  - ${V}\n', 'viewports.0'],
    ['the name of a screen of your own', 'viewports:\n  - { name: "${V}", width: 500 }\n  - { name: "${V}", width: 900 }\n', 'viewports.1'],
    ['a ratio', 'viewports:\n  - { name: a, width: 800, ratio: "${V}" }\n', 'viewports.0'],
    ['a route of ignore', 'ignore:\n  - check: console\n    reason: r\n    route: ${V}\n', 'ignore.0.route'],
    ['a match of ignore', 'ignore:\n  - check: console\n    reason: r\n    match: ${V}\n', 'ignore.0.match'],
  ])('%s: the error does not hold it', async (_case, text, path) => {
    const value = path === 'ignore.0.route' ? '/**' : path === 'ignore.0.match' ? '/(/' : VALUE;

    const said = await refused(withBase(text), { V: value });

    expect(said).toBe(HIDDEN(path));
  });

  it('a long request path', async () => {
    expect(await refused(withBase('perf:\n  longRequests:\n    - ${V}\n'), { V: VALUE })).toBe(
      'invalid config key "perf.longRequests": the value from ${...} must be a path glob that starts with /',
    );
  });

  it('the name of a sign-in for the crawl', async () => {
    expect(await refused(withBase('auth:\n  user:\n    storageState: s.json\ncrawl:\n  auth: ${V}\n'), { V: VALUE })).toBe(
      'invalid config key "crawl.auth": the value from ${...} names no auth; accepted: user',
    );
  });

  // every text setting the loader takes: `TAKEN` load with this value, every other one refuses it without holding it
  const TAKEN = ['loginPaths: ["${V}"]', 'model: { apiKeyEnv: "${V}" }', 'impact: { ignore: ["${V}"] }'];

  it.each([
    'baseURL: ${V}',
    'framework: ${V}',
    'specsDir: ${V}',
    'viewports: ["${V}"]',
    'exclude: ["${V}"]',
    'ignore: [{ check: "${V}", reason: r, rule: x }]',
    'ignore: [{ check: console, reason: r, route: "${V}" }]',
    'auth: { a: { storageState: "${V}", setup: "${V}" } }',
    'loginPaths: ["${V}"]',
    'http: { headers: { cookie: "${V}" } }',
    'http: { headers: { x-a: "${V}" } }',
    'http: { credentials: { username: "${V}", password: "${V}" } }',
    'apiOrigins: ["${V}"]',
    'app: { version: "${V}" }',
    'model: { baseURL: "${V}" }',
    'model: { judge: "${V}" }',
    'model: { apiKeyEnv: "${V}" }',
    'crawl: { exclude: ["${V}"], auth: "${V}" }',
    'impact: { ignore: ["${V}"] }',
    'lighthouse: { formFactor: "${V}" }',
    'perf: { longRequests: ["${V}"] }',
    'viewports: [{ name: "${V}", width: 500 }]',
    'viewports: ${V}',
    'budget: ${V}',
    'auth: ${V}',
    'http: ${V}',
  ])('%s: loads, or refuses without the value', async (line) => {
    const value = 'Zq9: secret\nvalue';
    const text = line.startsWith('baseURL') ? `${line}\n` : withBase(`${line}\n`);
    const file = await write(text);

    const outcome = await loadConfigFile(file, { V: value }).then(
      () => null,
      (e: unknown) => (e as Error).message,
    );

    expect(outcome === null).toBe(TAKEN.includes(line));
    expect(outcome ?? '').not.toContain('Zq9');
  });
});

// `key:value` written without the space is one key, so a secret can stand in a name: every message that names a key hides such a part
describe('a key that looks like a key and its value', () => {
  const S = 'S3CRETVALUE';

  it.each<[string, string, RegExp]>([
    ['in http.credentials', `http:\n  credentials:\n    password:${S}: x\n`, /^unknown config key "http\.credentials\.\(not shown\)"; accepted keys: username, password \(a name .*\)$/],
    ['at the top', `api_key=${S}: 1\n`, /^unknown config key "\(not shown\)"; accepted keys: baseURL, /],
    ['written with a space', `http:\n  credentials:\n    password ${S}: x\n`, /^unknown config key "http\.credentials\.\(not shown\)"; accepted keys: username, password \(a name .*\)$/],
    ['in a section', `crawl:\n  auth:${S}: x\n`, /^unknown config key "crawl\.\(not shown\)"; accepted keys: /],
    ['under checks', `checks:\n  security:\n    rules:\n      token=${S}: true\n`, /^unknown config key "checks\.security\.rules\.\(not shown\)"; accepted keys: /],
    ['in a price', `model:\n  pricing:\n    m:\n      key:${S}: 1\n`, /^unknown config key "model\.pricing\.m\.\(not shown\)"; accepted keys: inputPerMTok, outputPerMTok \(a name .*\)$/],
    ['a header name', `http:\n  headers:\n    "x-key:${S}": v\n`, /^invalid config key "http\.headers\.\(not shown\)": /],
    ['above a setting with no value', `http:\n  headers:\n    x-key:${S}:\n      a:\n`, /^config key "http\.headers\.\(not shown\)\.a" has no value: /],
    ['a setting with no value itself', `http:\n  headers:\n    x-key:${S}:\n`, /^config key "http\.headers" holds a key with no value that looks like a key and its value: /],
    ['above a ${...} that is unset', `http:\n  headers:\n    x-key:${S}:\n      a: \${SJ_UNSET}\n`, /^config key "http\.headers\.\(not shown\)\.a": the environment variable SJ_UNSET is not set/],
    ['inside a sign-in', `auth:\n  a:\n    storageState: s\n    setup:${S}: x\n`, /^invalid config key "auth\.a": Unrecognized key: "\(not shown\)" \(a name .*\)$/],
    ['inside an ignore entry', `ignore:\n  - check: console\n    reason: r\n    route: /a\n    match:${S}: x\n`, /^invalid config key "ignore\.0": .*"\(not shown\)"/],
    ['inside a screen of viewports', `viewports:\n  - name: a\n    width:${S}: x\n`, /^invalid config key "viewports\.0": unknown key "\(not shown\)"; accepted keys: name, width, height, ratio/],
    ['a sign-in named in the accepted list', `auth:\n  user:${S}: { storageState: s }\ncrawl:\n  auth: nobody\n`, /^invalid config key "crawl\.auth": unknown auth "nobody"; accepted: \(not shown\) \(a name .*\)$/],
  ])('%s is not printed', async (_case, text, message) => {
    const said = await refused(withBase(text));

    expect(said).toMatch(message);
    expect(said).not.toContain(S);
  });

  const WHY = '(a name with a space, ":" or "=" may hold a secret)';

  it.each<[string, string, string]>([
    ['two names hidden by the checks of the settings', `auth:\n  user:${S}: { storageState: s }\n  pw:${S}: { storageState: t }\ncrawl:\n  auth: nobody\n`, `invalid config key "crawl.auth": unknown auth "nobody"; accepted: (not shown), (not shown) ${WHY}`],
    ['two names hidden while the file is read', `http:\n  headers:\n    x-key:${S}:\n      pw:${S}: \${SJ_UNSET}\n`, `config key "http.headers.(not shown).(not shown)": the environment variable SJ_UNSET is not set or is empty; set it, or give a default: \${SJ_UNSET:-text} ${WHY}`],
  ])('says once why it does not show %s', async (_case, text, message) => {
    expect(await refused(withBase(text))).toBe(message);
  });

  it('control: a key without such a sign is named', async () => {
    expect(await refused(withBase('http:\n  credentials:\n    pasword: x\n'))).toBe('unknown config key "http.credentials.pasword"; accepted keys: username, password');
  });
});

// by URL rules `/`, `?` or `#` ends the part before the `@`, so the host would be read from the value: `http://u:p/w@x` has host `u`.
// The last `@` of that part ends the user info, so an `@` inside it moves nothing
describe('a ${...} before the @ of an address', () => {
  const REFUSED = (path: string, way: string, name = 'SJ_PW'): string =>
    `config key "${path}": the value of the environment variable ${name} stands before the "@" of the address and holds /, \\, ? or #, which ends the user name and the password early; write it percent-encoded (%2F, %5C, %3F, %23)${way}`;
  const VALUES = ['p/w0rd', 'p\\w0rd', 'p?w0rd', 'p#w0rd'];
  const WAY = ', or give it in http.credentials';

  it.each(VALUES)('in baseURL, a value %j is refused, and the message does not hold it', async (value) => {
    expect(await refused('baseURL: http://u:${SJ_PW}@h.test\n', { SJ_PW: value })).toBe(REFUSED('baseURL', ', or give it in http.credentials'));
  });

  it.each(VALUES)('in model.baseURL, a value %j is refused', async (value) => {
    expect(await refused(withBase('model:\n  baseURL: https://${SJ_PW}@llm.test/v1\n'), { SJ_PW: value })).toBe(REFUSED('model.baseURL', ''));
  });

  it('refuses the same from a default', async () => {
    expect(await refused('baseURL: http://u:${SJ_PW:-p/w}@h.test\n', {})).toBe(REFUSED('baseURL', ', or give it in http.credentials'));
  });

  it.each<[string, string, Record<string, string>, string]>([
    ['an encoded value', 'http://u:${SJ_PW}@h.test', { SJ_PW: 'p%2Fw%40' }, 'http://u:p%2Fw%40@h.test'],
    ['a whole address from the environment', '${SJ_URL:-http://localhost:3000}', { SJ_URL: 'http://u:pw@h.test/a?b=1#c' }, 'http://u:pw@h.test/a?b=1#c'],
    ['a value after the @', 'http://u:pw@${SJ_HOST}', { SJ_HOST: 'h.test/path' }, 'http://u:pw@h.test/path'],
    ['a value in the path, where an @ follows', 'http://h.test/${SJ_PATH}/@x', { SJ_PATH: 'a/b' }, 'http://h.test/a/b/@x'],
    ['a literal ${ before the @', 'http://u:$${SJ_PW}@h.test', { SJ_PW: 'a/b' }, 'http://u:${SJ_PW}@h.test'],
    ['an e-mail address as the user name', 'http://${SJ_USER}:pw@h.test', { SJ_USER: 'me@x.test' }, 'http://me@x.test:pw@h.test'],
    ['a password with an @', 'http://u:${SJ_PW}@h.test', { SJ_PW: 'p@ss' }, 'http://u:p@ss@h.test'],
    ['a scheme from a variable', '${SJ_SCHEME}://u:pw@h.test', { SJ_SCHEME: 'https' }, 'https://u:pw@h.test'],
    ['a part of the scheme from a variable', 'http${SJ_S:-}://u:pw@h.test', {}, 'http://u:pw@h.test'],
    ['a host from a variable, where the path holds an @ too', 'http://u:pw@${SJ_HOST}/@scope', { SJ_HOST: 'h.test/a' }, 'http://u:pw@h.test/a/@scope'],
    ['a port from a variable, where the path holds an @ too', 'http://u:pw@h.test:${SJ_PORT}/@scope', { SJ_PORT: '8080' }, 'http://u:pw@h.test:8080/@scope'],
    ['an address from a variable, where an @ follows', '${SJ_BASE}@scope/app', { SJ_BASE: 'http://h.test/' }, 'http://h.test/@scope/app'],
    ['the scheme and the user info from a variable', '${SJ_START}@h.test', { SJ_START: 'http://u:pw' }, 'http://u:pw@h.test'],
    ['a value in the query, where an @ follows', 'http://h.test?a=${SJ_Q}@x', { SJ_Q: 'b/c' }, 'http://h.test?a=b/c@x'],
    ['a scheme and its slashes from a variable', '${SJ_P}u:${SJ_PW}@h.test', { SJ_P: 'http://', SJ_PW: 'p@ss' }, 'http://u:p@ss@h.test'],
    ['a host from a variable, where an @ follows in the path', 'http://${SJ_HOST}/@x', { SJ_HOST: 'h.test' }, 'http://h.test/@x'],
    ['a whole origin from a variable, where an @ follows in the path', '${SJ_ORIGIN}/@x', { SJ_ORIGIN: 'http://h.test' }, 'http://h.test/@x'],
  ])('takes %s', async (_case, written, env, expected) => {
    expect((await load(`baseURL: ${JSON.stringify(written)}\n`, env)).baseURL).toBe(expected);
  });

  it('takes a password with an @ in model.baseURL', async () => {
    const config = await load(withBase('model:\n  baseURL: https://u:${SJ_PW}@llm.test/v1\n'), { SJ_PW: 'p@ss' });

    expect(config.model.baseURL).toBe('https://u:p@ss@llm.test/v1');
  });

  // each of these reads as another host than the one written after the last "@"
  it.each<[string, string, Record<string, string>, string]>([
    ['an address written with one slash', 'http:/${SJ_PW}@h.test', { SJ_PW: 'other.test/x' }, 'SJ_PW'],
    ['a scheme from a variable before it', '${SJ_P}://${SJ_PW}@h.test', { SJ_P: 'http', SJ_PW: 'other.test/x' }, 'SJ_PW'],
    ['the second of two variables', 'http://${SJ_USER}:${SJ_PW}@h.test', { SJ_USER: 'u', SJ_PW: 'p/w' }, 'SJ_PW'],
    ['the first of two variables', 'http://${SJ_PW}:${SJ_OTHER}@h.test', { SJ_PW: 'p/w', SJ_OTHER: 'x' }, 'SJ_PW'],
  ])('refuses a value that moves the host in %s, and names its variable', async (_case, written, env, name) => {
    expect(await refused(`baseURL: ${JSON.stringify(written)}\n`, env)).toBe(REFUSED('baseURL', WAY, name));
  });

  const PIECES = ['a', '1', 'http', ':', '/', '\\', '?', '#', '@', '.', ' ', '%', '[', ']'];
  const WRITTEN = ['http://u:${V}@h.test', 'http://${V}@h.test', 'http:/${V}@h.test', 'http://${V}:pw@h.test', 'http${N:-}://${V}@h.test'];

  prop.prop([fc.array(fc.constantFrom(...PIECES), { minLength: 1 }).map((parts) => parts.join('')), fc.constantFrom(...WRITTEN)], { numRuns: 500 })(
    'never loads an http address whose host a value before the @ has moved',
    (value, written) => {
      const address = readBaseURL(written, { V: value });

      const isAnotherHost = address !== null && URL.canParse(address) && /^https?:$/.test(new URL(address).protocol) && new URL(address).host !== 'h.test';
      expect(isAnotherHost).toBe(false);
    },
  );
});

/** The `baseURL` the reader gives for `written`, or null when it refuses it. */
function readBaseURL(written: string, env: Env): string | null {
  try {
    return readConfigYaml(`baseURL: ${JSON.stringify(written)}\n`, env, 'c', []).data.baseURL as string;
  } catch (e) {
    if (e instanceof ConfigError) return null;
    throw e;
  }
}

/** `a.b.c` with `value` as nested YAML blocks. */
function nested(path: string, value: string): string {
  const keys = path.split('.');
  return `${keys.map((key, depth) => `${'  '.repeat(depth)}${key}:`).join('\n')} ${value}\n`;
}

describe('keys that name the prototype of an object', () => {
  const clean = (): void => {
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'storageState')).toBe(false);
  };

  it.each(['__proto__', 'constructor', 'prototype'])('%s at the top is an unknown key', async (key) => {
    expect(await refused(withBase(`${key}: { polluted: yes }\n`))).toBe(`unknown config key "${key}"; accepted keys: ${ACCEPTED}`);
    clean();
  });

  it.each(['constructor', 'prototype'])('%s is a plain name of a sign-in, a header and a model', async (key) => {
    const config = await load(
      withBase(`auth:\n  ${key}: { storageState: s.json }\nhttp:\n  headers:\n    ${key}: v\nmodel:\n  pricing:\n    ${key}: { inputPerMTok: 1, outputPerMTok: 2 }\n`),
    );

    expect([Object.entries(config.auth), Object.entries(config.http.headers ?? {}), Object.entries(config.model.pricing)]).toEqual([
      [[key, { storageState: 's.json' }]],
      [[key, 'v']],
      [[key, { inputPerMTok: 1, outputPerMTok: 2 }]],
    ]);
    clean();
  });

  it.each([
    ['auth:\n  __proto__: { storageState: s.json }\n', 'auth.__proto__'],
    ['http:\n  headers:\n    __proto__: polluted\n', 'http.headers.__proto__'],
    ['model:\n  pricing:\n    __proto__: { inputPerMTok: 1, outputPerMTok: 2 }\n', 'model.pricing.__proto__'],
  ])('__proto__ as a name is refused, never dropped unseen (%j)', async (text, path) => {
    expect(await refused(withBase(text))).toBe(`invalid config key "${path}": __proto__ cannot be used as a name`);
    clean();
  });

  it.each([
    ['auth:\n  a:\n    storageState: s.json\n    __proto__: { polluted: yes }\n', /invalid config key "auth\.a": Unrecognized key: "__proto__"/],
    ['http:\n  __proto__: { polluted: yes }\n', /unknown config key "http\.__proto__"; accepted keys: headers, credentials, ignoreHTTPSErrors/],
    ['checks:\n  security:\n    __proto__: { polluted: yes }\n', /unknown config key "checks\.security\.__proto__"/],
  ])('__proto__ inside a block is an unknown key (%j)', async (text, message) => {
    expect(await refused(withBase(text))).toMatch(message);
    clean();
  });
});
