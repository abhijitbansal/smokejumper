// The `ci` block: what `run --ci` and `smokejumper ci` do (D610, D676). What a project writes there is checked like every other setting: an unknown
// key or value is an error that says what is accepted, so a typing mistake cannot switch a check off unseen.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigFile, resolveConfig } from '../src/index';

const DEFAULTS = { test: 'auto', gate: true, checks: 'all', scope: 'changed', ai: 'off', app: { waitSeconds: 300 } };
const resolve = (over: object) => resolveConfig({ baseURL: 'http://x', ...over }, '/r', null);
const IDS = 'overflow, duplicate-requests, console, failed-requests, a11y, broken-links, vitals, perf, security, layout, content, page-basics, outside-links, keyboard';
const CHECKS_MESSAGE = `invalid config key "ci.checks": must be all, or a list of one or more check ids: ${IDS}`;

describe('resolveConfig ci', () => {
  it.each([
    ['left out', {}],
    ['an empty block', { ci: {} }],
    ['an empty app', { ci: { app: {} } }],
  ])('runs every check on the changed pages without a model when the block is %s', (_name, config) => {
    expect(resolve(config).ci).toEqual(DEFAULTS);
  });

  it('keeps what the block says', () => {
    const app = { start: 'npm run preview', url: 'http://localhost:4321/docs', waitSeconds: 60 };
    const ci = { test: 'both', gate: false, checks: ['console', 'overflow'], scope: 'all', ai: 'on', app };
    expect(resolve({ ci }).ci).toEqual(ci);
  });

  it('rejects an unknown key, listing the accepted ones', () => {
    expect(() => resolve({ ci: { scop: 'all' } })).toThrow('unknown config key "ci.scop"; accepted keys: test, gate, checks, scope, ai, app');
  });

  it('rejects an unknown key under app, listing the accepted ones', () => {
    expect(() => resolve({ ci: { app: { port: 3000 } } })).toThrow('unknown config key "ci.app.port"; accepted keys: start, serve, url, waitSeconds');
  });

  it('rejects start beside serve, saying what each is for', () => {
    expect(() => resolve({ ci: { app: { start: 'npm start', serve: 'docs' } } })).toThrow(
      "invalid config key \"ci.app\": start and serve do not go together: start runs your own server, serve is one of smokejumper's",
    );
  });

  it.each(['docs', 'site/dist', '.', './docs', 'a..b'])('takes the folder %j to serve', (serve) => {
    expect(resolve({ ci: { app: { serve } } }).ci.app.serve).toBe(serve);
  });

  it.each([1, 3600])('takes %d seconds to wait', (waitSeconds) => {
    expect(resolve({ ci: { app: { waitSeconds } } }).ci.app.waitSeconds).toBe(waitSeconds);
  });

  it.each([
    [{ checks: 'some' }, `${CHECKS_MESSAGE} (got "some")`],
    [{ checks: [] }, CHECKS_MESSAGE],
    [{ checks: ['overflow', 'perfs'] }, CHECKS_MESSAGE],
    [{ checks: true }, CHECKS_MESSAGE],
    [{ scope: 'diff' }, 'invalid config key "ci.scope": must be one of changed, all (got "diff")'],
    [{ ai: 'auto' }, 'invalid config key "ci.ai": must be one of off, on (got "auto")'],
    [{ ai: true }, 'invalid config key "ci.ai": must be one of off, on'],
    [{ test: 'all' }, 'invalid config key "ci.test": must be one of auto, specs, crawl, both (got "all")'],
    [{ gate: 'false' }, 'invalid config key "ci.gate"'],
    [{ app: 'npm start' }, 'invalid config key "ci.app"'],
    [{ app: { start: ' ' } }, 'invalid config key "ci.app.start": must be a command'],
    [{ app: { serve: '' } }, 'invalid config key "ci.app.serve"'],
    [{ app: { serve: '../out' } }, 'invalid config key "ci.app.serve": must be a folder inside the project, as a relative path'],
    [{ app: { serve: 'a/../../out' } }, 'invalid config key "ci.app.serve": must be a folder inside the project, as a relative path'],
    [{ app: { serve: '/etc' } }, 'invalid config key "ci.app.serve": must be a folder inside the project, as a relative path'],
    [{ app: { serve: 'C:\\site' } }, 'invalid config key "ci.app.serve": must be a folder inside the project, as a relative path'],
    [{ app: { waitSeconds: 0 } }, 'invalid config key "ci.app.waitSeconds": must be a whole number from 1 to 3600'],
    [{ app: { waitSeconds: 1.5 } }, 'invalid config key "ci.app.waitSeconds": must be a whole number from 1 to 3600'],
    [{ app: { waitSeconds: 3601 } }, 'invalid config key "ci.app.waitSeconds": must be a whole number from 1 to 3600'],
    [{ app: { url: 'ftp://x' } }, 'invalid config key "ci.app.url"'],
    [{ app: { url: 'http://ci:secret@x' } }, 'invalid config key "ci.app.url"'],
  ])('rejects %j, saying what is accepted', (ci, message) => {
    expect(() => resolve({ ci })).toThrow(message);
  });

  it.each([[[]], ['off']])('rejects a block that is %j', (ci) => {
    expect(() => resolve({ ci })).toThrow(/invalid config key "ci"/);
  });
});

describe('the ci block of a YAML file', () => {
  const folders: string[] = [];
  afterEach(async () => {
    for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
  });

  // YAML 1.2 reads a bare `on` or `off` as text, and the documented block is written without quotes
  it.each(['on', 'off'] as const)('takes `ai: %s` without quotes', async (ai) => {
    const folder = await mkdtemp(join(tmpdir(), 'sj-ci-config-'));
    folders.push(folder);
    const file = join(folder, 'smokejumper.config.yaml');
    await writeFile(file, `baseURL: http://x\nci:\n  checks: [console]\n  scope: all\n  ai: ${ai}\n`);
    expect((await loadConfigFile(file)).ci).toEqual({ ...DEFAULTS, checks: ['console'], scope: 'all', ai });
  });

  async function load(app: string, env: Record<string, string> = {}) {
    const folder = await mkdtemp(join(tmpdir(), 'sj-ci-config-'));
    folders.push(folder);
    const file = join(folder, 'smokejumper.config.yaml');
    await writeFile(file, `baseURL: http://x\nci:\n  app:\n${app}\n`);
    return (await loadConfigFile(file, env)).ci.app;
  }

  // the value of a variable is never pasted into a command: a branch name can hold shell code
  it.each([
    ['a variable that is not set', {}],
    ['a hostile value', { NAME: '; echo owned' }],
  ])('takes the start command as written with %s', async (_name, env) => {
    expect((await load("    start: 'PORT=${NAME} npm start'", env)).start).toBe('PORT=${NAME} npm start');
  });

  it('takes the folder to serve as written', async () => {
    expect((await load("    serve: 'out/${NAME}'", { NAME: '../..' })).serve).toBe('out/${NAME}');
  });

  it('replaces a variable in the address, and names one that is not set', async () => {
    expect((await load('    url: ${PREVIEW_URL}', { PREVIEW_URL: 'https://pr-4.example.com' })).url).toBe('https://pr-4.example.com');
    await expect(load('    url: ${PREVIEW_URL}')).rejects.toThrow(/PREVIEW_URL/);
  });
});
