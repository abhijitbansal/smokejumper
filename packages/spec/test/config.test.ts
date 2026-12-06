import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { availableParallelism } from 'node:os';
import { ConfigError, defaultConcurrency, defineConfig, loadConfig, resolveConfig } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

describe('resolveConfig', () => {
  it('fills defaults', () => {
    const c = resolveConfig({ baseURL: 'http://localhost:3100' }, '/r', null);
    expect(c.viewports).toEqual([375, 768, 1440]);
    expect(c.budget).toEqual({ maxUsdPerRun: 0.5, maxMinutes: 10 });
    expect(c.crawl).toEqual({ maxPages: 50, sameOrigin: true, exclude: [] });
    expect(c.concurrency).toBe(defaultConcurrency(availableParallelism()));
    expect(c.framework).toBe('generic');
    expect(c.specsDir).toBe('smokejumper/specs');
    expect(c.cache.dir).toBe('.smokejumper/cache');
    expect(c.runsDir).toBe('.smokejumper/runs');
    expect(c.baseline.file).toBe('smokejumper/baseline.json');
    expect(c.model).toEqual({
      baseURL: 'https://api.anthropic.com/v1',
      name: 'claude-haiku-4-5',
      planner: 'claude-sonnet-4-5',
      apiKeyEnv: 'SMOKEJUMPER_API_KEY',
      judge: 'advisory',
      pricing: {},
    });
    expect(c.root).toBe('/r');
    expect(c.warnings).toEqual([]);
  });

  it('accepts the PLAN.md config', () => {
    const c = resolveConfig(
      defineConfig({
        baseURL: 'http://localhost:3000',
        framework: 'nextjs-app',
        auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
        model: { baseURL: 'https://api.anthropic.com/v1', name: 'claude-haiku', judge: 'advisory' },
        cache: { dir: '.smokejumper/cache' },
        budget: { maxUsdPerRun: 0.5, maxMinutes: 10 },
        crawl: { maxPages: 50, sameOrigin: true },
      }),
      '/r',
      null,
    );
    expect(c.auth.user?.setup).toBe('smokejumper/auth.setup.ts');
    expect(c.warnings).toEqual([]);
  });

  it('accepts nextjs-pages with a warning and rejects other framework values', () => {
    const c = resolveConfig({ baseURL: 'http://x', framework: 'nextjs-pages' }, '/r', null);
    expect(c.framework).toBe('nextjs-pages');
    expect(c.warnings.join()).toContain('nextjs-pages');
    expect(() => resolveConfig({ baseURL: 'http://x', framework: 'nextjs' }, '/r', null)).toThrow(
      /nextjs-app, nextjs-pages, remix, react-router, generic, astro, vite/,
    );
  });

  it.each(['astro', 'vite'] as const)('accepts framework %s without a warning (it has its own adapter)', (framework) => {
    const c = resolveConfig({ baseURL: 'http://x', framework }, '/r', null);
    expect(c.framework).toBe(framework);
    expect(c.warnings).toEqual([]);
  });

  it('rejects unknown keys at the top level and in sections, listing accepted keys', () => {
    expect(() => resolveConfig({ baseURL: 'http://x', bogus: 1 }, '/r', null)).toThrow(
      /unknown config key "bogus"; accepted keys: baseURL, framework/,
    );
    expect(() => resolveConfig({ baseURL: 'http://x', budget: { maxUsd: 1 } }, '/r', null)).toThrow(
      /budget\.maxUsd.*maxUsdPerRun, maxMinutes/,
    );
  });

  it('loginPaths defaults to the common sign-in paths and accepts an override', () => {
    expect(resolveConfig({ baseURL: 'http://x' }, '/r', null).loginPaths).toEqual(['/login', '/signin', '/sign-in', '/auth']);
    expect(resolveConfig({ baseURL: 'http://x', loginPaths: ['/sso/**'] }, '/r', null).loginPaths).toEqual(['/sso/**']);
  });

  it('loginPaths rejects a non-array and an empty entry, naming the key', () => {
    expect(() => resolveConfig({ baseURL: 'http://x', loginPaths: '/login' }, '/r', null)).toThrow(/invalid config key "loginPaths"/);
    expect(() => resolveConfig({ baseURL: 'http://x', loginPaths: [''] }, '/r', null)).toThrow(/invalid config key "loginPaths\.0"/);
  });

  it('requires baseURL and validates values', () => {
    expect(() => resolveConfig({}, '/r', null)).toThrow(/missing required config key "baseURL"/);
    expect(() => resolveConfig({ baseURL: 'nope' }, '/r', null)).toThrow(/baseURL/);
    expect(() => resolveConfig({ baseURL: 'http://x', concurrency: 99 }, '/r', null)).toThrow(/concurrency/);
    expect(() => resolveConfig({ baseURL: 'http://x', crawl: { sameOrigin: false } }, '/r', null)).toThrow(/sameOrigin/);
    expect(() => resolveConfig('x', '/r', null)).toThrow(ConfigError);
  });
});

