// `runConfigOf`: what a report may keep of the config, the flags and the environment of a run (v0.4 design, section 3). It is pure.
// The rule is an allowlist: a row of CONFIG_REFERENCE or FLAG_REFERENCE says how a value is shown, and a value with no row is never
// stored. The leak test over every surface is `run-setup-leak.test.ts`.
import { describe, expect, it } from 'vitest';
import { ReportSchema } from '@smokejumper/core';
import { CONFIG_REFERENCE, resolveConfig, type ResolvedConfig } from '@smokejumper/spec';
import { FLAG_REFERENCE } from '../src/flag-reference';
import type { GivenFlag } from '../src/given-flags';
import { RUN_ENV_NAMES, runConfigOf, type RunScope } from '../src/provenance/run-config';

const ROOT = '/work/project';
const FILE = `${ROOT}/smokejumper.config.yaml`;
/** a secret that has no shape any detector knows, long enough to be matched exactly (8 characters or more) */
const PLAIN = 'hunter2-like-secret';
/** the screens of a config that names none, as entries of the list */
const DEFAULT_SCREENS = ['phone', 'tablet', 'windows-16', 'macbook-16'];

const configOf = (input: object = {}, file: string | null = FILE): ResolvedConfig => resolveConfig({ baseURL: 'http://localhost:3000', ...input }, ROOT, file);

function run(over: { config?: ResolvedConfig; scope?: RunScope; flags?: GivenFlag[]; env?: Record<string, string | undefined>; secrets?: string[]; homes?: string[] } = {}) {
  return runConfigOf({ config: over.config ?? configOf(), scope: over.scope ?? 'project', flags: over.flags ?? [], env: over.env ?? {}, secrets: over.secrets ?? [], homes: over.homes ?? [] });
}

/** The default of a setting as the report writes a value, read from the table (the screens default is its own table's). */
const tableDefault = (key: string): string => JSON.stringify(CONFIG_REFERENCE.find((row) => row.path === key)?.default);

const setting = (key: string, over: Parameters<typeof run>[0] = {}) => run(over).settings.find((s) => s.key === key);

