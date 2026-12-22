import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PageResult } from '@smokejumper/core';
import { ConfigError } from '@smokejumper/spec';
import { launchRunBrowser } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { cdpPortFromEnv, installedLighthouseVersion, lighthouseTargets, loadLighthouse, runLighthouse, summarizeLhr, type LighthouseRun } from '../src/lighthouse';
import { makeTempDir } from '../../../test/helpers/tmp';

describe('cdpPortFromEnv', () => {
  it.each([
    [undefined, null],
    ['', null],
    ['9222', 9222],
    ['1', 1],
    ['65535', 65535],
  ])('cdpPortFromEnv(%j) is %j', (v, port) => expect(cdpPortFromEnv(v)).toBe(port));

  it.each(['0', '65536', '92x2', '-1', '9222.5', ' 9222'])('cdpPortFromEnv(%j) is a config error', (v) =>
    expect(() => cdpPortFromEnv(v)).toThrow('SMOKEJUMPER_BROWSER_CDP_PORT must be a port number from 1 to 65535'),
  );
});

describe('launchRunBrowser with a connected browser', () => {
  // no browser listens on port 1: a connect would fail, so a different error proves the port was read first
  const WS = 'ws://127.0.0.1:1/none';
  const io = (port: string) => fakeIo('/tmp', { SMOKEJUMPER_BROWSER_WS: WS, SMOKEJUMPER_BROWSER_CDP_PORT: port }).io;

  it('throws the config error for a bad SMOKEJUMPER_BROWSER_CDP_PORT before it connects, when Lighthouse is on', async () => {
    await expect(launchRunBrowser(io('99999'), true)).rejects.toThrow('SMOKEJUMPER_BROWSER_CDP_PORT must be a port number from 1 to 65535');
    await expect(launchRunBrowser(io('99999'), true)).rejects.toBeInstanceOf(ConfigError);
  });

  it('ignores SMOKEJUMPER_BROWSER_CDP_PORT when Lighthouse is off, and says it could not start the browser', async () => {
    // control for the row above: the same bad value reaches the connect when no port is wanted
    await expect(launchRunBrowser(io('99999'), false)).rejects.toThrow('could not start the browser');
  });
});

