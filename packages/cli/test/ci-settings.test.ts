// The settings of one CI job (D676, D678): what `smokejumper ci` tests, against which app and with what, each from a flag, the
// config or its default. A value that is refused says what is accepted, so a job never tests less than its author meant.
import { describe, expect, it } from 'vitest';
import { parseSpec, resolveConfig, type Spec } from '@smokejumper/spec';
import { ciSettings, type CiFlags, type CiSettings } from '../src/ci/settings';

const ROOT = '/repo';
const spec = (id: string, status: 'approved' | 'draft'): Spec => 
  parseSpec(`---\nroute: /${id}\npurpose: Show ${id}.\nstatus: ${status}\n---\n`, `${ROOT}/smokejumper/specs/${id}.md`, ROOT).spec;
const APPROVED = [spec('a', 'approved')];

interface Given {
  flags?: CiFlags;
  config?: Record<string, unknown>;
  specs?: Spec[];
  specsDirExists?: boolean;
}

const settle = ({ flags = {}, config = {}, specs = APPROVED, specsDirExists = true }: Given) =>
  ciSettings(flags, resolveConfig({ baseURL: 'http://localhost:3000', ...config }, ROOT, null), specs, specsDirExists);

function settings(given: Given): CiSettings {
  const made = settle(given);
  if ('error' in made) throw new Error(made.error);
  return made;
}

function errorOf(given: Given): string {
  const made = settle(given);
  if (!('error' in made)) throw new Error(`no error: ${JSON.stringify(made)}`);
  return made.error;
}

describe('ciSettings: what is tested', () => {
  it.each([
    ['one spec is approved', APPROVED, 'specs', '1 spec is approved, so the specs run'],
    ['two are approved beside a draft', [...APPROVED, spec('b', 'approved'), spec('c', 'draft')], 'specs', '2 specs are approved, so the specs run'],
    ['there are only drafts', [spec('a', 'draft'), spec('b', 'draft')], 'crawl', 'no spec is approved (2 drafts), so the site is crawled'],
    ['there is one draft', [spec('a', 'draft')], 'crawl', 'no spec is approved (1 draft), so the site is crawled'],
    ['there is no spec', [], 'crawl', 'there is no spec, so the site is crawled'],
  ] as const)('chooses by itself when %s', (_name, specs, test, why) => {
    expect(settings({ specs: [...specs] })).toMatchObject({ test, why });
  });

  it.each(['specs', 'crawl', 'both'] as const)('does what ci.test: %s says', (test) => {
    expect(settings({ config: { ci: { test } } })).toMatchObject({ test, why: `ci.test is ${test}` });
  });

  it.each(['specs', 'both'])('refuses %s when there is no spec, naming the folder', (test) => {
    expect(errorOf({ config: { ci: { test } }, specs: [] })).toBe(`ci.test is ${test}, and there is no spec in smokejumper/specs. Add one, or set ci.test to auto or crawl`);
  });

  it.each(['auto', 'specs', 'both'])('refuses %s when the config names a folder that is not there', (test) => {
    expect(errorOf({ config: { specsDir: 'qa/specs', ci: { test } }, specs: [], specsDirExists: false })).toBe(
      'specsDir in the config is qa/specs, and that folder does not exist',
    );
  });

  it('crawls all the same when the folder of the specs is not there and only a crawl is asked for', () => {
    expect(settings({ config: { specsDir: 'qa/specs', ci: { test: 'crawl' } }, specs: [], specsDirExists: false }).test).toBe('crawl');
  });

  it('crawls a project without the default folder, since a new project has none', () => {
    expect(settings({ specs: [], specsDirExists: false }).test).toBe('crawl');
  });
});