describe('runConfigOf: the settings of a project run', () => {
  it('names the config file, never a path, and shows an untouched config as defaults', () => {
    const out = run();

    expect(out.file).toBe('smokejumper.config.yaml');
    expect(setting('viewports')).toEqual({ key: 'viewports', value: '["phone","tablet","windows-16","macbook-16"]', state: 'default', items: DEFAULT_SCREENS });
    expect(setting('crawl.maxPages')).toEqual({ key: 'crawl.maxPages', value: '50', state: 'default' });
    expect(setting('checks.security.rules.open-cors')).toEqual({ key: 'checks.security.rules.open-cors', value: 'true', state: 'default' });
    expect(out.settings.filter((s) => s.state === 'changed')).toEqual([]);
  });

  it('records checks.a11y.gate, as changed when it is on, also for a crawl of another site (D408)', () => {
    const gated = configOf({ checks: { a11y: { gate: true } } });

    expect(setting('checks.a11y.gate')).toEqual({ key: 'checks.a11y.gate', value: 'false', state: 'default' });
    expect(setting('checks.a11y.gate', { config: gated })).toEqual({ key: 'checks.a11y.gate', value: 'true', state: 'changed', default: 'false' });
    expect(setting('checks.a11y.gate', { config: gated, scope: 'elsewhere' })).toEqual({ key: 'checks.a11y.gate', value: 'true', state: 'changed', default: 'false' });
  });

  it('has a file of null when the config was made with no file', () => {
    expect(run({ config: configOf({}, null) }).file).toBeNull();
  });

  it('shows a value that differs from its default as changed, and a list equal to its default as default', () => {
    const config = configOf({ crawl: { maxPages: 20 }, viewports: [375] });

    expect(setting('crawl.maxPages', { config })).toEqual({ key: 'crawl.maxPages', value: '20', state: 'changed', default: '50' });
    expect(setting('viewports', { config })).toEqual({ key: 'viewports', value: '[375]', state: 'changed', default: tableDefault('viewports'), items: ['375'] });
    // the same list as the default, written out by hand, and one that differs by an entry
    const written = configOf({ loginPaths: [...configOf().loginPaths] });
    expect(setting('loginPaths', { config: written })?.state).toBe('default');
    expect(setting('loginPaths', { config: configOf({ loginPaths: [...configOf().loginPaths, '/sso'] }) })?.state).toBe('changed');
  });

  it('gives the state `set` and never `changed` to a setting with no fixed default', () => {
    const config = configOf({ concurrency: 3, app: { version: '1.4.2' }, auth: { admin: { storageState: 'a.json' } }, crawl: { auth: 'admin' } });
    const noDefault = CONFIG_REFERENCE.filter((row) => row.noDefault === true).map((row) => row.path);

    const states = run({ config }).settings.filter((s) => noDefault.includes(s.key));

    expect(states.length).toBeGreaterThanOrEqual(4);
    expect(states.every((s) => s.state === 'set')).toBe(true);
    expect(setting('concurrency', { config })).toEqual({ key: 'concurrency', value: '3', state: 'set' });
  });

  it('leaves out a setting with no default that nothing sets, and keeps baseURL and concurrency, which always have a value', () => {
    const keys = run().settings.map((s) => s.key);

    for (const absent of ['auth', 'http.headers', 'http.credentials', 'app.version', 'model.pricing', 'crawl.auth']) expect(keys).not.toContain(absent);
    expect(keys).toContain('baseURL');
    expect(keys).toContain('concurrency');
  });

  it.each([
    ['ci.app.start', { start: 'npm start' }],
    ['ci.app.serve', { serve: 'dist' }],
  ])('has one entry for every row of CONFIG_REFERENCE when every setting is given, with %s of the two that exclude each other, in the order of the table', (given, app) => {
    const config = configOf({
      ci: { app: { ...app, url: 'http://localhost:4321' } },
      auth: { admin: { storageState: 'a.json' } },
      http: { headers: { 'x-bypass': 'value-1' }, credentials: { username: 'ci', password: 'pw-pw-pw-pw' } },
      app: { version: '1.0.0' },
      model: { pricing: { m: { inputPerMTok: 1, outputPerMTok: 2 } } },
      crawl: { auth: 'admin' },
      checks: { ...configOf().checks, 'outside-links': { enabled: true } },
    });

    expect(run({ config }).settings.map((s) => s.key)).toEqual(CONFIG_REFERENCE.map((row) => row.path).filter((path) => path === given || !['ci.app.start', 'ci.app.serve'].includes(path)));
  });

  it('says of the start command only that it is set, since a command can hold a secret', () => {
    const config = configOf({ ci: { app: { start: 'TOKEN=abc123 npm start' } } });

    expect(setting('ci.app.start', { config })).toEqual({ key: 'ci.app.start', value: 'set', state: 'set' });
  });

  it('writes http.ignoreHTTPSErrors as its default false when the config leaves it out, so every value is text and the report parses', () => {
    expect(setting('http.ignoreHTTPSErrors')).toEqual({ key: 'http.ignoreHTTPSErrors', value: 'false', state: 'default' });
    expect(run().settings.every((s) => typeof s.value === 'string')).toBe(true);
  });

  it('gives a setting that is `names` as the names only: header names and sign-in names, never a value, a path or a script', () => {
    const config = configOf({
      auth: { admin: { storageState: '.auth/admin.json', setup: 'scripts/login.mjs' }, user: { storageState: '.auth/user.json' } },
      http: { headers: { 'x-vercel-protection-bypass': PLAIN, 'x-other': 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' } },
      crawl: { auth: 'admin' },
    });

    const shown = run({ config, secrets: [PLAIN] }).settings;

    expect(shown.find((s) => s.key === 'auth')?.value).toBe('["admin","user"]');
    expect(shown.find((s) => s.key === 'http.headers')?.value).toBe('["x-vercel-protection-bypass","x-other"]');
    expect(shown.find((s) => s.key === 'crawl.auth')?.value).toBe('["admin"]');
    const text = JSON.stringify(shown);
    for (const never of ['.auth/', 'login.mjs', PLAIN, 'ghp_abcdef']) expect(text).not.toContain(never);
  });

  it('gives a setting that is `set` as only that it is set', () => {
    const config = configOf({ http: { credentials: { username: 'ci-user', password: PLAIN } }, model: { pricing: { [`acme-${PLAIN}`]: { inputPerMTok: 1, outputPerMTok: 2 } } } });

    const shown = run({ config }).settings;

    expect(shown.find((s) => s.key === 'http.credentials')).toEqual({ key: 'http.credentials', value: 'set', state: 'set' });
    expect(shown.find((s) => s.key === 'model.pricing')).toEqual({ key: 'model.pricing', value: 'set', state: 'set' });
    const text = JSON.stringify(shown);
    for (const never of ['ci-user', PLAIN, 'acme-']) expect(text).not.toContain(never);
  });

  it('shows an address as its origin only: no user info, no path, no query, no fragment', () => {
    const config = configOf({
      baseURL: `https://ci:${PLAIN}@app.example.test:8443/private/path?token=abc&x=${PLAIN}#frag`,
      model: { baseURL: `https://proxy.example.test/v1/${PLAIN}?key=ghp_abcdefghijklmnopqrstuvwxyz0123456789` },
    });

    const shown = run({ config }).settings;

    expect(shown.find((s) => s.key === 'baseURL')).toEqual({ key: 'baseURL', value: 'https://app.example.test:8443', state: 'set' });
    expect(shown.find((s) => s.key === 'model.baseURL')).toEqual({ key: 'model.baseURL', value: 'https://proxy.example.test', state: 'changed', default: 'https://api.anthropic.com' });
    expect(JSON.stringify(shown)).not.toContain(PLAIN);
  });

  it('shows the default model address as its origin and as default', () => {
    expect(setting('model.baseURL')).toEqual({ key: 'model.baseURL', value: 'https://api.anthropic.com', state: 'default' });
  });

  it.each([
    ['the default', 'smokejumper/specs', 'smokejumper/specs', 'default'],
    ['a relative path written another way', './smokejumper/specs', 'smokejumper/specs', 'default'],
    ['a relative path inside the project', 'tests/specs', 'tests/specs', 'changed'],
    ['an absolute path inside the project', `${ROOT}/tests/specs`, 'tests/specs', 'changed'],
    ['the default as an absolute path', `${ROOT}/smokejumper/specs`, 'smokejumper/specs', 'default'],
    ['an absolute path under a home folder', '/Users/jane/clients/acme/specs', 'outside the project', 'changed'],
    ['a path that leaves the project by ..', '../shared/specs', 'outside the project', 'changed'],
    ['a name that only starts with two dots', '..specs', '..specs', 'changed'],
  ])('shows a path setting as relative to the config folder, or `outside the project`: %s', (_name, given, shown, state) => {
    expect(setting('specsDir', { config: configOf({ specsDir: given }) })).toEqual({ key: 'specsDir', value: shown, state, ...(state === 'changed' ? { default: 'smokejumper/specs' } : {}) });
  });

  it('applies the same path rule to every path setting', () => {
    const outside = '/Users/jane/clients/acme';
    const config = configOf({ cache: { dir: `${outside}/cache` }, baseline: { file: `${outside}/baseline.json` }, runsDir: `${outside}/runs` });

    const shown = run({ config }).settings;

    const defaults = [['cache.dir', '.smokejumper/cache'], ['baseline.file', 'smokejumper/baseline.json'], ['runsDir', '.smokejumper/runs']] as const;
    for (const [key, path] of defaults) expect(shown.find((s) => s.key === key)).toEqual({ key, value: 'outside the project', state: 'changed', default: path });
    expect(JSON.stringify(shown)).not.toContain('jane');
  });

  it.each([
    ['the default name', 'SMOKEJUMPER_API_KEY', '"SMOKEJUMPER_API_KEY"', 'default'],
    ['another name of a variable', 'ANTHROPIC_API_KEY', 'set', 'changed'],
    ['a key written instead of a name', 'sk-ant-api03-hunter2-like-0123456789', 'set', 'changed'],
    ['a key that has the shape of a name (S5)', 'gsk_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOP', 'set', 'changed'],
    ['64 upper-case characters, which may be a key (S5)', 'A1B2C3D4'.repeat(8), 'set', 'changed'],
    ['text with a space', 'my key', 'set', 'changed'],
    ['a name of 65 characters', `A${'B'.repeat(64)}`, 'set', 'changed'],
  ])('shows model.apiKeyEnv as its value only when it is the default name, else only that it is set: %s', (_name, given, shown, state) => {
    expect(setting('model.apiKeyEnv', { config: configOf({ model: { apiKeyEnv: given } }) })).toEqual({ key: 'model.apiKeyEnv', value: shown, state, ...(state === 'changed' ? { default: '"SMOKEJUMPER_API_KEY"' } : {}) });
  });

  it('shows the rows that are values as JSON text, with a known secret replaced inside the text and not after it is escaped', () => {
    const secret = 'ab"cd\\ef-ghij';
    const config = configOf({ model: { name: `claude-${secret}-tuned` }, impact: { ignore: [`docs/${PLAIN}/**`, 'dist/**'] } });

    const shown = run({ config, secrets: [secret, PLAIN] }).settings;

    expect(shown.find((s) => s.key === 'model.name')).toEqual({ key: 'model.name', value: '"claude-REDACTED-tuned"', state: 'changed', default: '"claude-haiku-5-5"' });
    expect(shown.find((s) => s.key === 'impact.ignore')?.value).toBe('["docs/REDACTED/**","dist/**"]');
  });

  it('also replaces the part of a header value after its scheme word, and the percent-encoded form of a secret (S6)', () => {
    const config = configOf({ model: { name: 'm' } });
    const secrets = ['Bearer supersecrettoken99', 'Basic dXNlcjpwYXNzd29yZA==', 'token ghp-token-value-12', 'p@ss w0rd/long&x'];
    const flags: GivenFlag[] = [
      { flag: '--tag', value: ['supersecrettoken99', 'dXNlcjpwYXNzd29yZA==', 'ghp-token-value-12', 'p%40ss%20w0rd%2Flong%26x'] },
      { flag: '--base', value: 'fix/supersecrettoken99' },
    ];

    const shown = run({ config, flags, secrets }).flags;

    expect(shown).toEqual([
      { name: '--tag', value: 'REDACTED, REDACTED, REDACTED, REDACTED' },
      { name: '--base', value: 'fix/REDACTED' },
    ]);
  });

  it('keeps the 8 character minimum for the derived forms: a scheme word and a short token stay', () => {
    const flags: GivenFlag[] = [{ flag: '--tag', value: ['Bearer', 'short7c'] }];

    expect(run({ flags, secrets: ['Bearer short7c'] }).flags).toEqual([{ name: '--tag', value: 'Bearer, short7c' }]);
  });

  it('replaces the home directory of the user by ~ in every free-text string, also inside a glob (S7)', () => {
    const config = configOf({ crawl: { exclude: ['/Users/alice/private/**', '**/Users/alice/x/*.png', '/Users/alice2/keep/**'] }, model: { name: 'm' } });
    const flags: GivenFlag[] = [{ flag: '--spec', value: '/Users/alice/proj/specs/*' }];

    const out = run({ config, flags, homes: ['/Users/alice'] });

    expect(out.settings.find((s) => s.key === 'crawl.exclude')?.value).toBe('["~/private/**","**~/x/*.png","/Users/alice2/keep/**"]');
    expect(out.flags).toEqual([{ name: '--spec', value: '~/proj/specs/*' }]);
    expect(JSON.stringify(out)).not.toContain('/Users/alice/');
  });

  it('does not take a home directory of a root or of one character: it would empty every path', () => {
    const flags: GivenFlag[] = [{ flag: '--spec', value: '/srv/specs/*' }];

    expect(run({ flags, homes: ['/', '', '/h'] }).flags).toEqual([{ name: '--spec', value: '/srv/specs/*' }]);
  });

  it('does not replace a secret shorter than 8 characters: it would also break the words around it', () => {
    const config = configOf({ model: { name: 'my-model-tuned' } });

    expect(setting('model.name', { config, secrets: ['model', 'tuned'] })?.value).toBe('"my-model-tuned"');
  });

  it('writes every setting as a report that parses', () => {
    const out = run({ config: configOf({ auth: { a: { storageState: 'a.json' } }, crawl: { auth: 'a' } }) });

    const parsed = ReportSchema.shape.run.shape.config.parse(out);

    expect(parsed?.settings.length).toBe(out.settings.length);
  });
});

describe('runConfigOf: a crawl of another site and a crawl with no config', () => {
  const elsewhere = (over: Parameters<typeof run>[0] = {}) => run({ scope: 'elsewhere', ...over });

  it('stores only the rows marked as behaviour, and no file name', () => {
    const config = configOf({ crawl: { maxPages: 7 }, viewports: [390] });

    const out = elsewhere({ config });

    expect(out.file).toBeNull();
    const stored = new Set(CONFIG_REFERENCE.filter((row) => row.elsewhere !== 'none').map((row) => row.path));
    expect(out.settings.map((s) => s.key).every((key) => stored.has(key))).toBe(true);
    expect(out.settings.find((s) => s.key === 'crawl.maxPages')).toEqual({ key: 'crawl.maxPages', value: '7', state: 'changed', default: '50' });
    for (const key of ['baseURL', 'auth', 'http.headers', 'specsDir', 'runsDir', 'model.name', 'impact.ignore', 'app.version']) {
      expect(out.settings.map((s) => s.key)).not.toContain(key);
    }
  });

  it('shows a list of path globs as a count: the names of the project are not the other site\'s', () => {
    const config = configOf({ crawl: { exclude: ['/internal/acme-payroll/*', '/admin/*'] }, loginPaths: ['/acme-sso'], perf: { longRequests: ['/api/acme/poll'] } });

    const shown = elsewhere({ config }).settings;

    expect(shown.find((s) => s.key === 'crawl.exclude')).toEqual({ key: 'crawl.exclude', value: '2 entries', state: 'changed', default: '0 entries' });
    expect(shown.find((s) => s.key === 'loginPaths')).toEqual({ key: 'loginPaths', value: '1 entry', state: 'changed', default: `${configOf().loginPaths.length} entries` });
    expect(shown.find((s) => s.key === 'perf.longRequests')).toEqual({ key: 'perf.longRequests', value: '1 entry', state: 'changed', default: '0 entries' });
    expect(JSON.stringify(shown)).not.toMatch(/acme|payroll|admin/);
  });

  it('stores the defaults and no file for a crawl with no config', () => {
    const config = resolveConfig({ baseURL: 'https://other.example.test' }, '/work', null);

    const out = run({ config, scope: 'none' });

    expect(out.file).toBeNull();
    expect(out.settings.find((s) => s.key === 'baseURL')).toEqual({ key: 'baseURL', value: 'https://other.example.test', state: 'set' });
    expect(out.settings.find((s) => s.key === 'viewports')).toEqual({ key: 'viewports', value: '["phone","tablet","windows-16","macbook-16"]', state: 'default', items: DEFAULT_SCREENS });
    expect(out.settings.filter((s) => s.state === 'changed')).toEqual([]);
  });
});

describe('runConfigOf: the entries of a setting that is a list (D419)', () => {
  const itemsOf = (key: string, over: Parameters<typeof run>[0] = {}) => setting(key, over)?.items;

  it('stores each entry of a list stored as a value: a string as it is, anything else as JSON', () => {
    const config = configOf({ exclude: ['/a', '/b/**'], ignore: [{ check: 'console', match: 'x', reason: 'why' }], viewports: [375] });

    expect(itemsOf('exclude', { config })).toEqual(['/a', '/b/**']);
    expect(itemsOf('ignore', { config })).toEqual(['{"check":"console","match":"x","reason":"why"}']);
    expect(itemsOf('viewports', { config })).toEqual(['375']);
    expect(itemsOf('apiOrigins', { config })).toEqual([]);
  });

  it('stores the names of a setting stored as names', () => {
    const config = configOf({ auth: { admin: { storageState: 'a.json' }, buyer: { storageState: 'b.json' } }, crawl: { auth: 'admin' } });

    expect(itemsOf('auth', { config })).toEqual(['admin', 'buyer']);
    // one name, not a list
    expect(itemsOf('crawl.auth', { config })).toBeUndefined();
  });

  it('takes a known secret out of an entry', () => {
    const config = configOf({ exclude: [`/key/${PLAIN}`] });

    expect(itemsOf('exclude', { config, secrets: [PLAIN] })).toEqual(['/key/REDACTED']);
  });

  it('stores none for a setting that is no list, stored as only set, or stored as a count', () => {
    const config = configOf({ exclude: ['/internal/*'], crawl: { exclude: ['/internal/*'] } });

    expect(itemsOf('crawl.maxPages', { config })).toBeUndefined();
    expect(itemsOf('exclude', { config, scope: 'elsewhere' })).toBeUndefined();
    expect(itemsOf('crawl.exclude', { config, scope: 'elsewhere' })).toBeUndefined();
  });
});

describe('runConfigOf: the flags', () => {
  const flag = (name: string, value: GivenFlag['value']): GivenFlag => ({ flag: name, value });

  it('shows a flag by the mode of its row: a value as text, a switch as true, a list joined', () => {
    const out = run({ flags: [flag('--max-pages', '20'), flag('--dev-server', true), flag('--tag', ['smoke', 'cart']), flag('--viewports', '375,1440')] });

    expect(out.flags).toEqual([
      { name: '--max-pages', value: '20' },
      { name: '--dev-server', value: 'true' },
      { name: '--tag', value: 'smoke, cart' },
      { name: '--viewports', value: '375,1440' },
    ]);
  });

  it('shows an address flag as its origin: --base-url, --crawl and the address of crawl', () => {
    const out = run({
      flags: [
        flag('--base-url', `https://ci:${PLAIN}@preview.example.test/app?token=abc`),
        flag('--crawl', 'https://other.example.test:9000/x?y=1'),
        flag('<url>', 'http://localhost:3000/shop?secret=1'),
      ],
    });

    expect(out.flags).toEqual([
      { name: '--base-url', value: 'https://preview.example.test' },
      { name: '--crawl', value: 'https://other.example.test:9000' },
      { name: '<url>', value: 'http://localhost:3000' },
    ]);
  });

  it('shows --config and --cwd as only that they are set: they are absolute paths with a user name', () => {
    const out = run({ flags: [flag('--config', '/Users/jane/clients/acme/smokejumper.config.yaml'), flag('--cwd', '/Users/jane/clients/acme')] });

    expect(out.flags).toEqual([
      { name: '--config', value: 'set' },
      { name: '--cwd', value: 'set' },
    ]);
  });

  it('shows an address that is not an http(s) URL as only set, never as text', () => {
    const out = run({ flags: [flag('--base-url', `ftp://x:${PLAIN}@host/`), flag('<url>', `not a url ${PLAIN}`)] });

    expect(out.flags).toEqual([
      { name: '--base-url', value: 'set' },
      { name: '<url>', value: 'set' },
    ]);
  });

  it('drops a flag that has no row, so a new option stores nothing until somebody decides it may', () => {
    const out = run({ flags: [flag('--mystery', PLAIN), flag('--max-pages', '5')] });

    expect(out.flags).toEqual([{ name: '--max-pages', value: '5' }]);
  });

  it('replaces a known secret in the text of a flag', () => {
    const out = run({ flags: [flag('--spec', `checkout-${PLAIN}`), flag('--run-id', 'nightly')], secrets: [PLAIN] });

    expect(out.flags).toEqual([
      { name: '--spec', value: 'checkout-REDACTED' },
      { name: '--run-id', value: 'nightly' },
    ]);
  });

  it('keeps in a crawl of another site only the flags marked as behaviour', () => {
    const flags = [flag('--max-pages', '5'), flag('--spec', 'cart'), flag('--cwd', '/Users/jane/acme'), flag('--base-url', 'https://x.example.test'), flag('<url>', 'https://other.example.test/p'), flag('--run-id', 'n')];
    const stored = new Set(FLAG_REFERENCE.filter((row) => row.elsewhere !== 'none').map((row) => row.flag));

    const out = run({ flags, scope: 'elsewhere' });

    expect(out.flags.map((f) => f.name)).toEqual(['--max-pages', '<url>']);
    expect(out.flags.every((f) => stored.has(f.name))).toBe(true);
  });

  it('has a row for every flag it can store, and each value is text', () => {
    const everything = FLAG_REFERENCE.map((row) => flag(row.flag, 'x'));

    const out = run({ flags: everything });

    expect(out.flags.map((f) => f.name)).toEqual(FLAG_REFERENCE.map((row) => row.flag));
    expect(out.flags.every((f) => typeof f.value === 'string')).toBe(true);
  });
});

describe('runConfigOf: the environment', () => {
  it('names the variables of one fixed list that are set, never a value, in the order of the list', () => {
    const env = {
      SMOKEJUMPER_RUN_ID: 'nightly',
      SMOKEJUMPER_HEADERS: `x-bypass: ${PLAIN}`,
      PREVIEW_URL: 'https://preview.example.test',
      SMOKEJUMPER_APP_VERSION: '1.2.3',
      SMOKEJUMPER_API_KEY: PLAIN,
      HOME: '/Users/jane',
      SECRET_OF_THE_COMPANY: PLAIN,
    };

    // the config reads PREVIEW_URL for its address, as the template of init does
    const out = run({ env, config: configOf({ baseURL: 'https://preview.example.test' }) });

    expect(out.env).toEqual(RUN_ENV_NAMES.filter((name) => name in env));
    expect(out.env).toEqual(expect.arrayContaining(['SMOKEJUMPER_HEADERS', 'SMOKEJUMPER_APP_VERSION', 'SMOKEJUMPER_RUN_ID', 'PREVIEW_URL', 'SMOKEJUMPER_API_KEY']));
    expect(JSON.stringify(out.env)).not.toMatch(/HOME|COMPANY|hunter2|jane/);
  });

  describe('lists a name only when the run read it (L7)', () => {
    const PREVIEW = 'https://preview.example.test';

    it('lists PREVIEW_URL when the config address is that address, with or without the slash at its end', () => {
      expect(run({ env: { PREVIEW_URL: PREVIEW }, config: configOf({ baseURL: PREVIEW }) }).env).toEqual(['PREVIEW_URL']);
      expect(run({ env: { PREVIEW_URL: `${PREVIEW}/` }, config: configOf({ baseURL: PREVIEW }) }).env).toEqual(['PREVIEW_URL']);
    });

    it('lists PREVIEW_URL for an address with a path, with or without the slash at its end', () => {
      expect(run({ env: { PREVIEW_URL: 'https://x.example.test/app/' }, config: configOf({ baseURL: 'https://x.example.test/app' }) }).env).toEqual(['PREVIEW_URL']);
      expect(run({ env: { PREVIEW_URL: 'https://x.example.test/app' }, config: configOf({ baseURL: 'https://x.example.test/app/' }) }).env).toEqual(['PREVIEW_URL']);
      expect(run({ env: { PREVIEW_URL: 'https://x.example.test/other/' }, config: configOf({ baseURL: 'https://x.example.test/app' }) }).env).toEqual([]);
    });

    it('does not list PREVIEW_URL when the config has another address, as with a fixed one or a --base-url', () => {
      expect(run({ env: { PREVIEW_URL: PREVIEW } }).env).toEqual([]);
    });

    it('does not list PREVIEW_URL for a crawl of another site or a run with no config file, which did not read the config', () => {
      const same = configOf({ baseURL: PREVIEW });

      expect(run({ env: { PREVIEW_URL: PREVIEW }, config: same, scope: 'elsewhere' }).env).toEqual([]);
      expect(run({ env: { PREVIEW_URL: PREVIEW }, config: same, scope: 'none' }).env).toEqual([]);
    });

    it('lists the key variable the config names, not the default name, when it is set', () => {
      const config = configOf({ model: { apiKeyEnv: 'ANTHROPIC_API_KEY' } });

      expect(run({ config, env: { ANTHROPIC_API_KEY: PLAIN } }).env).toEqual(['ANTHROPIC_API_KEY']);
      expect(run({ config, env: { SMOKEJUMPER_API_KEY: PLAIN } }).env).toEqual([]);
    });

    it('lists the default key variable when the config does not name one', () => {
      expect(run({ env: { SMOKEJUMPER_API_KEY: PLAIN } }).env).toEqual(['SMOKEJUMPER_API_KEY']);
    });

    it('lists no key with --no-model, and none when the command calls no model', () => {
      const env = { SMOKEJUMPER_API_KEY: PLAIN };

      expect(run({ env, flags: [{ flag: '--no-model', value: true }] }).env).toEqual([]);
      expect(runConfigOf({ config: configOf(), scope: 'project', flags: [], env, secrets: [], callsModel: false }).env).toEqual([]);
    });

    it('never lists a name that is not the shape of a variable name, which may be the key itself', () => {
      const config = configOf({ model: { apiKeyEnv: `sk-${PLAIN}!` } });

      expect(run({ config, env: { [`sk-${PLAIN}!`]: PLAIN } }).env).toEqual([]);
    });
  });

  it('does not name a variable that is empty or only blanks', () => {
    expect(run({ env: { SMOKEJUMPER_HEADERS: '', SMOKEJUMPER_RUN_ID: '  \n', SMOKEJUMPER_APP_VERSION: '1.0.0' } }).env).toEqual(['SMOKEJUMPER_APP_VERSION']);
  });

  it('names none when none is set', () => {
    expect(run().env).toEqual([]);
  });
});
