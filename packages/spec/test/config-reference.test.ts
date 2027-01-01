import { describe, expect, it } from 'vitest';
import { CONFIG_CHECK_IDS, CONFIG_REFERENCE, configLeafPaths, NESTED_KEYS, resolveConfig, SECURITY_RULES } from '../src/index';

const resolved = resolveConfig({ baseURL: 'http://x' }, '/r', null) as unknown as Record<string, unknown>;

function valueAt(root: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => (typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[key] : undefined), root);
}

const rowOf = (path: string) => CONFIG_REFERENCE.find((row) => row.path === path);

/** Defaults that `resolveConfig` leaves absent or machine-dependent, with the reason; any other row must equal what it gives. */
const NOT_RESOLVED: Record<string, string> = {
  'http.ignoreHTTPSErrors': 'the schema leaves it absent, and absent means false (a default would reach every browser context)',
};

describe('CONFIG_REFERENCE covers the accepted keys', () => {
  it('has one row for each accepted setting, in file order, and no other row', () => {
    expect(CONFIG_REFERENCE.map((row) => row.path)).toEqual(configLeafPaths());
  });

  it('lists the paths of the key lists: a record is one row, and checks.security.rules has one row per rule', () => {
    const paths = configLeafPaths();
    expect(paths).toContain('http.headers');
    expect(paths).toContain('http.credentials');
    expect(paths).toContain('model.pricing');
    expect(paths).toContain('auth');
    for (const rule of SECURITY_RULES) expect(paths).toContain(`checks.security.rules.${rule}`);
    expect(paths).toContain('checks.security.enabled');
    expect(paths).not.toContain('checks.security');
    expect(paths).not.toContain('checks.security.rules');
    expect(paths).toContain('checks.a11y.gate');
    expect(paths).not.toContain('checks.a11y');
    for (const id of CONFIG_CHECK_IDS) expect(paths).toContain(`checks.${id}.enabled`);
    expect(paths).not.toContain('http.credentials.password');
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('has a row for every value of the resolved default config, so a key that resolveConfig adds cannot go without one', () => {
    const sections = new Set([...Object.keys(NESTED_KEYS), ...CONFIG_CHECK_IDS.map((id) => `checks.${id}`), 'checks.security.rules', 'ci.app']);
    const leaves: string[] = [];
    const walk = (value: unknown, path: string): void => {
      const isSection = path === '' || sections.has(path);
      if (isSection && typeof value === 'object' && value !== null && !Array.isArray(value)) {
        for (const [key, item] of Object.entries(value)) walk(item, path === '' ? key : `${path}.${key}`);
        return;
      }
      leaves.push(path);
    };
    // `screens` is what `viewports` means, not a setting
    const { root: _root, file: _file, warnings: _warnings, screens: _screens, ...config } = resolved;
    walk(config, '');
    expect(leaves.length).toBeGreaterThan(40);
    const withoutRow = leaves.filter((path) => rowOf(path) === undefined);
    expect(withoutRow).toEqual([]);
  });

  it('gives each row its section: the first segment of its path', () => {
    for (const row of CONFIG_REFERENCE) expect(row.section).toBe(row.path.split('.')[0]);
  });

  it('gives each row one line of text of at most 120 characters, and no two rows the same text', () => {
    const docs = CONFIG_REFERENCE.map((row) => row.doc);
    for (const doc of docs) {
      expect(doc.length).toBeGreaterThan(10);
      expect(doc.length).toBeLessThanOrEqual(120);
      expect(doc).not.toContain('\n');
    }
    expect(new Set(docs).size).toBe(docs.length);
  });
});

describe('CONFIG_REFERENCE defaults', () => {
  const withDefault = CONFIG_REFERENCE.filter((row) => !row.noDefault);

  it('has either a default or noDefault on every row, never both', () => {
    for (const row of CONFIG_REFERENCE) {
      const hasDefault = Object.hasOwn(row, 'default');
      expect(hasDefault, row.path).toBe(row.noDefault !== true);
    }
  });

  it.each(withDefault.filter((row) => NOT_RESOLVED[row.path] === undefined).map((row) => [row.path, row.default] as const))(
    '%s default equals what resolveConfig gives',
    (path, expected) => {
      expect(valueAt(resolved, path)).toEqual(expected);
    },
  );

  it('keeps every row that resolveConfig leaves absent on the list with its reason, and the list shrinks when the schema gives it a default', () => {
    for (const path of Object.keys(NOT_RESOLVED)) {
      expect(valueAt(resolved, path), path).toBeUndefined();
      expect(rowOf(path)?.default, path).toBe(false);
    }
  });

  it('marks exactly the settings with no fixed default', () => {
    expect(CONFIG_REFERENCE.filter((row) => row.noDefault === true).map((row) => row.path)).toEqual([
      'baseURL',
      'auth',
      'http.headers',
      'http.credentials',
      'app.version',
      'model.pricing',
      'crawl.auth',
      'checks.outside-links.enabled',
      'concurrency',
      'ci.app.start',
      'ci.app.serve',
      'ci.app.url',
    ]);
  });

  it('gives each of those rows an example, and no other row one', () => {
    for (const row of CONFIG_REFERENCE) expect(row.example !== undefined, row.path).toBe(row.noDefault === true);
  });

  it.each([
    ['baseURL', 'http://localhost:3000'],
    ['auth', { admin: { storageState: 'smokejumper/auth/admin.json', setup: 'smokejumper/auth/admin-setup.mjs', env: ['ADMIN_EMAIL', 'ADMIN_PASSWORD'] } }],
    ['http.headers', { 'x-vercel-protection-bypass': '${PREVIEW_BYPASS}' }],
    ['http.credentials', { username: 'ci', password: '${PREVIEW_PASSWORD}' }],
    ['app.version', '1.4.2'],
    ['model.pricing', { 'my-model': { inputPerMTok: 1, outputPerMTok: 5 } }],
    ['crawl.auth', 'admin'],
    ['checks.outside-links.enabled', true],
    ['concurrency', 4],
    ['ci.app.start', 'npm run preview'],
    ['ci.app.serve', 'dist'],
    ['ci.app.url', 'http://localhost:4321'],
  ] as const)('gives the example of %s as data, a secret in it as ${NAME}', (path, example) => {
    expect(rowOf(path)?.example).toEqual(example);
  });
});

describe('CONFIG_REFERENCE report and elsewhere modes', () => {
  it.each([
    ['baseURL', 'origin', 'none'],
    ['specsDir', 'path', 'none'],
    ['viewports', 'value', 'same'],
    ['exclude', 'value', 'count'],
    ['ignore', 'value', 'none'],
    ['auth', 'names', 'none'],
    ['loginPaths', 'value', 'count'],
    ['http.headers', 'names', 'none'],
    ['http.credentials', 'set', 'none'],
    ['http.ignoreHTTPSErrors', 'value', 'none'],
    ['apiOrigins', 'value', 'none'],
    ['app.version', 'value', 'none'],
    ['model.baseURL', 'origin', 'none'],
    ['model.apiKeyEnv', 'value', 'none'],
    // the keys of the record are model names, free text of the project's own: a report says only that prices are set
    ['model.pricing', 'set', 'none'],
    ['cache.dir', 'path', 'none'],
    ['budget.maxUsdPerRun', 'value', 'same'],
    ['crawl.maxPages', 'value', 'same'],
    ['crawl.exclude', 'value', 'count'],
    ['crawl.auth', 'names', 'none'],
    ['baseline.file', 'path', 'none'],
    ['impact.global', 'value', 'none'],
    ['checks.a11y.gate', 'value', 'same'],
    ['checks.security.enabled', 'value', 'same'],
    ['checks.overflow.enabled', 'value', 'same'],
    ['checks.security.rules.open-cors', 'value', 'same'],
    ['perf.largeJsKb', 'value', 'same'],
    ['perf.longRequests', 'value', 'count'],
    ['runsDir', 'path', 'none'],
    ['concurrency', 'value', 'same'],
  ] as const)('%s is shown as %s and as %s in a crawl of another site', (path, report, elsewhere) => {
    expect({ report: rowOf(path)?.report, elsewhere: rowOf(path)?.elsewhere }).toEqual({ report, elsewhere });
  });

  it('shows a list of path globs in a crawl of another site as a count and no other row so', () => {
    expect(CONFIG_REFERENCE.filter((row) => row.elsewhere === 'count').map((row) => row.path)).toEqual(['exclude', 'loginPaths', 'crawl.exclude', 'crawl.excludeQuery', 'perf.longRequests']);
  });

  it('shows no path, origin or names row in a crawl of another site', () => {
    const leaking = CONFIG_REFERENCE.filter((row) => ['path', 'origin', 'names', 'set'].includes(row.report) && row.elsewhere !== 'none');
    expect(leaking.map((row) => row.path)).toEqual([]);
  });
});