describe('ciSettings: the source of each value', () => {
  it('takes the defaults when nothing is said', () => {
    expect(settings({})).toEqual({
      test: 'specs', why: '1 spec is approved, so the specs run', gate: true, app: { kind: 'running' }, url: 'http://localhost:3000', waitSeconds: 300,
      checks: 'all', scope: 'changed', ai: 'off', judge: true,
      folders: { specs: '/repo/smokejumper/specs', runs: '/repo/.smokejumper/runs', cache: '/repo/.smokejumper/cache' },
      from: { test: 'default', gate: 'default', checks: 'default', scope: 'default', ai: 'default', app: 'default', url: 'config', waitSeconds: 'default' },
    });
  });

  const EVERY = { test: 'crawl', gate: false, checks: ['console', 'overflow'], scope: 'all', ai: 'on', app: { start: 'npm start', url: 'http://localhost:4321', waitSeconds: 60 } };

  it('takes what the config says', () => {
    expect(settings({ config: { ci: EVERY } })).toMatchObject({
      test: 'crawl', gate: false, app: { kind: 'start', command: 'npm start' }, url: 'http://localhost:4321', waitSeconds: 60, checks: 'console,overflow', scope: 'all', ai: 'on',
      from: { test: 'config', gate: 'config', checks: 'config', scope: 'config', ai: 'config', app: 'config', url: 'config', waitSeconds: 'config' },
    });
  });

  it('lets each flag win over the config', () => {
    const flags = { test: 'specs', gate: 'on', checks: 'a11y', scope: 'changed', ai: 'off', judge: false, start: 'node server.mjs', baseUrl: 'http://localhost:9/', wait: '1' };
    expect(settings({ flags, config: { ci: EVERY } })).toMatchObject({
      test: 'specs', why: '--test is specs', gate: true, app: { kind: 'start', command: 'node server.mjs' }, url: 'http://localhost:9/', waitSeconds: 1, checks: 'a11y', scope: 'changed', ai: 'off', judge: false,
      from: { test: 'flag', gate: 'flag', checks: 'flag', scope: 'flag', ai: 'flag', app: 'flag', url: 'flag', waitSeconds: 'flag' },
    });
  });

  it('lets --serve win over ci.app.start, and --start over ci.app.serve', () => {
    expect(settings({ flags: { serve: 'dist' }, config: { ci: { app: { start: 'npm start' } } } }).app).toEqual({ kind: 'serve', folder: '/repo/dist' });
    expect(settings({ flags: { start: 'npm start' }, config: { ci: { app: { serve: 'dist' } } } }).app).toEqual({ kind: 'start', command: 'npm start' });
  });
});

describe('ciSettings: what is refused', () => {
  it.each([
    [{ test: 'all' }, '--test "all" is not accepted. Accepted: auto, specs, crawl, both'],
    [{ gate: 'yes' }, '--gate "yes" is not accepted. Accepted: on, off'],
    [{ scope: 'diff' }, '--scope "diff" is not accepted. Accepted: changed, all'],
    [{ ai: 'true' }, '--ai "true" is not accepted. Accepted: off, on'],
    [{ checks: 'consol' }, '--checks "consol" is not all or a list of check ids joined by commas.'],
    [{ wait: '0' }, '--wait "0" is not a whole number of seconds from 1 to 3600'],
    [{ wait: '3601' }, '--wait "3601" is not a whole number of seconds from 1 to 3600'],
    [{ wait: '1e2' }, '--wait "1e2" is not a whole number of seconds from 1 to 3600'],
    [{ start: ' ' }, '--start needs a command'],
    [{ serve: '../out' }, '--serve "../out" is not a folder inside the project, as a relative path'],
    [{ serve: '' }, '--serve "" is not a folder inside the project, as a relative path'],
    [{ start: 'npm start', serve: 'dist' }, '--start and --serve do not go together'],
    [{ baseUrl: 'localhost:3000' }, '--base-url "localhost:3000" is not an absolute http(s) URL'],
  ])('refuses %j', (flags, message) => {
    expect(errorOf({ flags })).toContain(message);
  });

  it.each(['https://localhost:4321', 'http://preview.example.com', 'http://192.168.1.4:3000'])('refuses to serve a folder at %s, which is not this machine over http', (url) => {
    expect(errorOf({ config: { ci: { app: { serve: 'dist', url } } } })).toBe(
      `ci.app.serve needs an http address of this machine, such as http://localhost:4173, and the address is ${url}. Set ci.app.url`,
    );
  });

  it.each(['http://localhost:4173/site/', 'http://127.0.0.1:4173', 'http://[::1]:4173'])('serves a folder at %s', (url) => {
    expect(settings({ config: { ci: { app: { serve: 'dist', url } } } }).app).toEqual({ kind: 'serve', folder: '/repo/dist' });
  });
});