describe('loadLighthouse', () => {
  it('names the install line when the package cannot be imported', async () => {
    await expect(loadLighthouse(() => Promise.reject(new Error("Cannot find package 'lighthouse'")))).rejects.toThrow(
      '--lighthouse needs the lighthouse package, which is not installed. Install it with: npm i -D lighthouse@13.8.0',
    );
  });

  it('says why when the package is there but fails to load, after the install line', async () => {
    await expect(loadLighthouse(() => Promise.reject(new SyntaxError('Unexpected token\nat file')))).rejects.toThrow(
      'npm i -D lighthouse@13.8.0 (the import failed: Unexpected token)',
    );
    // a missing package gets the install line alone
    const missing = await loadLighthouse(() => Promise.reject(new Error("Cannot find package 'lighthouse' imported from x"))).catch((e: Error) => e.message);
    expect(missing).toBe('--lighthouse needs the lighthouse package, which is not installed. Install it with: npm i -D lighthouse@13.8.0');
  });

  it.each(['12.0.0', '13.7.9', '14.0.0', '13.8.0-beta.1'])('refuses Lighthouse %s by name before it loads it', async (version) => {
    let loaded = false;
    const importer = () => {
      loaded = true;
      return Promise.resolve({ default: () => Promise.resolve({ lhr: {} }) });
    };
    await expect(loadLighthouse(importer, () => version)).rejects.toThrow(
      `--lighthouse needs Lighthouse 13.8.0 or a later 13.x, and ${version} is installed. Install it with: npm i -D lighthouse@13.8.0`,
    );
    expect(loaded).toBe(false);
  });

  it.each(['13.8.0', '13.8.1', '13.10.0', null])('loads Lighthouse %s (null: the version cannot be read)', async (version) => {
    await expect(loadLighthouse(() => Promise.resolve({ default: () => Promise.resolve({ lhr: {} }) }), () => version)).resolves.toBeTypeOf('function');
  });

  it('reads the version of the installed package when none is given', () => {
    expect(installedLighthouseVersion()).toBe('13.8.0');
  });

  it('names the install line when the module has no default function', async () => {
    await expect(loadLighthouse(() => Promise.resolve({ default: 'not a function' }))).rejects.toThrow('npm i -D lighthouse@13.8.0');
  });

  it('runs the default export with the url, the flags and no config for mobile', async () => {
    const calls: unknown[][] = [];
    const lighthouse = (...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve({ lhr: { requestedUrl: 'u' } });
    };
    const run = await loadLighthouse(() => Promise.resolve({ default: lighthouse }));
    const lhr = await run('http://localhost:1/a', { port: 9222, formFactor: 'mobile' });
    expect(lhr).toEqual({ requestedUrl: 'u' });
    expect(calls).toEqual([
      ['http://localhost:1/a', { port: 9222, output: 'json', logLevel: 'error', onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'] }, undefined],
    ]);
  });
});

describe('loadLighthouse for desktop', () => {
  it("passes Lighthouse's own desktop config as the config", async () => {
    const calls: unknown[][] = [];
    const lighthouse = (...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve({ lhr: {} });
    };
    const run = await loadLighthouse(() => Promise.resolve({ default: lighthouse }));
    await run('http://localhost:1/a', { port: 9222, formFactor: 'desktop' });
    const desktop = ((await import('lighthouse/core/config/desktop-config.js')) as { default: unknown }).default;
    expect(desktop).toBeTypeOf('object');
    expect(calls[0]?.[2]).toBe(desktop);
    expect(calls[0]?.[1]).toEqual({ port: 9222, output: 'json', logLevel: 'error', onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'] });
  });
});

describe('summarizeLhr', () => {
  const audit = (id: string, ms: number) => [id, { id, title: `T ${id}`, details: { overallSavingsMs: ms } }];

  it('maps the four scores and keeps the five largest savings, largest first and by id on a tie', () => {
    const lhr = {
      categories: { performance: { score: 0.61 }, accessibility: { score: 1 }, 'best-practices': { score: null }, seo: { score: 0.9 } },
      audits: Object.fromEntries([
        audit('a', 100),
        audit('b', 900.4),
        audit('c', 0),
        audit('d', 300),
        audit('e', 300),
        audit('f', 50),
        audit('g', 20),
        ['h', { id: 'h', title: 'T h', metricSavings: { LCP: 450, FCP: 200 } }],
      ]),
    };
    expect(summarizeLhr(lhr, 'lighthouse/index@375.json', 'mobile')).toEqual({
      formFactor: 'mobile',
      report: 'lighthouse/index@375.json',
      scores: { performance: 0.61, accessibility: 1, bestPractices: null, seo: 0.9 },
      opportunities: [
        { id: 'b', title: 'T b', savingsMs: 900 },
        { id: 'h', title: 'T h', savingsMs: 450 },
        { id: 'd', title: 'T d', savingsMs: 300 },
        { id: 'e', title: 'T e', savingsMs: 300 },
        { id: 'a', title: 'T a', savingsMs: 100 },
      ],
    });
  });

  it('takes the largest of LCP, FCP and TBT metric savings when an audit has no overallSavingsMs', () => {
    const lhr = {
      audits: {
        x: { id: 'x', title: 'X', metricSavings: { LCP: 100, FCP: 300, TBT: 200, CLS: 0.5 } },
        y: { id: 'y', title: 'Y', metricSavings: { TBT: 250 } },
        z: { id: 'z', title: 'Z', metricSavings: { CLS: 0.5 } },
      },
    };
    expect(summarizeLhr(lhr, 'r.json', 'desktop').opportunities).toEqual([
      { id: 'x', title: 'X', savingsMs: 300 },
      { id: 'y', title: 'Y', savingsMs: 250 },
    ]);
  });

  it('prefers details.overallSavingsMs over metricSavings and drops a saving that rounds to zero', () => {
    const lhr = {
      audits: {
        p: { id: 'p', title: 'P', details: { overallSavingsMs: 120 }, metricSavings: { LCP: 900 } },
        q: { id: 'q', title: 'Q', details: { overallSavingsMs: 0.4 } },
      },
    };
    expect(summarizeLhr(lhr, 'r.json', 'mobile').opportunities).toEqual([{ id: 'p', title: 'P', savingsMs: 120 }]);
  });

  it('gives four nulls and no opportunities for an LHR with no categories and no audits', () => {
    expect(summarizeLhr({}, 'r.json', 'desktop')).toEqual({
      formFactor: 'desktop',
      report: 'r.json',
      scores: { performance: null, accessibility: null, bestPractices: null, seo: null },
      opportunities: [],
    });
  });

  it('gives null for a score that is not a number', () => {
    const lhr = { categories: { performance: { score: '0.5' }, accessibility: {}, seo: { score: 0 } } };
    expect(summarizeLhr(lhr, 'r.json', 'mobile').scores).toEqual({ performance: null, accessibility: null, bestPractices: null, seo: 0 });
  });
});

describe('lighthouseTargets', () => {
  const entry = (route: string, url: string, viewport: number, over: Partial<PageResult> = {}): PageResult => ({
    route,
    url,
    viewport,
    kind: 'page',
    status: 200,
    durationMs: 1,
    metrics: {},
    requestLog: `requests/${route.slice(1)}@${viewport}.json`,
    ...over,
  });
  const pages: PageResult[] = [
    entry('/a', 'http://x.test/a', 1440, { specId: 'spec-a' }),
    entry('/a', 'http://x.test/a', 375, { specId: 'spec-a' }),
    entry('/b', 'http://x.test/b', 375, { skipped: 'time', status: null }),
    entry('/c', 'http://x.test/c', 375, { status: null }),
    entry('/a', 'http://x.test/a', 375, { kind: 'flows', requestLog: 'requests/a@375-flows.json' }),
    entry('/d', 'http://x.test/d', 768),
    entry('/a', 'http://x.test/a?v=2', 768, { route: '/a', requestLog: 'requests/a@768-1f3a9c.json' }),
  ];

  it('gives one target per URL, on the narrowest page entry for mobile, in report order', () => {
    expect(lighthouseTargets(pages, 'mobile')).toEqual([
      { url: 'http://x.test/a', route: '/a', key: 'a@375', specId: 'spec-a' },
      { url: 'http://x.test/d', route: '/d', key: 'd@768' },
      { url: 'http://x.test/a?v=2', route: '/a', key: 'a@768-1f3a9c' },
    ]);
  });

  it('gives the widest page entry of each URL for desktop', () => {
    expect(lighthouseTargets(pages, 'desktop').map((t) => t.key)).toEqual(['a@1440', 'd@768', 'a@768-1f3a9c']);
  });

  it('gives no target for a page with no request log, and none for no pages', () => {
    const { requestLog: _dropped, ...noLog } = entry('/a', 'http://x.test/a', 375);
    expect(lighthouseTargets([noLog], 'mobile')).toEqual([]);
    expect(lighthouseTargets([], 'mobile')).toEqual([]);
  });
});

describe('runLighthouse', () => {
  afterEach(() => vi.useRealTimers());

  const lhr = (url: string, extra: object = {}) => ({
    requestedUrl: url,
    categories: { performance: { score: 0.5 }, accessibility: { score: 1 }, 'best-practices': { score: 1 }, seo: { score: 1 } },
    audits: {},
    ...extra,
  });
  const targets = [
    { url: 'http://x.test/a', route: '/a', key: 'a@375' },
    { url: 'http://x.test/b', route: '/b', key: 'b@375' },
  ];
  const base = async (over: object = {}) => ({
    port: 9222,
    targets,
    formFactor: 'mobile' as const,
    runDir: await makeTempDir('sj-lh-'),
    deadline: Date.now() + 3_600_000,
    isSignedIn: () => false,
    ...over,
  });

  it('writes lighthouse/<key>.json with every URL in it redacted, and returns its summary', async () => {
    const input = await base({
      run: (url: string) => Promise.resolve(lhr(url, { finalDisplayedUrl: `${url}?token=abc123`, audits: { 'network-requests': { details: { items: [{ url: 'http://x.test/app.js?token=abc123&v=1' }] } } } })),
    });
    const out = await runLighthouse(input as never);
    const text = await readFile(join(input.runDir, 'lighthouse', 'a@375.json'), 'utf8');
    expect(text).not.toContain('abc123');
    expect(text).toContain('/a?token=REDACTED');
    expect(text).toContain('/app.js?token=REDACTED&v=1');
    expect(out.warnings).toEqual([]);
    expect([...out.byKey.keys()]).toEqual(['a@375', 'b@375']);
    expect(out.byKey.get('a@375')).toEqual({
      formFactor: 'mobile',
      report: 'lighthouse/a@375.json',
      scores: { performance: 0.5, accessibility: 1, bestPractices: 1, seo: 1 },
      opportunities: [],
    });
  });

  it('passes the port and form factor to every run, one route at a time', async () => {
    const seen: string[] = [];
    let running = 0;
    let overlap = false;
    const run: LighthouseRun = async (url, opts) => {
      running += 1;
      overlap ||= running > 1;
      await Promise.resolve();
      seen.push(`${url} ${opts.port} ${opts.formFactor}`);
      running -= 1;
      return lhr(url);
    };
    await runLighthouse((await base({ run, formFactor: 'desktop', port: 4321 })) as never);
    expect(seen).toEqual(['http://x.test/a 4321 desktop', 'http://x.test/b 4321 desktop']);
    expect(overlap).toBe(false);
  });

  it('warns with the first line of the error of a route that throws, and still runs the next route', async () => {
    const run: LighthouseRun = (url) => (url.endsWith('/a') ? Promise.reject(new Error('Chrome crashed\nsecond line with a long stack')) : Promise.resolve(lhr(url)));
    const input = await base({ run });
    const out = await runLighthouse(input as never);
    expect(out.warnings).toEqual(['lighthouse: /a: Chrome crashed']);
    expect([...out.byKey.keys()]).toEqual(['b@375']);
    await expect(stat(join(input.runDir, 'lighthouse', 'a@375.json'))).rejects.toThrow('ENOENT');
  });

  it('redacts a URL in the error line of a route', async () => {
    const run: LighthouseRun = () => Promise.reject(new Error('Navigation to http://x.test/a?token=abc123 timed out'));
    const out = await runLighthouse((await base({ run, targets: [targets[0]] })) as never);
    expect(out.warnings).toEqual(['lighthouse: /a: Navigation to http://x.test/a?token=REDACTED timed out']);
  });

  it('skips the routes left once the deadline has passed and counts them, at the deadline and after it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T00:00:00Z'));
    const now = Date.now();
    const ran: string[] = [];
    const run: LighthouseRun = (url) => {
      ran.push(url);
      // the first route takes the whole budget
      vi.setSystemTime(now + 1000);
      return Promise.resolve(lhr(url));
    };
    const three = [...targets, { url: 'http://x.test/c', route: '/c', key: 'c@375' }];
    const out = await runLighthouse((await base({ run, targets: three, deadline: now + 1000 })) as never);
    expect(ran).toEqual(['http://x.test/a']);
    expect(out.warnings).toEqual(['lighthouse: skipped 2 route(s): the time budget ran out']);
    expect([...out.byKey.keys()]).toEqual(['a@375']);
    // the instant before the deadline still runs
    ran.length = 0;
    vi.setSystemTime(now);
    const control = await runLighthouse((await base({ run: (url: string) => (ran.push(url), Promise.resolve(lhr(url))), targets, deadline: now + 1 })) as never);
    expect(ran).toEqual(['http://x.test/a', 'http://x.test/b']);
    expect(control.warnings).toEqual([]);
  });

  // D304: Lighthouse loads a page in the browser's default context, which no destructive-path guard covers, so a route
  // that a spec signs in is not measured: its own requests could sign the account out
  it('skips a route whose spec signs in, without running it, and runs the others', async () => {
    const ran: string[] = [];
    const run: LighthouseRun = (url) => (ran.push(url), Promise.resolve(lhr(url)));
    const input = await base({
      run,
      targets: [{ ...targets[0], specId: 'signed-in' }, targets[1]],
      isSignedIn: (id: string | undefined) => id === 'signed-in',
    });
    const out = await runLighthouse(input as never);
    expect(out.warnings).toEqual([
      'lighthouse: skipped /a: its page is signed in, and the requests of a Lighthouse run cannot be kept from a logout or delete path',
    ]);
    expect(ran).toEqual(['http://x.test/b']);
    expect([...out.byKey.keys()]).toEqual(['b@375']);
  });

  it('names a skipped route with a secret in it redacted', async () => {
    const input = await base({
      run: (url: string) => Promise.resolve(lhr(url)),
      targets: [{ url: 'http://x.test/a', route: '/a?token=abc123', key: 'a@375', specId: 's' }],
      isSignedIn: () => true,
    });
    const out = await runLighthouse(input as never);
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toContain('/a?token=REDACTED');
    expect(out.warnings[0]).not.toContain('abc123');
  });

  it('asks isSignedIn with the spec id of the route, and with undefined for a route that has no spec', async () => {
    const asked: Array<string | undefined> = [];
    const out = await runLighthouse(
      (await base({
        run: (url: string) => Promise.resolve(lhr(url)),
        targets: [targets[0], { ...targets[1], specId: 'b-spec' }],
        isSignedIn: (id: string | undefined) => (asked.push(id), false),
      })) as never,
    );
    expect(asked).toEqual([undefined, 'b-spec']);
    expect([...out.byKey.keys()]).toEqual(['a@375', 'b@375']);
  });

  it('gives an empty result for no targets', async () => {
    const out = await runLighthouse((await base({ run: () => Promise.reject(new Error('must not run')), targets: [] })) as never);
    expect(out).toEqual({ byKey: new Map(), warnings: [] });
  });
});
