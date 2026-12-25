import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { availableParallelism } from 'node:os';
import { APP_VERSION_RULE, applyEnvHeaders, ConfigError, DEFAULT_EXCLUDE_QUERY, defaultConcurrency, DEV_SERVER_SKIPPED, hasListedQuery, loadConfig,parseHeaderLines, LeftoverConfigError, perfPatternProblem, resolveConfig } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

const resolve = (over: object) => resolveConfig({ baseURL: 'http://x', ...over }, '/r', null);

describe('resolveConfig', () => {
  it('capture.fullPage defaults to true and takes false', () => {
    expect(resolve({}).capture).toEqual({ fullPage: true, hide: [] });
    expect(resolve({ capture: { fullPage: false } }).capture).toEqual({ fullPage: false, hide: [] });
  });

  it('lighthouse defaults to off with the mobile form factor, and takes both settings', () => {
    expect(resolve({}).lighthouse).toEqual({ enabled: false, formFactor: 'mobile' });
    expect(resolve({ lighthouse: { enabled: true, formFactor: 'desktop' } }).lighthouse).toEqual({ enabled: true, formFactor: 'desktop' });
    expect(resolve({ lighthouse: { enabled: true } }).lighthouse).toEqual({ enabled: true, formFactor: 'mobile' });
  });

  it('rejects an unknown lighthouse key and a form factor that is not mobile or desktop', () => {
    expect(() => resolve({ lighthouse: { on: true } })).toThrow(/unknown config key "lighthouse\.on"; accepted keys: enabled, formFactor/);
    expect(() => resolve({ lighthouse: { formFactor: 'tablet' } })).toThrow(
      /invalid config key "lighthouse\.formFactor": must be one of mobile, desktop \(got "tablet"\)/,
    );
    expect(() => resolve({ lighthouse: { enabled: 'yes' } })).toThrow(/invalid config key "lighthouse\.enabled"/);
  });

  it('logs.keep defaults to 200 and takes a whole number from 0 to 10000', () => {
    expect(resolve({}).logs).toEqual({ keep: 200 });
    expect(resolve({ logs: {} }).logs).toEqual({ keep: 200 });
    expect(resolve({ logs: { keep: 0 } }).logs).toEqual({ keep: 0 });
    expect(resolve({ logs: { keep: 50 } }).logs).toEqual({ keep: 50 });
    expect(resolve({ logs: { keep: 10000 } }).logs).toEqual({ keep: 10000 });
  });

  it.each([[-1], [1.5], ['x'], [10001], [Number.NaN]])('rejects logs.keep %j', (keep) => {
    expect(() => resolve({ logs: { keep } })).toThrow(/invalid config key "logs\.keep"/);
  });

  it('rejects an unknown logs key and says what is accepted', () => {
    expect(() => resolve({ logs: { dir: '/x' } })).toThrow(/unknown config key "logs\.dir"; accepted keys: keep/);
  });

  it('runIdHost defaults to true and takes false', () => {
    expect(resolve({}).runIdHost).toBe(true);
    expect(resolve({ runIdHost: true }).runIdHost).toBe(true);
    expect(resolve({ runIdHost: false }).runIdHost).toBe(false);
  });

  it('runIdHost: "no" is an error that names the key', () => {
    expect(() => resolve({ runIdHost: 'no' })).toThrow(/invalid config key "runIdHost"/);
  });

  it('a misspelt runIdhost is an error that lists the accepted keys, runIdHost among them', () => {
    expect(() => resolve({ runIdhost: false })).toThrow(/unknown config key "runIdhost"; accepted keys: .*\brunIdHost\b/);
  });

  it('capture.hide takes CSS selectors, and nothing that would end the rule they are put in', () => {
    expect(resolve({ capture: { hide: ['#cookie-bar', '[aria-label="Cookies, please"]'] } }).capture.hide).toEqual(['#cookie-bar', '[aria-label="Cookies, please"]']);
    for (const bad of ['', '  ', 'p{color:red}', 'a}', '@import "x"', 'a /* b', 'a<b', 'p:is(', 'a[b', 'a)', '[a="b]', 'a\\', '[a="b\nc"]']) {
      expect(() => resolve({ capture: { hide: [bad] } }), bad).toThrow(/invalid config key "capture\.hide/);
    }
  });

  it('rejects an unknown capture key and a non-boolean value', () => {
    expect(() => resolve({ capture: { fullpage: true } })).toThrow(/unknown config key "capture\.fullpage"; accepted keys: fullPage, hide/);
    expect(() => resolve({ capture: { fullPage: 'yes' } })).toThrow(/invalid config key "capture\.fullPage"/);
  });

  it('perf thresholds default to DEFAULT_PERF and take overrides one by one', () => {
    expect(resolve({}).perf).toEqual({
      oversizedImageRatio: 4,
      oversizedImageMinKb: 50,
      uncompressedTextMinKb: 10,
      largeJsKb: 300,
      heavyPageKb: 3072,
      slowApiMs: 1000,
      renderBlockingCssKb: 20,
      lazyImageMinKb: 10,
      unusedJsPercent: 60,
      unusedJsMinKb: 250,
      slowWarnMs: 5000,
      slowFailMs: 10000,
      gateBudgets: false,
      longRequests: [],
    });
    const over = resolve({ perf: { slowApiMs: 2500 } }).perf;
    expect(over.slowApiMs).toBe(2500);
    expect(over.largeJsKb).toBe(300);
  });

  it('perf.gateBudgets defaults to false, takes true and false, and rejects a non-boolean', () => {
    expect(resolve({}).perf.gateBudgets).toBe(false);
    expect(resolve({ perf: { gateBudgets: true } }).perf.gateBudgets).toBe(true);
    expect(resolve({ perf: { gateBudgets: false } }).perf.gateBudgets).toBe(false);
    expect(resolve({ perf: { gateBudgets: true } }).perf.slowApiMs).toBe(1000);
    expect(() => resolve({ perf: { gateBudgets: 'yes' } })).toThrow(/invalid config key "perf\.gateBudgets"/);
  });

  it('rejects an unknown perf key, a zero, a negative and a percent above 100; accepts 100', () => {
    expect(() => resolve({ perf: { largeJsKB: 1 } })).toThrow(
      /unknown config key "perf\.largeJsKB"; accepted keys: oversizedImageRatio, oversizedImageMinKb, uncompressedTextMinKb, largeJsKb, heavyPageKb, slowApiMs, renderBlockingCssKb, lazyImageMinKb, unusedJsPercent, unusedJsMinKb, slowWarnMs, slowFailMs, gateBudgets, longRequests/,
    );
    expect(() => resolve({ perf: { slowApiMs: 0 } })).toThrow(/invalid config key "perf\.slowApiMs"/);
    expect(() => resolve({ perf: { largeJsKb: -5 } })).toThrow(/invalid config key "perf\.largeJsKb"/);
    expect(() => resolve({ perf: { heavyPageKb: 'big' } })).toThrow(/invalid config key "perf\.heavyPageKb"/);
    expect(() => resolve({ perf: { unusedJsPercent: 101 } })).toThrow(/invalid config key "perf\.unusedJsPercent"/);
    expect(resolve({ perf: { unusedJsPercent: 100 } }).perf.unusedJsPercent).toBe(100);
  });

  it('fills defaults', () => {
    const c = resolveConfig({ baseURL: 'http://localhost:3100' }, '/r', null);
    expect(c.viewports).toEqual(['phone', 'tablet', 'windows-16', 'macbook-16']);
    expect(c.screens.map((s) => `${s.width}x${s.height}`)).toEqual(['375x812', '768x1024', '1536x960', '1728x1117']);
    expect(c.budget).toEqual({ maxUsdPerRun: 0.5, maxMinutes: 10 });
    expect(c.crawl).toEqual({ maxPages: 50, sameOrigin: true, exclude: [], excludeQuery: ['add-to-cart', 'addtocart', 'add_to_cart', 'remove_item', 'delete', ...['delete', 'remove', 'add', 'empty', 'clear', 'logout', 'signout', 'cancel', 'unsubscribe', 'buy'].map((value) => `action=${value}`)], robots: 'auto' });
    expect(c.concurrency).toBe(defaultConcurrency(availableParallelism()));
    expect(c.framework).toBe('generic');
    expect(c.specsDir).toBe('smokejumper/specs');
    expect(c.cache.dir).toBe('.smokejumper/cache');
    expect(c.runsDir).toBe('.smokejumper/runs');
    expect(c.baseline.file).toBe('smokejumper/baseline.json');
    expect(c.model).toEqual({
      baseURL: 'https://api.anthropic.com/v1',
      name: 'claude-haiku-5-5',
      planner: 'claude-sonnet-5-5',
      apiKeyEnv: 'SMOKEJUMPER_API_KEY',
      judge: 'advisory',
      pricing: {},
    });
    expect(c.root).toBe('/r');
    expect(c.warnings).toEqual([]);
  });

  it('accepts the PLAN.md config', () => {
    const c = resolveConfig(
      {
        baseURL: 'http://localhost:3000',
        framework: 'nextjs-app',
        auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
        model: { baseURL: 'https://api.anthropic.com/v1', name: 'claude-haiku', judge: 'advisory' },
        cache: { dir: '.smokejumper/cache' },
        budget: { maxUsdPerRun: 0.5, maxMinutes: 10 },
        crawl: { maxPages: 50, sameOrigin: true },
      },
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
    expect(resolveConfig({ baseURL: 'http://x' }, '/r', null).loginPaths).toEqual([
      '**/login',
      '**/log-in',
      '**/signin',
      '**/sign-in',
      '**/sign_in',
      '/auth',
      '/auth/**',
      '/api/auth/signin/**',
    ]);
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

describe('perf.slowWarnMs, perf.slowFailMs and perf.longRequests (slow-load and slow-request)', () => {
  it('resolveConfig defaults the slow thresholds to 5 s and 10 s', () => {
    const c = resolve({});
    expect([c.perf.slowWarnMs, c.perf.slowFailMs]).toEqual([5000, 10000]);
  });
  it('resolveConfig refuses slowFailMs that is not greater than slowWarnMs', () => {
    expect(() => resolve({ perf: { slowWarnMs: 8000, slowFailMs: 8000 } })).toThrow(
      'invalid config key "perf.slowFailMs": must be greater than perf.slowWarnMs (8000)',
    );
    expect(() => resolve({ perf: { slowWarnMs: 9000, slowFailMs: 8000 } })).toThrow(
      'invalid config key "perf.slowFailMs": must be greater than perf.slowWarnMs (9000)',
    );
  });
  it('resolveConfig accepts slowFailMs one above slowWarnMs', () => {
    expect(resolve({ perf: { slowWarnMs: 8000, slowFailMs: 8001 } }).perf.slowFailMs).toBe(8001);
  });
  it('the cross-field check compares against the default of the key left out', () => {
    // slowFailMs alone, below the default slowWarnMs of 5000
    expect(() => resolve({ perf: { slowFailMs: 4000 } })).toThrow('must be greater than perf.slowWarnMs (5000)');
    // slowWarnMs alone, above the default slowFailMs of 10000
    expect(() => resolve({ perf: { slowWarnMs: 12000 } })).toThrow('must be greater than perf.slowWarnMs (12000)');
  });
  it('resolveConfig refuses a zero or negative slow threshold', () => {
    expect(() => resolve({ perf: { slowWarnMs: 0 } })).toThrow(/invalid config key "perf\.slowWarnMs"/);
    expect(() => resolve({ perf: { slowFailMs: -1 } })).toThrow(/invalid config key "perf\.slowFailMs"/);
  });
  it('resolveConfig keeps perf.longRequests and defaults it to an empty list', () => {
    expect(resolve({}).perf.longRequests).toEqual([]);
    expect(resolve({ perf: { longRequests: ['/api/poll/**', '/events'] } }).perf.longRequests).toEqual(['/api/poll/**', '/events']);
  });
  it('resolveConfig refuses a perf.longRequests entry that is not a path glob', () => {
    expect(() => resolve({ perf: { longRequests: ['api/poll'] } })).toThrow(
      'invalid config key "perf.longRequests": "api/poll" must be a path glob that starts with /',
    );
    expect(() => resolve({ perf: { longRequests: ['/ok', ''] } })).toThrow(
      'invalid config key "perf.longRequests": "" must be a path glob that starts with /',
    );
  });
  it('resolveConfig refuses a perf.longRequests that is not a list of strings', () => {
    expect(() => resolve({ perf: { longRequests: '/events' } })).toThrow(/invalid config key "perf\.longRequests"/);
    expect(() => resolve({ perf: { longRequests: [1] } })).toThrow(/invalid config key "perf\.longRequests/);
  });
  it('resolveConfig accepts 50 perf.longRequests entries and refuses 51', () => {
    const entries = (n: number) => Array.from({ length: n }, (_, i) => `/p${i}`);
    expect(resolve({ perf: { longRequests: entries(50) } }).perf.longRequests).toHaveLength(50);
    expect(() => resolve({ perf: { longRequests: entries(51) } })).toThrow(/invalid config key "perf\.longRequests"/);
  });
  it('an unknown perf key lists longRequests among the accepted keys', () => {
    expect(() => resolve({ perf: { longRequest: [] } })).toThrow(/accepted keys: .*gateBudgets, longRequests/);
  });
  it('checks.perf.ignore accepts the two slow rule ids, bare or with a path glob', () => {
    for (const rule of ['slow-load', 'slow-request']) {
      expect(perfPatternProblem(rule)).toBeNull();
      expect(perfPatternProblem(`${rule} /reports/**`)).toBeNull();
    }
    expect(perfPatternProblem('slow-nothing')).toMatch(/unknown perf rule "slow-nothing"/);
  });
  it('the slow audits are not skipped on a dev server', () => {
    expect(DEV_SERVER_SKIPPED).not.toContain('slow-load');
    expect(DEV_SERVER_SKIPPED).not.toContain('slow-request');
  });
});

describe('crawl.excludeQuery: which addresses act on a plain visit (D438)', () => {
  const listed = (query: string, names: readonly string[] = DEFAULT_EXCLUDE_QUERY): boolean => hasListedQuery(new URL(`http://x/p?${query}`), names);

  it.each(['delete', 'remove', 'add', 'empty', 'clear', 'logout', 'signout', 'cancel', 'unsubscribe', 'buy'])('leaves out action=%s by default', (value) => {
    expect(listed(`action=${value}`)).toBe(true);
  });

  it.each([
    ['action=view', false],
    ['action=history', false],
    ['action=delete-all', false],
    ['action', false],
    ['ACTION=Delete', true],
    ['a=view&action=view&action=remove', true],
    ['action[]=delete', true],
    ['delete[0]=7', true],
    ['add-to-cart=5', true],
    ['filter[action]=delete', false],
    ['do=delete', false],
  ])('reads ?%s as %s', (query, expected) => {
    expect(listed(query)).toBe(expected);
  });

  it('takes a name of the list for any value, and name=value for that value only', () => {
    expect([listed('tab=a', ['tab']), listed('tab=danger', ['tab=danger']), listed('tab=a', ['tab=danger']), listed('tab[x]=danger', ['tab[]=danger'])]).toEqual([true, true, false, true]);
  });
});

describe('crawl.auth (one saved sign-in for every crawled page)', () => {
  const baseURL = 'http://x';
  const resolveWith = (over: object) => resolveConfig({ baseURL, ...over }, '/r', null);

  it('resolveConfig accepts crawl.auth that names an auth entry', () => {
    expect(resolveWith({ auth: { user: { storageState: 's.json' } }, crawl: { auth: 'user' } }).crawl.auth).toBe('user');
  });

  it('resolveConfig leaves crawl.auth unset when the config does not set it', () => {
    expect(resolveWith({ auth: { user: { storageState: 's.json' } } }).crawl.auth).toBeUndefined();
  });

  it('resolveConfig refuses crawl.auth that names no auth entry and lists the accepted names', () => {
    expect(() => resolveWith({ auth: { user: { storageState: 's.json' }, admin: { storageState: 'a.json' } }, crawl: { auth: 'root' } })).toThrow(
      'invalid config key "crawl.auth": unknown auth "root"; accepted: user, admin',
    );
  });

  it('resolveConfig says no auth is configured when crawl.auth is set and the auth map is empty', () => {
    expect(() => resolveWith({ crawl: { auth: 'user' } })).toThrow('invalid config key "crawl.auth": unknown auth "user"; no auth is configured');
  });

  it('resolveConfig lists crawl.auth among the accepted crawl keys', () => {
    expect(() => resolveWith({ crawl: { auht: 'user' } })).toThrow('accepted keys: maxPages, sameOrigin, exclude, excludeQuery, robots, auth');
  });
});

describe('app.version (the owner names the version of the app under test, D347)', () => {
  const resolveWith = (over: object) => resolveConfig({ baseURL: 'http://x', ...over }, '/r', null);

  it('resolves app.version when it is a version', () => {
    expect(resolveWith({ app: { version: '1.4.2' } }).app).toEqual({ version: '1.4.2' });
  });

  it('resolves to an empty app when the config has none', () => {
    expect(resolveWith({}).app).toEqual({});
  });

  it.each([
    ['a space', '1 2'],
    ['a markup character', '<b>1</b>'],
    ['an empty string', ''],
    ['65 characters', 'x'.repeat(65)],
    ['a leading dot', '.1'],
  ])('refuses app.version with %s and names the rule and the value', (_name, version) => {
    expect(() => resolveWith({ app: { version } })).toThrow(
      `invalid config key "app.version": must be ${APP_VERSION_RULE} (got "${version}")`,
    );
  });

  it('accepts 64 characters, the longest version', () => {
    expect(resolveWith({ app: { version: 'x'.repeat(64) } }).app.version).toBe('x'.repeat(64));
  });

  it('refuses an unknown key under app and lists the accepted one', () => {
    expect(() => resolveWith({ app: { build: 'x' } })).toThrow('unknown config key "app.build"; accepted keys: version');
  });

  it('refuses app that is not an object', () => {
    expect(() => resolveWith({ app: 'x' })).toThrow(/invalid config key "app": .*\(got "x"\)/);
  });

  it('lists app among the accepted top-level keys', () => {
    expect(() => resolveWith({ apps: {} })).toThrow(/accepted keys: .*\bapp\b/);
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
  const body = 'baseURL: http://localhost:4000\nframework: generic\n';

  it.each(['smokejumper.config.yaml', 'smokejumper.config.yml'])('loads %s', async (name) => {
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

  it('throws ConfigError for an explicit file that is not there', async () => {
    const dir = await makeTempDir('sj-config-');

    await expect(loadConfig(dir, 'nope.yaml')).rejects.toBeInstanceOf(ConfigError);
  });

  it.each(['smokejumper.config.ts', 'smokejumper.config.mts', 'smokejumper.config.mjs', 'smokejumper.config.js', 'other.cjs', 'other.CTS', 'other.TS'])(
    'refuses the code config %s named explicitly: it says configs are YAML, and never runs the file',
    async (name) => {
      const dir = await makeTempDir('sj-config-');
      const mark = join(dir, 'ran');
      await writeFile(join(dir, name), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'x');\n`);

      const error = await loadConfig(dir, name).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LeftoverConfigError);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toBe(`${join(dir, name)}: configs are YAML since 0.4.0; run \`smokejumper init\` and copy your settings into the new file`);
      expect(existsSync(mark)).toBe(false);
    },
  );

  it.each(['config.json', 'config', 'config.yaml.bak', 'config.toml'])('refuses an explicit %s, naming the endings it takes, without reading it', async (name) => {
    const dir = await makeTempDir('sj-config-');
    await mkdir(join(dir, name));

    const error = await loadConfig(dir, name).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigError);
    expect(error).not.toBeInstanceOf(LeftoverConfigError);
    expect((error as Error).message).toBe(`${join(dir, name)}: a config is a YAML file: its name must end in .yaml or .yml`);
  });

  it('takes a YAML name in any letter case (control)', async () => {
    const dir = await makeTempDir('sj-config-');
    await writeFile(join(dir, 'other.YML'), body);

    expect((await loadConfig(dir, 'other.YML'))?.baseURL).toBe('http://localhost:4000');
  });

  it('honours an explicit file', async () => {
    const dir = await makeTempDir('sj-config-');
    await writeFile(join(dir, 'custom.yaml'), body);
    expect((await loadConfig(dir, 'custom.yaml'))?.baseURL).toBe('http://localhost:4000');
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

describe('http and apiOrigins (protected previews, D154)', () => {
  const resolve = (extra: Record<string, unknown>) => resolveConfig({ baseURL: 'http://x', ...extra }, '/r', null);

  it('defaults to no http options and no api origins', () => {
    const c = resolve({});
    expect(c.http).toEqual({});
    expect(c.apiOrigins).toEqual([]);
  });

  it('keeps headers, credentials and ignoreHTTPSErrors as given', () => {
    const c = resolve({
      http: {
        headers: { 'x-vercel-protection-bypass': 's3cret', 'x-vercel-set-bypass-cookie': 'true' },
        credentials: { username: 'ci', password: 'pw' },
        ignoreHTTPSErrors: true,
      },
    });
    expect(c.http).toEqual({
      headers: { 'x-vercel-protection-bypass': 's3cret', 'x-vercel-set-bypass-cookie': 'true' },
      credentials: { username: 'ci', password: 'pw' },
      ignoreHTTPSErrors: true,
    });
  });

  it('lists http and apiOrigins among the accepted top-level keys', () => {
    expect(() => resolve({ bogus: 1 })).toThrow(/accepted keys: .*\bhttp, apiOrigins\b/);
  });

  it('rejects an unknown key under http and under http.credentials, listing the accepted ones', () => {
    expect(() => resolve({ http: { header: {} } })).toThrow(/unknown config key "http\.header"; accepted keys: headers, credentials, ignoreHTTPSErrors/);
    expect(() => resolve({ http: { credentials: { user: 'a', password: 'b' } } })).toThrow(
      /unknown config key "http\.credentials\.user"; accepted keys: username, password/,
    );
  });

  it('requires both credential fields', () => {
    expect(() => resolve({ http: { credentials: { username: 'ci' } } })).toThrow(/missing required config key "http\.credentials\.password"/);
  });

  it.each([
    // a name with a space may be `key value` written as one, so it is not printed
    ['a header name with a space', { 'x bypass': 'v' }, 'http.headers.\\(not shown\\)'],
    ['an empty header name', { '': 'v' }, 'http.headers.'],
    ['a header value with a line break', { 'x-bypass': 'v\r\nx-injected: 1' }, 'http.headers.x-bypass'],
    ['a header value that is not a string', { 'x-bypass': 5 }, 'http.headers.x-bypass'],
    // the documented `process.env.X ?? ''` pattern must not send an empty bypass header silently (5.1 M-5)
    ['an empty header value', { 'x-bypass': '' }, 'http.headers.x-bypass'],
    ['a whitespace-only header value', { 'x-bypass': '  \t' }, 'http.headers.x-bypass'],
    // headers the browser owns: Playwright drops or ignores them, so the setting would look applied and not be (F28, 5.1 M-6)
    ['the Host header', { Host: 'example.com' }, 'http.headers.Host'],
    ['the Cookie header in lower case', { cookie: 'a=b' }, 'http.headers.cookie'],
    ['the Content-Length header', { 'Content-Length': '5' }, 'http.headers.Content-Length'],
    ['the Connection header in upper case', { CONNECTION: 'close' }, 'http.headers.CONNECTION'],
    // the second of two names that differ only in letter case would silently win (F28, 5.1 M-7)
    ['two names that differ only in letter case', { 'X-A': '1', 'x-a': '2' }, 'http.headers'],
  ])('rejects %s, naming the key', (_name, headers, key) => {
    expect(() => resolve({ http: { headers } })).toThrow(new RegExp(`invalid config key "${key.replace(/\./g, '\\.')}"`));
  });

  it('says why a reserved header is refused: Cookie points at auth.storageState, the others say the browser sets them', () => {
    expect(() => resolve({ http: { headers: { Cookie: 'a=b' } } })).toThrow(
      'invalid config key "http.headers.Cookie": Cookie cannot be set here, the browser manages it (use auth.storageState)',
    );
    expect(() => resolve({ http: { headers: { host: 'x' } } })).toThrow('invalid config key "http.headers.host": host cannot be set here, the browser sets it');
  });

  // Mcore3 review M3: the old text said an empty header is not sent; it is sent, and every page then gates on 401
  it('words an empty header value like the SMOKEJUMPER_HEADERS rule and does not say it is not sent', () => {
    let message = '';
    try {
      resolve({ http: { headers: { 'x-bypass': '' } } });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('invalid config key "http.headers.x-bypass": must be "Name: value" with a valid header name and a value');
    expect(message).not.toContain('is not sent');
  });

  // Mcore3 review M4: the superRefine stopped at the first bad header, so a config with two was fixed one run at a time
  it.each([
    ['an empty value and a reserved name', { 'x-a': '', Cookie: 'a=b' }, ['http.headers.x-a', 'http.headers.Cookie']],
    ['two empty values', { 'x-a': '', 'x-b': ' ' }, ['http.headers.x-a', 'http.headers.x-b']],
    ['two reserved names', { host: 'x', Connection: 'close' }, ['http.headers.host', 'http.headers.Connection']],
    ['a reserved name, then a spelling repeat', { Host: 'x', 'X-A': '1', 'x-a': '2' }, ['http.headers.Host', 'http.headers']],
  ])('reports every bad header, not only the first: %s', (_name, headers, keys) => {
    let message = '';
    try {
      resolve({ http: { headers } });
    } catch (e) {
      message = (e as Error).message;
    }
    for (const key of keys) expect(message, message).toContain(`invalid config key "${key}":`);
  });

  it('says what is wrong with the second bad header in the words of the first', () => {
    expect(() => resolve({ http: { headers: { host: 'x', Cookie: 'a=b' } } })).toThrow(
      'invalid config key "http.headers.host": host cannot be set here, the browser sets it; also invalid config key "http.headers.Cookie": Cookie cannot be set here, the browser manages it (use auth.storageState)',
    );
  });

  it('reports one bad header as it always did (no "also" clause)', () => {
    expect(() => resolve({ http: { headers: { Cookie: 'a=b' } } })).toThrow(/invalid config key "http\.headers\.Cookie": Cookie cannot be set here, the browser manages it \(use auth\.storageState\)$/);
  });

  it('still accepts an ordinary bypass header, a value with inner spaces and names that differ by more than case (positive control)', () => {
    const headers = { 'X-Vercel-Protection-Bypass': 's3cret', 'X-Note': 'two words', 'X-A': '1', 'X-B': '1' };
    expect(resolve({ http: { headers } }).http.headers).toEqual(headers);
  });

  it('never echoes a rejected header value or password in the error', () => {
    const secret = 'sk-do-not-print';
    for (const http of [{ headers: { 'x-bypass': `${secret}\n` } }, { credentials: { username: 'ci', password: 7 as unknown as string } }, { credentials: { username: `${secret}\n`, password: 'p' } }]) {
      let message = '';
      try {
        resolve({ http });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message, JSON.stringify(http)).toMatch(/invalid config key "http\./);
      expect(message).not.toContain(secret);
    }
  });

  it('reduces each apiOrigins entry to its origin', () => {
    expect(resolve({ apiOrigins: ['https://api.example.com', 'http://127.0.0.1:4000/', 'https://API.example.org:443'] }).apiOrigins).toEqual([
      'https://api.example.com',
      'http://127.0.0.1:4000',
      'https://api.example.org',
    ]);
  });

  it.each([
    ['a path', 'https://api.example.com/v1'],
    ['a query', 'https://api.example.com?x=1'],
    ['a non-http scheme', 'ftp://api.example.com'],
    ['a bare host', 'api.example.com'],
    ['user info', 'https://user:pw@api.example.com'],
  ])('rejects an apiOrigins entry with %s, asking for an origin', (_name, entry) => {
    expect(() => resolve({ apiOrigins: [entry] })).toThrow(/invalid config key "apiOrigins\.0": must be an origin/);
  });
});

describe('SMOKEJUMPER_HEADERS (the Action headers input)', () => {
  const base = () => resolveConfig({ baseURL: 'http://x', http: { headers: { 'X-Keep': 'a', 'X-Over': 'old' } } }, '/r', null);

  it('parses Name: value lines, skipping blank lines and CRLF endings, and keeps colons inside a value', () => {
    expect(parseHeaderLines('x-a: 1\r\n\r\nX-B:  two words \nx-c: https://h:80/p\n')).toEqual({
      'x-a': '1',
      'X-B': 'two words',
      'x-c': 'https://h:80/p',
    });
  });

  it.each([
    ['a line without a colon', 'x-a 1', 1],
    ['an empty value', 'x-a: 1\nx-b:   ', 2],
    ['an invalid header name', 'x-a: 1\nx b: 2', 2],
    ['an empty name', ': value', 1],
  ])('rejects %s and names the line but not the text', (_name, text, line) => {
    let message = '';
    try {
      parseHeaderLines(text, 'SMOKEJUMPER_HEADERS');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      message = (e as Error).message;
    }
    expect(message).toBe(`SMOKEJUMPER_HEADERS line ${line} must be "Name: value" with a valid header name and a value`);
  });

  it.each([
    ['Cookie', 'x-a: 1\nCookie: session=hunter2', 'SMOKEJUMPER_HEADERS line 2: Cookie cannot be set here, the browser manages it (use auth.storageState)'],
    ['a reserved name in lower case', 'content-length: 9', 'SMOKEJUMPER_HEADERS line 1: content-length cannot be set here, the browser sets it'],
    ['two names that differ only in letter case', 'X-A: first-secret\nx-b: 2\nx-a: second-secret', 'SMOKEJUMPER_HEADERS line 3 repeats the header name of line 1 (names are compared ignoring letter case)'],
  ])('rejects %s, naming the line and never the value', (_name, text, expected) => {
    let error: unknown;
    try {
      parseHeaderLines(text, 'SMOKEJUMPER_HEADERS');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe(expected);
    expect((error as Error).message).not.toMatch(/hunter2|first-secret|second-secret/);
  });

  it('merges the env headers over the config headers, replacing a header of the same name in any letter case', () => {
    const merged = applyEnvHeaders(base(), { SMOKEJUMPER_HEADERS: 'x-over: new\nX-Added: 1' });
    expect(merged.http.headers).toEqual({ 'X-Keep': 'a', 'x-over': 'new', 'X-Added': '1' });
  });

  it('leaves the config untouched when the variable is unset or blank', () => {
    expect(applyEnvHeaders(base(), {}).http.headers).toEqual({ 'X-Keep': 'a', 'X-Over': 'old' });
    expect(applyEnvHeaders(base(), { SMOKEJUMPER_HEADERS: ' \n ' }).http.headers).toEqual({ 'X-Keep': 'a', 'X-Over': 'old' });
  });

  it('keeps credentials and ignoreHTTPSErrors when it adds headers to a config that had none', () => {
    const c = resolveConfig({ baseURL: 'http://x', http: { credentials: { username: 'u', password: 'p' }, ignoreHTTPSErrors: true } }, '/r', null);
    expect(applyEnvHeaders(c, { SMOKEJUMPER_HEADERS: 'x-a: 1' }).http).toEqual({
      headers: { 'x-a': '1' },
      credentials: { username: 'u', password: 'p' },
      ignoreHTTPSErrors: true,
    });
  });
});
