// packages/cli/config.schema.json, the file an editor reads (design 2026-12-21-yaml-config). It is made from the loader's own
// schema and the explanations of CONFIG_REFERENCE by scripts/gen-config-schema.ts. The check of a document below is this file's own
// small one, for the keywords the schema uses; it throws on a keyword it does not know, so none is passed over unseen.
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CONFIG_REFERENCE, loadConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { configTemplate } from '../src/init/templates';
import { cliDir } from './helpers';

const execFileAsync = promisify(execFile);
const REPOSITORY = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const COMMITTED = join(cliDir, 'config.schema.json');

type Schema = Record<string, unknown>;
const schema = async (): Promise<Schema> => JSON.parse(await readFile(COMMITTED, 'utf8')) as Schema;

const ANNOTATIONS = ['$schema', 'title', 'description', 'default'];

const typeOf = (value: unknown): string => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);
const hasType = (value: unknown, type: string): boolean => (type === 'integer' ? Number.isInteger(value) : typeOf(value) === type);

/** One keyword of a schema against a value: the problems, each with the place in the document. */
function keywordProblems(node: Schema, keyword: string, value: unknown, at: string): string[] {
  const rule = node[keyword] as never;
  const bad = (why: string): string[] => [`${at}: ${why}`];
  const isObject = typeOf(value) === 'object';
  const entries = isObject ? Object.entries(value as object) : [];
  switch (keyword) {
    case 'type':
      return hasType(value, rule) ? [] : bad(`not ${rule as string}`);
    case 'properties':
      return entries.flatMap(([key, item]) => (Object.hasOwn(rule, key) ? problems((rule as Schema)[key] as Schema, item, `${at}.${key}`) : []));
    case 'additionalProperties': {
      const extra = entries.filter(([key]) => !Object.hasOwn((node.properties as Schema | undefined) ?? {}, key));
      if (rule === false) return extra.map(([key]) => `${at}.${key}: unknown key`);
      return extra.flatMap(([key, item]) => problems(rule as Schema, item, `${at}.${key}`));
    }
    case 'propertyNames':
      return entries.flatMap(([key]) => problems(rule as Schema, key, `${at}.${key} (name)`));
    case 'required':
      return isObject ? (rule as string[]).filter((key) => !Object.hasOwn(value as object, key)).map((key) => `${at}.${key}: missing`) : [];
    case 'items':
      return Array.isArray(value) ? value.flatMap((item, i) => problems(rule as Schema, item, `${at}.${i}`)) : [];
    case 'anyOf':
      return (rule as Schema[]).some((option) => problems(option, value, at).length === 0) ? [] : bad('matches no accepted form');
    case 'enum':
      return (rule as unknown[]).includes(value) ? [] : bad('not one of the list');
    case 'const':
      return value === rule ? [] : bad('not the one value');
    case 'pattern':
      return typeof value !== 'string' || new RegExp(rule as string, 'u').test(value) ? [] : bad('does not match the pattern');
    case 'minLength':
      return typeof value !== 'string' || value.length >= (rule as number) ? [] : bad('too short');
    case 'maxLength':
      return typeof value !== 'string' || value.length <= (rule as number) ? [] : bad('too long');
    case 'minimum':
      return typeof value !== 'number' || value >= (rule as number) ? [] : bad('too small');
    case 'exclusiveMinimum':
      return typeof value !== 'number' || value > (rule as number) ? [] : bad('too small');
    case 'maximum':
      return typeof value !== 'number' || value <= (rule as number) ? [] : bad('too large');
    case 'minItems':
      return !Array.isArray(value) || value.length >= (rule as number) ? [] : bad('too few');
    case 'maxItems':
      return !Array.isArray(value) || value.length <= (rule as number) ? [] : bad('too many');
    default:
      throw new Error(`the test does not know the keyword "${keyword}"`);
  }
}

const problems = (node: Schema, value: unknown, at = '$'): string[] =>
  Object.keys(node)
    .filter((keyword) => !ANNOTATIONS.includes(keyword))
    .flatMap((keyword) => keywordProblems(node, keyword, value, at));

const template = configTemplate('generic', 'smokejumper/auth.setup.mts');
const uncomment = (text: string): string =>
  text
    .split('\n')
    .map((line, i) => (i > 0 && line.startsWith('# ') ? line.slice(2) : line))
    .join('\n');