describe('model.baseURL (the model API key is sent to it)', () => {
  const resolveModelURL = (baseURL: unknown) => resolveConfig({ baseURL: 'http://x', model: { baseURL } }, '/r', null).model.baseURL;

  it.each([
    ['an https URL', 'https://api.anthropic.com/v1'],
    ['an https URL on a proxy with a path and port', 'https://llm-proxy.example.com:8443/v1/'],
    ['http on localhost', 'http://localhost:11434/v1'],
    ['http on 127.0.0.1', 'http://127.0.0.1:8080'],
    ['http on [::1]', 'http://[::1]:1234/v1'],
  ])('accepts %s', (_name, baseURL) => {
    expect(resolveModelURL(baseURL)).toBe(baseURL);
  });

  it('keeps the https default when model.baseURL is not set', () => {
    expect(resolveConfig({ baseURL: 'http://x' }, '/r', null).model.baseURL).toBe('https://api.anthropic.com/v1');
  });

  it.each([
    ['http on a public host', 'http://api.example.com/v1'],
    ['http on a host that only starts like localhost', 'http://localhost.evil.example/v1'],
    ['http on a host that only starts like a loopback address', 'http://127.0.0.1.evil.example'],
    ['a scheme-less host', 'api.anthropic.com/v1'],
    ['a relative path', '/v1'],
    ['another scheme', 'ftp://api.example.com'],
    ['an empty string', ''],
  ])('rejects %s, naming the key', (_name, baseURL) => {
    expect(() => resolveModelURL(baseURL)).toThrow(/invalid config key "model\.baseURL".*https: URL/s);
  });

  it('rejects a value that is not a string', () => {
    expect(() => resolveModelURL(42)).toThrow(/invalid config key "model\.baseURL"/);
  });
});

describe('concurrency default (D93c)', () => {
  it.each([
    [0, 2],
    [1, 2],
    [2, 2],
    [3, 3],
    [8, 8],
    [9, 8],
    [64, 8],
  ])('defaultConcurrency(%i cpus) is %i', (cpus, expected) => {
    expect(defaultConcurrency(cpus)).toBe(expected);
  });

  it('resolveConfig computes the default from the machine when concurrency is omitted', () => {
    const c = resolveConfig({ baseURL: 'http://x' }, '/r', null);
    expect(c.concurrency).toBeGreaterThanOrEqual(2);
    expect(c.concurrency).toBeLessThanOrEqual(8);
    expect(c.concurrency).toBe(defaultConcurrency(availableParallelism()));
  });

  it('resolveConfig keeps an explicit concurrency, including 1 and 16', () => {
    expect(resolveConfig({ baseURL: 'http://x', concurrency: 1 }, '/r', null).concurrency).toBe(1);
    expect(resolveConfig({ baseURL: 'http://x', concurrency: 16 }, '/r', null).concurrency).toBe(16);
  });
});

describe('loadConfig', () => {
  const body = `export default { baseURL: 'http://localhost:4000', framework: 'generic' };\n`;

  it.each(['smokejumper.config.ts', 'smokejumper.config.mjs', 'smokejumper.config.js'])('loads %s', async (name) => {
    const dir = await makeTempDir('sj-config-');
    await writeFile(join(dir, name), body);
    const c = await loadConfig(dir);
    expect(c?.baseURL).toBe('http://localhost:4000');
    expect(c?.file).toBe(join(dir, name));
    expect(c?.root).toBe(dir);
  });

  it('returns null when there is no config', async () => {
    expect(await loadConfig(await makeTempDir('sj-config-'))).toBeNull();
  });

  it('throws ConfigError for a missing explicit file, a bad export and a throwing file', async () => {
    const dir = await makeTempDir('sj-config-');
    await expect(loadConfig(dir, 'nope.config.ts')).rejects.toBeInstanceOf(ConfigError);
    await writeFile(join(dir, 'a.mjs'), 'export const x = 1;\n');
    await expect(loadConfig(dir, 'a.mjs')).rejects.toThrow(/default export/);
    await writeFile(join(dir, 'b.mjs'), `throw new Error('boom');\n`);
    await expect(loadConfig(dir, 'b.mjs')).rejects.toThrow(/boom/);
  });

  it('honours an explicit file', async () => {
    const dir = await makeTempDir('sj-config-');
    await writeFile(join(dir, 'custom.mjs'), body);
    expect((await loadConfig(dir, 'custom.mjs'))?.baseURL).toBe('http://localhost:4000');
  });
});

describe('model.pricing entries (Lane G item 8)', () => {
  it('rejects an unknown key inside a pricing entry and lists the accepted keys', () => {
    expect(() => resolveConfig({ baseURL: 'http://x', model: { pricing: { m: { inputPerMTok: 1, outputPerMTok: 2, foo: 3 } } } }, '/r', null)).toThrow(/foo.*inputPerMTok, outputPerMTok/s);
  });
  it('accepts a valid entry (positive control)', () => {
    const c = resolveConfig({ baseURL: 'http://x', model: { pricing: { m: { inputPerMTok: 1, outputPerMTok: 2 } } } }, '/r', null);
    expect(c.model.pricing.m).toEqual({ inputPerMTok: 1, outputPerMTok: 2 });
  });
});