describe('config.schema.json', () => {
  it('is what scripts/gen-config-schema.ts writes now; when this fails, run gen:config-schema', async () => {
    const out = join(await makeTempDir('sj-schema-'), 'config.schema.json');

    await execFileAsync(process.execPath, [join(REPOSITORY, 'scripts', 'gen-config-schema.ts'), out], { cwd: REPOSITORY });

    expect(await readFile(COMMITTED, 'utf8')).toBe(await readFile(out, 'utf8'));
  });

  it('ships in the package, beside the address the first line of the template names', async () => {
    const manifest = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8')) as { files: string[] };

    expect(manifest.files).toContain('config.schema.json');
    expect(template.split('\n')[0]).toContain('https://unpkg.com/smokejumper/config.schema.json');
  });

  it('explains every setting with the words of CONFIG_REFERENCE', async () => {
    const root = await schema();
    const nodeAt = (path: string): Schema | undefined => path.split('.').reduce<Schema | undefined>((node, key) => (node?.properties as Record<string, Schema> | undefined)?.[key], root);

    const wrong = CONFIG_REFERENCE.filter((row) => nodeAt(row.path)?.description !== row.doc).map((row) => row.path);

    expect(wrong).toEqual([]);
  });

  it.each([
    ['as written', template],
    ['with every setting on', uncomment(template)],
    ['with the examples on too', uncomment(uncomment(template))],
  ])('takes the template %s, as the loader does', async (_case, text) => {
    const env = Object.fromEntries([...text.matchAll(/\$\{([A-Z_]+)\}/g)].map((m) => [m[1] as string, 'value-of-it']));
    const dir = await makeTempDir('sj-schema-');
    await writeFile(join(dir, 'smokejumper.config.yaml'), text);

    await expect(loadConfig(dir, undefined, { env })).resolves.not.toBeNull();
    expect(problems(await schema(), parse(text))).toEqual([]);
  });

  it.each(CONFIG_REFERENCE.filter((row) => row.example !== undefined).map((row) => [row.path, row.example] as const))('takes the example of %s', async (path, example) => {
    const keys = path.split('.');
    const value = keys.reduceRight<unknown>((inner, key) => ({ [key]: inner }), example) as Record<string, unknown>;

    expect(problems(await schema(), { baseURL: 'http://x', ...value })).toEqual([]);
  });

  it.each([
    ['an unknown key at the top', 'baseUrl: http://x\n', ['$.baseURL: missing', '$.baseUrl: unknown key']],
    ['an unknown key in a block', 'baseURL: http://x\nbudget: { maxMinute: 1 }\n', ['$.budget.maxMinute: unknown key']],
    ['an unknown key in a sign-in', 'baseURL: http://x\nauth: { a: { storageState: s, setUp: y } }\n', ['$.auth.a.setUp: unknown key']],
    ['an unknown rule', 'baseURL: http://x\nchecks: { security: { rules: { nope: true } } }\n', ['$.checks.security.rules.nope: unknown key']],
    ['a text for a number', "baseURL: http://x\nbudget: { maxMinutes: '1' }\n", ['$.budget.maxMinutes: not number']],
    ['a number out of range', 'baseURL: http://x\ncrawl: { maxPages: 0 }\n', ['$.crawl.maxPages: too small']],
    ['a screen that does not exist', 'baseURL: http://x\nviewports: [watch]\n', ['$.viewports.0: matches no accepted form']],
    ['an unknown key of a screen', 'baseURL: http://x\nviewports: [{ name: a, width: 500, depth: 1 }]\n', ['$.viewports.0: matches no accepted form']],
  ])('refuses %s, as the loader does', async (_case, text, expected) => {
    const dir = await makeTempDir('sj-schema-');
    await writeFile(join(dir, 'smokejumper.config.yaml'), text);

    await expect(loadConfig(dir, undefined, { env: {} })).rejects.toThrow(/config key/);
    expect(problems(await schema(), parse(text)).sort()).toEqual([...expected].sort());
  });

  it('takes the forms of a screen that the loader takes', async () => {
    const value = { baseURL: 'http://x', viewports: ['phone', 1440, { name: 'a', width: 500, height: 900 }, { name: 'b', width: 900, ratio: '16:9' }] };

    expect(problems(await schema(), value)).toEqual([]);
  });

  it('takes a ${NAME} reference where a setting takes a fixed word, as the loader does', async () => {
    const text = 'baseURL: http://x\nframework: ${FW}\nmodel:\n  judge: ${JUDGE:-off}\nlighthouse:\n  formFactor: ${FORM}\napp:\n  version: ${VERSION}\nviewports:\n  - ${SCREEN}\n';
    const dir = await makeTempDir('sj-schema-');
    await writeFile(join(dir, 'smokejumper.config.yaml'), text);

    const config = await loadConfig(dir, undefined, { env: { FW: 'vite', FORM: 'desktop', VERSION: '2.0.0', SCREEN: 'phone' } });

    expect(config).toMatchObject({ framework: 'vite', model: { judge: 'off' }, lighthouse: { formFactor: 'desktop' }, app: { version: '2.0.0' } });
    expect(problems(await schema(), parse(text))).toEqual([]);
  });

  it('control: a fixed word that is neither is still refused', async () => {
    expect(problems(await schema(), { baseURL: 'http://x', framework: 'ember' })).toEqual(['$.framework: matches no accepted form']);
  });

  it('control: the check throws on a keyword it does not know', () => {
    expect(() => problems({ uniqueItems: true }, [])).toThrow('the test does not know the keyword "uniqueItems"');
  });
});
