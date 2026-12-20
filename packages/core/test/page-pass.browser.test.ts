import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import {
  captureAriaSnapshot,
  DEFAULT_EXCLUDES,
  runPagePass,
  type CheckContext,
  type CheckPlugin,
  type LinkStatusCache,
  type PagePassInput,
  type RawFinding,
} from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

const pagesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');
const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };

function stubCheck(opts: {
  id?: CheckPlugin['id'];
  findings?: RawFinding[];
  calls?: string[];
  contexts?: CheckContext[];
}): CheckPlugin {
  return {
    id: opts.id ?? 'overflow',
    listener: false,
    create(ctx) {
      opts.contexts?.push(ctx);
      return {
        async setup() {
          opts.calls?.push('setup');
        },
        async collect() {
          opts.calls?.push('collect');
        },
        async evaluate() {
          opts.calls?.push('evaluate');
          return opts.findings ?? [];
        },
        metrics: () => ({ stub: 1 }),
      };
    },
  };
}

describe('runPagePass', () => {
  let browser: Browser;
  let server: TestServer;
  let runDir: string;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      dir: pagesDir,
      routes: {
        '/api/tick': respond.json(200, { ok: true }),
        '/api/busy-tick': respond.json(200, { ok: true }),
        // a page that polls every 200 ms for 6500 ms and then goes quiet
        '/busy-6500': respond.html(
          '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Busy</title></head>' +
            '<body><main><h1>Busy for a while</h1></main>' +
            "<script>const t = setInterval(() => fetch('/api/busy-tick').catch(() => {}), 200); setTimeout(() => clearInterval(t), 6500);</script>" +
            '</body></html>',
        ),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  const input = async (over: Partial<PagePassInput> & { checks: CheckPlugin[] }): Promise<PagePassInput> => {
    runDir = await makeTempDir('sj-pass-');
    return {
      browser,
      route: '/basic',
      url: `${server.url}/basic.html`,
      width: 1440,
      devServer: false,
      links,
      excludes: [],
      runDir,
      key: 'basic@1440',
      onContext: blockNonLoopback,
      timeouts: { networkIdleMs: 1500, settleMs: 50 },
      ...over,
    };
  };

  it('runs setup, collect, evaluate in order and returns the page result', async () => {
    const calls: string[] = [];
    const r = await runPagePass(await input({ checks: [stubCheck({ calls })] }));
    expect(calls).toEqual(['setup', 'collect', 'evaluate']);
    expect(r.page).toMatchObject({
      route: '/basic',
      viewport: 1440,
      kind: 'page',
      status: 200,
      metrics: { stub: 1 },
      screenshot: 'screenshots/basic@1440.png',
      requestLog: 'requests/basic@1440.json',
    });
    expect(r.page.trace).toBeUndefined();
    expect(r.warnings).toEqual([]);
  });

  it('appends check warnings to the pass warnings', async () => {
    const check: CheckPlugin = {
      id: 'overflow',
      listener: false,
      create: () => ({
        async setup() {},
        async collect() {},
        async evaluate() {
          return [];
        },
        warnings: () => ['overflow examined 5000 of 9999 elements'],
      }),
    };
    const r = await runPagePass(await input({ checks: [check] }));
    expect(r.warnings).toEqual(['overflow examined 5000 of 9999 elements']);
  });

  it('writes evidence for a finding and keeps the trace', async () => {
    const finding: RawFinding = {
      checkId: 'overflow',
      severity: 'high',
      gating: true,
      message: 'm',
      target: 'clip:#target',
      selector: '#target',
    };
    const r = await runPagePass(await input({ checks: [stubCheck({ findings: [finding] })] }));
    expect(r.findings).toHaveLength(1);
    const f = r.findings[0]!;
    expect(f).toMatchObject({ route: '/basic', viewport: 1440, checkId: 'overflow' });
    expect(f.evidence.screenshot).toMatch(/^screenshots\/[0-9a-f]{12}@1440\.png$/);
    expect(f.evidence.requestLog).toBe('requests/basic@1440.json');
    expect(f.evidence.trace).toBe('traces/basic@1440.zip');
    for (const rel of [f.evidence.screenshot!, 'screenshots/basic@1440.png', 'requests/basic@1440.json', 'traces/basic@1440.zip']) {
      expect(existsSync(join(runDir, rel)), rel).toBe(true);
    }
    const log = JSON.parse(readFileSync(join(runDir, 'requests/basic@1440.json'), 'utf8')) as Array<{ url: string; status: number; phase: string }>;
    expect(log[0]).toMatchObject({ url: `${server.url}/basic.html`, status: 200, phase: 'load' });
  });

  it('keeps no trace when the only finding is suppressed', async () => {
    const finding: RawFinding = {
      checkId: 'overflow',
      severity: 'high',
      gating: false,
      message: 'm',
      target: 'clip:#target',
      suppressedBy: { pattern: '#target' },
    };
    const r = await runPagePass(await input({ checks: [stubCheck({ findings: [finding] })] }));
    expect(r.findings).toHaveLength(1);
    expect(r.page.trace).toBeUndefined();
    expect(existsSync(join(runDir, 'traces/basic@1440.zip'))).toBe(false);
  });

  // A trace holds headers, cookies and page content unmasked, and most sites lack some header
  describe('a security finding', () => {
    const advisory: RawFinding = { checkId: 'security', severity: 'low', gating: false, message: 'm', target: 'missing-headers referrer-policy' };
    const other: RawFinding = { checkId: 'overflow', severity: 'medium', gating: false, message: 'm', target: 'clip:#target' };

    it('alone keeps no trace', async () => {
      const r = await runPagePass(await input({ checks: [stubCheck({ id: 'security', findings: [advisory] })] }));
      expect(r.findings.map((f) => [f.checkId, f.evidence.trace])).toEqual([['security', undefined]]);
      expect(r.page.trace).toBeUndefined();
      expect(existsSync(join(runDir, 'traces/basic@1440.zip'))).toBe(false);
    });

    it('beside a finding of another check leaves the trace to that one', async () => {
      const checks = [stubCheck({ id: 'security', findings: [advisory] }), stubCheck({ findings: [other] })];
      const r = await runPagePass(await input({ checks }));
      expect(r.page.trace).toBe('traces/basic@1440.zip');
      expect(existsSync(join(runDir, 'traces/basic@1440.zip'))).toBe(true);
    });
  });

  it('continues past a page that never goes network-idle, with a warning', async () => {
    const started = Date.now();
    const r = await runPagePass(
      await input({ url: `${server.url}/never-idle.html`, checks: [stubCheck({})] }),
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r.page.status).toBe(200);
    expect(r.warnings).toEqual([`${server.url}/never-idle.html was still loading after 1.5 s; it was measured while busy`]);
  });

  // reason for the duration: the page is busy for 6.5 s on purpose, between the old 5 s wait and the new 10 s wait
  it('a page that goes quiet after 6.5 s is waited for, with the default idle wait', async () => {
    server.requests.length = 0;
    // no networkIdleMs: the default wait applies
    const r = await runPagePass(
      await input({ url: `${server.url}/busy-6500`, checks: [stubCheck({})], timeouts: { settleMs: 50 } }),
    );
    expect(r.warnings.filter((w) => /idle|still loading/.test(w))).toEqual([]);
    // positive control: the page really polled for about 6.5 s
    const ticksSeen = server.requests.filter((q) => q.url === '/api/busy-tick').length;
    expect(ticksSeen).toBeGreaterThanOrEqual(25);
  });

  it('applies the storageState cookie to the page', async () => {
    const dir = await makeTempDir('sj-auth-');
    const state = join(dir, 'user.json');
    await writeFile(
      state,
      JSON.stringify({
        cookies: [
          { name: 'session', value: 'test-user', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' },
        ],
        origins: [],
      }),
    );
    server.requests.length = 0;
    await runPagePass(await input({ storageState: state, checks: [stubCheck({})] }));
    expect(server.requests.find((q) => q.url === '/basic.html')?.headers.cookie).toContain('session=test-user');
  });

  it('gives each check its own suppressions and merged excludes', async () => {
    const contexts: CheckContext[] = [];
    await runPagePass(
      await input({
        checks: [stubCheck({ id: 'overflow', contexts }), stubCheck({ id: 'duplicate-requests', contexts }), stubCheck({ id: 'vitals', contexts })],
        checksConfig: {
          overflow: { ignore: [{ pattern: '.x', reason: 'r' }] },
          'duplicate-requests': { allow: [{ pattern: 'GET /api/cart/poll' }] },
        },
        excludes: ['**/private*'],
      }),
    );
    expect(contexts.map((c) => c.suppressions)).toEqual([
      [{ pattern: '.x', reason: 'r' }],
      [{ pattern: 'GET /api/cart/poll' }],
      [],
    ]);
    expect(contexts[0]).toMatchObject({ route: '/basic', origin: server.url, devServer: false });
    expect(contexts[0]!.viewport).toEqual({ width: 1440, height: 900, isMobile: false });
    expect(contexts[0]!.phase()).toBe('load');
    expect(contexts[0]!.excludes).toEqual([...DEFAULT_EXCLUDES, '**/private*']);
  });

  it('collects same-origin links without hashes, duplicates, mailto or excluded paths', async () => {
    const r = await runPagePass(await input({ url: `${server.url}/links.html`, checks: [] }));
    expect(r.links.sort()).toEqual([`${server.url}/a`, `${server.url}/b`, `${server.url}/c?x=1`].sort());
  });

  it('aborts non-loopback requests through onContext and records the failure', async () => {
    const r = await runPagePass(await input({ url: `${server.url}/external.html`, checks: [] }));
    const log = JSON.parse(readFileSync(join(runDir, r.page.requestLog!), 'utf8')) as Array<{ url: string; failure?: string }>;
    const ext = log.find((e) => e.url.startsWith('https://example.com'));
    expect(ext?.failure).toBeTruthy();
  });

  describe('the request log redacts secrets in query strings', () => {
    const fetches = [
      '/api/tick?token=s3cr3t-token&page=2',
      '/api/tick?api_key=k-123&Signature=sig-456&q=hello%20world',
      '/api/tick?code=oauth-code&state=abc&sessionId=sess-789&PASSWORD=hunter2&auth=bearer-1&secret=shh',
      '/api/tick?to%6Ben=encoded-key-value&flag&token=a&token=b',
    ];
    const secrets = ['s3cr3t-token', 'k-123', 'sig-456', 'oauth-code', 'sess-789', 'hunter2', 'bearer-1', 'shh', 'encoded-key-value'];

    async function loggedUrls(): Promise<string[]> {
      const own = await startServer({
        routes: {
          '/api/tick': respond.json(200, { ok: true }),
          '/p': respond.html(`<!doctype html><title>p</title><script>${fetches.map((u) => `fetch(${JSON.stringify(u)});`).join('')}</script>`),
        },
      });
      try {
        const r = await runPagePass(await input({ url: `${own.url}/p?access_token=nav-secret&view=full`, checks: [] }));
        const log = JSON.parse(readFileSync(join(runDir, r.page.requestLog!), 'utf8')) as Array<{ url: string }>;
        return log.map((e) => e.url.replace(own.url, ''));
      } finally {
        await own.close();
      }
    }

    it('replaces the value of a sensitive key and keeps every other value, in the request log file', async () => {
      const urls = await loggedUrls();
      expect(urls).toEqual(
        expect.arrayContaining([
          '/p?access_token=REDACTED&view=full',
          '/api/tick?token=REDACTED&page=2',
          '/api/tick?api_key=REDACTED&Signature=REDACTED&q=hello%20world',
          '/api/tick?code=REDACTED&state=abc&sessionId=REDACTED&PASSWORD=REDACTED&auth=REDACTED&secret=REDACTED',
          '/api/tick?to%6Ben=REDACTED&flag&token=REDACTED&token=REDACTED',
        ]),
      );
    });

    it('leaves none of the secret values anywhere in the log', async () => {
      const text = (await loggedUrls()).join('\n');
      for (const secret of [...secrets, 'nav-secret']) expect(text).not.toContain(secret);
    });
  });

  it('captures a truncated aria snapshot', async () => {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`${server.url}/links.html`);
    const full = await captureAriaSnapshot(p);
    expect(full).toContain('heading "Links"');
    const cut = await captureAriaSnapshot(p, 20);
    expect(cut.endsWith('\n[truncated]')).toBe(true);
    expect(cut.length).toBe(20 + '\n[truncated]'.length);
    await ctx.close();
  });

  describe('page text snapshot (D232)', () => {
    const SNAPSHOT_CAP = 50_000;
    const html = (body: string): string => `<!doctype html><html lang="en"><title>t</title><body>${body}</body></html>`;

    async function passOver(body: string, over: Partial<PagePassInput> = {}) {
      const own = await startServer({ routes: { '/page': respond.html(html(body)) } });
      try {
        const r = await runPagePass(await input({ url: `${own.url}/page`, route: '/page', key: 'page@1440', checks: [], ...over }));
        return { r, dir: runDir };
      } finally {
        await own.close();
      }
    }

    it('saves the heading text to snapshots/<key>.yml and points the page result at it', async () => {
      const { r, dir } = await passOver('<main><h1>Hello</h1></main>');
      expect(r.page.snapshot).toBe('snapshots/page@1440.yml');
      expect(readFileSync(join(dir, 'snapshots/page@1440.yml'), 'utf8')).toContain('heading "Hello"');
      expect(r.warnings).toEqual([]);
    });

    it('redacts a credential in a link target the way findings are redacted', async () => {
      const { r, dir } = await passOver('<main><h1>Hello</h1><a href="/a?token=abc&view=full">go</a></main>');
      const text = readFileSync(join(dir, r.page.snapshot as string), 'utf8');
      expect(text).toContain('/a?token=REDACTED&view=full');
      expect(text).not.toContain('abc');
    });

    it('cuts a 60,000 character page at 50,000 characters plus a marker and does not mark the page incomplete', async () => {
      const { r, dir } = await passOver(`<main><p>${'word '.repeat(12_000)}</p></main>`);
      const text = readFileSync(join(dir, r.page.snapshot as string), 'utf8');
      expect(text.length).toBe(SNAPSHOT_CAP + '\n[truncated]'.length);
      expect(text.endsWith('\n[truncated]')).toBe(true);
      expect(r.page.incomplete).toBeUndefined();
      expect(r.warnings).toEqual([]);
    });

    it('redacts a user-info password that the 50,000 character cut would otherwise split before its "@"', async () => {
      const url = 'https://ci:hunter2secret@host.example/x';
      const prefix = 'https://ci:hunter2se'; // the cut falls after this, before the "@"
      // Where the URL starts in the snapshot depends on Playwright's format, so measure it: the same markup with a one-word run.
      const probe = await startServer({ routes: { '/page': respond.html(html(`<main><p>a ${url}</p></main>`)) } });
      const ctx = await browser.newContext();
      let urlOffsetWithOneCharRun: number;
      try {
        const p = await ctx.newPage();
        await p.goto(`${probe.url}/page`);
        urlOffsetWithOneCharRun = (await captureAriaSnapshot(p, Infinity)).indexOf(url);
      } finally {
        await ctx.close();
        await probe.close();
      }
      expect(urlOffsetWithOneCharRun).toBeGreaterThan(0);
      const runLength = SNAPSHOT_CAP - prefix.length - urlOffsetWithOneCharRun + 1;
      const { r, dir } = await passOver(`<main><p>${'a'.repeat(runLength)} ${url}</p></main>`);
      const text = readFileSync(join(dir, r.page.snapshot as string), 'utf8');
      // booleans, not toContain: a failure would otherwise print the 50 KB file
      expect(text.includes('hunter2'), 'password in the file').toBe(false);
      expect(text.includes('ci:'), 'user name in the file').toBe(false);
      expect(text.includes('https://REDACTED@'), 'positive control: the URL is in the file, redacted whole').toBe(true);
      expect(text.endsWith('\n[truncated]')).toBe(true);
      expect(text.length).toBeLessThanOrEqual(SNAPSHOT_CAP + '\n[truncated]'.length);
    });

    it('saves no snapshot of a page that was redirected to another origin', async () => {
      const foreign = await startServer({ routes: { '/landing': respond.html(html('<main><h1>Foreign</h1></main>')) } });
      const sender = await startServer({ routes: { '/page': (req, res) => respond.redirect(`${foreign.url}/landing`)(req, res) } });
      try {
        const r = await runPagePass(await input({ url: `${sender.url}/page`, route: '/page', key: 'page@1440', checks: [] }));
        expect(r.findings.map((f) => f.checkId)).toEqual(['page']); // positive control: the landing was seen
        expect(r.page.snapshot).toBeUndefined();
        expect(existsSync(join(runDir, 'snapshots/page@1440.yml'))).toBe(false);
      } finally {
        await sender.close();
        await foreign.close();
      }
    });

    it('bounds the capture of the page text at 10 s: the page pass hands ariaSnapshot { timeout: 10000 }', async () => {
      // the argument is what Playwright acts on, so it is recorded at that boundary while the real snapshot still runs
      const calls: unknown[][] = [];
      const recordBodySnapshot = async (context: BrowserContext): Promise<void> => {
        await blockNonLoopback(context);
        const open = context.newPage.bind(context);
        context.newPage = async () => {
          const p = await open();
          const locator = p.locator.bind(p);
          p.locator = ((selector: string, options?: Parameters<Page['locator']>[1]) => {
            const real = locator(selector, options);
            if (selector !== 'body') return real;
            return new Proxy(real, {
              get: (target, prop) => {
                const value = Reflect.get(target, prop, target);
                if (prop !== 'ariaSnapshot') return value;
                return (...args: unknown[]) => {
                  calls.push(args);
                  return (value as (...a: unknown[]) => Promise<string>).apply(target, args);
                };
              },
            });
          }) as Page['locator'];
          return p;
        };
      };
      const { r, dir } = await passOver('<main><h1>Hello</h1></main>', { onContext: recordBodySnapshot });
      expect(calls).toEqual([[{ timeout: 10_000 }]]);
      // positive control: the recorded call is the one that saved the text
      expect(readFileSync(join(dir, r.page.snapshot as string), 'utf8')).toContain('heading "Hello"');
    });

    it('warns "snapshot failed: <first line>", sets no snapshot field and finishes the pass when the capture times out', async () => {
      // the locator is Playwright's, so the failure is injected at that boundary: only `body`'s aria snapshot rejects
      const failBodySnapshot = async (context: BrowserContext): Promise<void> => {
        await blockNonLoopback(context);
        const open = context.newPage.bind(context);
        context.newPage = async () => {
          const p = await open();
          const locator = p.locator.bind(p);
          p.locator = ((selector: string, options?: Parameters<Page['locator']>[1]) => {
            const real = locator(selector, options);
            if (selector !== 'body') return real;
            return new Proxy(real, {
              get: (target, prop) =>
                prop === 'ariaSnapshot'
                  ? async () => {
                      throw new Error('locator.ariaSnapshot: Timeout 10000ms exceeded.\nCall log:\n  - waiting for locator');
                    }
                  : Reflect.get(target, prop, target),
            });
          }) as Page['locator'];
          return p;
        };
      };
      const { r, dir } = await passOver('<main><h1>Hello</h1></main>', { onContext: failBodySnapshot });
      expect(r.warnings).toEqual(['snapshot failed: locator.ariaSnapshot: Timeout 10000ms exceeded.']);
      expect(r.page.snapshot).toBeUndefined();
      expect(existsSync(join(dir, 'snapshots/page@1440.yml'))).toBe(false);
      expect(r.page).toMatchObject({ status: 200, screenshot: 'screenshots/page@1440.png' });
      expect(r.page.incomplete).toBeUndefined();
    });
  });

  it('uses a phone viewport below 768 px', async () => {
    const contexts: CheckContext[] = [];
    await runPagePass(await input({ width: 375, key: 'basic@375', checks: [stubCheck({ contexts })] }));
    expect(contexts[0]!.viewport).toEqual({ width: 375, height: 812, isMobile: true });
  });

  it('reports a failed navigation as a warning with a null status', async () => {
    const dead = await startServer();
    const url = `${dead.url}/x`;
    await dead.close();
    const calls: string[] = [];
    const r = await runPagePass(await input({ url, checks: [stubCheck({ calls })] }));
    expect(r.page.status).toBeNull();
    expect(r.warnings.join(' ')).toMatch(/navigation failed/);
    // D139: a page that never loaded gets no collect, and evaluate still runs (setup ran for both attempts)
    expect(calls).toEqual(['setup', 'setup', 'evaluate']);
  });

  it('a navigation timeout yields one gating page finding after one retry', async () => {
    // A handler that never answers: the document request stays open until the navigation times out.
    const hung = await startServer({ routes: { '/hang': () => {} } });
    try {
      const calls: string[] = [];
      const r = await runPagePass(
        await input({
          route: '/hang',
          url: `${hung.url}/hang`,
          key: 'hang@1440',
          checks: [stubCheck({ calls })],
          timeouts: { navigationMs: 1000, networkIdleMs: 1500, settleMs: 50 },
        }),
      );
      expect(hung.requests.filter((q) => q.url === '/hang')).toHaveLength(2);
      // D139: collect is skipped on a page that never loaded and evaluate still runs, once
      expect(calls).toEqual(['setup', 'setup', 'evaluate']);
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({
        checkId: 'page',
        target: 'unreachable',
        severity: 'high',
        gating: true,
        route: '/hang',
        viewport: 1440,
        details: { kind: 'unreachable' },
      });
      expect(r.findings[0]!.message).toMatch(/^Page did not load: .*Timeout 1000ms exceeded/);
      expect(r.page.status).toBeNull();
    } finally {
      await hung.close();
    }
  });

  it('a page that loads on the retry yields no page finding, and a warning that the first try failed (D139)', async () => {
    let attempts = 0;
    const flaky = await startServer({
      routes: {
        '/flaky': (req, res) => {
          attempts++;
          if (attempts === 1) {
            req.socket.destroy();
            return;
          }
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><title>ok</title><h1>ok</h1>');
        },
      },
    });
    try {
      const calls: string[] = [];
      const r = await runPagePass(
        await input({ route: '/flaky', url: `${flaky.url}/flaky`, key: 'flaky@1440', checks: [stubCheck({ calls })] }),
      );
      expect(attempts).toBe(2);
      expect(r.page.status).toBe(200);
      expect(r.findings).toEqual([]);
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]!.startsWith(`navigation to ${flaky.url}/flaky failed once and succeeded on the retry: `)).toBe(true);
      expect(r.warnings[0]!.length).toBeGreaterThan(`navigation to ${flaky.url}/flaky failed once and succeeded on the retry: `.length);
      // collect ran once, on the retry's page
      expect(calls).toEqual(['setup', 'setup', 'collect', 'evaluate']);
    } finally {
      await flaky.close();
    }
  });

  // D140 says a check that threw is incomplete; setup, metrics and warnings were not wrapped like collect and evaluate
  describe('a check that throws in setup, metrics or warnings', () => {
    const throwing = (id: CheckPlugin['id'], where: 'setup' | 'metrics' | 'warnings' | 'never', calls: string[] = []): CheckPlugin => ({
      id,
      listener: false,
      create: () => ({
        async setup() {
          calls.push(`${id}:setup`);
          if (where === 'setup') throw new Error(`${where} boom\nsecond line`);
        },
        async collect() {
          calls.push(`${id}:collect`);
        },
        async evaluate() {
          calls.push(`${id}:evaluate`);
          return [];
        },
        metrics: () => {
          if (where === 'metrics') throw new Error('metrics boom\nsecond line');
          return {};
        },
        warnings: () => {
          if (where === 'warnings') throw new Error('warnings boom\nsecond line');
          return [];
        },
      }),
    });
    const healthyFinding: RawFinding = { checkId: 'console', severity: 'high', gating: true, message: 'healthy check ran', target: 'x' };

    it('marks each incomplete with a warning, keeps the healthy check and does not stop the pass', async () => {
      const calls: string[] = [];
      const r = await runPagePass(
        await input({
          checks: [
            throwing('overflow', 'setup', calls),
            throwing('vitals', 'metrics'),
            throwing('duplicate-requests', 'warnings'),
            stubCheck({ id: 'console', findings: [healthyFinding] }),
          ],
        }),
      );
      expect([...(r.page.incomplete ?? [])].sort()).toEqual(['duplicate-requests', 'overflow', 'vitals']);
      expect(r.findings.map((f) => [f.checkId, f.message])).toEqual([['console', 'healthy check ran']]);
      expect(r.page.metrics).toEqual({ stub: 1 });
      expect([...r.warnings].sort()).toEqual([
        'check duplicate-requests failed during warnings: warnings boom',
        'check overflow failed during setup: setup boom',
        'check vitals failed during metrics: metrics boom',
      ]);
      // a check whose setup threw is not collected or evaluated
      expect(calls).toEqual(['overflow:setup']);
    });

    it('marks a check incomplete when its setup throws on the retry attempt (the first goto failed)', async () => {
      let attempts = 0;
      const flaky = await startServer({
        routes: {
          '/flaky': (req, res) => {
            attempts++;
            if (attempts === 1) {
              req.socket.destroy();
              return;
            }
            respond.html('<!doctype html><title>ok</title><h1>ok</h1>')(req, res);
          },
        },
      });
      try {
        let created = 0;
        const setupThrowsOnRetry: CheckPlugin = {
          id: 'overflow',
          listener: false,
          create: () => {
            const attempt = ++created;
            return {
              async setup() {
                if (attempt === 2) throw new Error('retry setup boom');
              },
              async collect() {},
              async evaluate() {
                return [];
              },
            };
          },
        };
        const r = await runPagePass(
          await input({ route: '/flaky', url: `${flaky.url}/flaky`, key: 'flaky@1440', checks: [setupThrowsOnRetry, stubCheck({ id: 'console', findings: [healthyFinding] })] }),
        );
        expect(created).toBe(2); // one session per attempt
        expect(r.page.status).toBe(200);
        expect(r.page.incomplete).toEqual(['overflow']);
        expect(r.findings.map((f) => f.message)).toEqual(['healthy check ran']);
        expect(r.warnings).toContain('check overflow failed during setup: retry setup boom');
      } finally {
        await flaky.close();
      }
    });

    it('a pass whose checks all set up cleanly has no incomplete list (positive control)', async () => {
      const r = await runPagePass(await input({ checks: [throwing('overflow', 'never'), stubCheck({ id: 'console' })] }));
      expect(r.page.incomplete).toBeUndefined();
      expect(r.warnings).toEqual([]);
    });
  });

  describe('the app version a page gives (D347)', () => {
    const noneHtml = readFileSync(join(pagesDir, 'app-version', 'none.html'));
    const withHeader = (value: string): RouteHandler => (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-app-version': value });
      res.end(noneHtml);
    };
    // The five sources, in the order they are tried, each with a different valid value. `/sources-from-N.html` has the
    // sources from the Nth on, so that dropping the leading one, one at a time, shows which one comes next.
    const SOURCES = [
      { name: 'meta version', version: '1.0.0', source: 'meta' },
      { name: 'meta app-version', version: '2.0.0', source: 'meta' },
      { name: 'meta build', version: '3.0.0', source: 'meta' },
      { name: 'next-data buildId', version: '4.0.0', source: 'next-data' },
      { name: 'x-app-version header', version: '5.0.0', source: 'header' },
    ] as const;
    const sourcesFrom = (first: number): RouteHandler => (_req, res) => {
      const has = (i: number): boolean => i >= first;
      const meta = (name: string, i: number): string => (has(i) ? `<meta name="${name}" content="${SOURCES[i]!.version}">` : '');
      const nextData = has(3) ? `<script id="__NEXT_DATA__" type="application/json">{"buildId":"${SOURCES[3].version}"}</script>` : '';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(has(4) ? { 'x-app-version': SOURCES[4].version } : {}) });
      res.end(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sources</title>${meta('build', 2)}${meta('app-version', 1)}${meta('version', 0)}</head>` +
          `<body><main><h1>Sources from ${first}</h1></main>${nextData}</body></html>`,
      );
    };
    // a check that sends its page on to another URL while it collects: after the pass has classified where the page landed
    const navigatesTo = (target: string): CheckPlugin => ({
      id: 'overflow',
      listener: false,
      create: () => {
        let current: Page | undefined;
        return {
          async setup(p: Page) {
            current = p;
          },
          async collect() {
            await current!.goto(target);
          },
          async evaluate() {
            return [];
          },
          metrics: () => ({}),
        };
      },
    });
    let other: TestServer;
    let versioned: TestServer;
    beforeAll(async () => {
      other = await startServer({ dir: pagesDir });
      versioned = await startServer({
        dir: pagesDir,
        routes: {
          ...Object.fromEntries(SOURCES.map((_s, i) => [`/sources-from-${i}.html`, sourcesFrom(i)])),
          '/header-ok.html': withHeader('9.9.9'),
          '/header-long.html': withHeader('9'.repeat(300)),
          '/header-bad.html': withHeader('9.9 beta'),
          // the header is read only from the page asked for, and only on its own origin
          '/go-other.html': (req, res) => respond.redirect(`${other.url}/app-version/meta.html`)(req, res),
        },
      });
    });
    afterAll(async () => {
      await other.close();
      await versioned.close();
    });

    const read = async (path: string, over: Partial<PagePassInput> = {}) =>
      runPagePass(
        await input({ route: path, url: `${versioned.url}${path}`, key: 'version@1440', checks: [stubCheck({})], readAppVersion: true, ...over }),
      );

    it.each([
      ['a meta tag named app-version', '/app-version/meta.html', { version: '3.1.0', source: 'meta' }],
      ['the buildId of the Next.js data', '/app-version/next-data.html', { version: 'b7K2x9Qa', source: 'next-data' }],
      ['the x-app-version header', '/header-ok.html', { version: '9.9.9', source: 'header' }],
    ])('reads the version from %s', async (_name, path, expected) => {
      const r = await read(path);
      expect(r.appVersion).toEqual(expected);
      expect(r.warnings).toEqual([]);
    });

    it.each(SOURCES.map((s, i) => [i === 0 ? 'all five sources' : `no source before the ${s.name}`, `/sources-from-${i}.html`, { version: s.version, source: s.source }] as const))(
      'gives the first of version, app-version, build, next-data and the header that is there, with %s (%s)',
      async (_name, path, expected) => {
        const r = await read(path);
        expect(r.appVersion).toEqual(expected);
        expect(r.warnings).toEqual([]);
      },
    );

    it('takes the first usable value and drops markup and a 10,000-character value, with no warning, finding or incomplete entry', async () => {
      const r = await read('/app-version/hostile.html');
      expect(r.appVersion).toEqual({ version: 'ok-7', source: 'meta' });
      expect(r.warnings).toEqual([]);
      expect(r.findings.filter((f) => f.checkId === 'page')).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
    });

    it('does not trust the page to cut a value: a 100,000-character tag is dropped in Node, not cut into a version', async () => {
      const r = await read('/app-version/no-cut.html');
      expect(r.appVersion).toEqual({ version: 'ok-8', source: 'meta' });
      expect(r.warnings).toEqual([]);
    });

    it('gives no version for a page that has none', async () => {
      const r = await read('/app-version/none.html');
      expect(r.appVersion).toBeUndefined();
      expect(r.warnings).toEqual([]);
    });

    it.each([
      ['a header of 300 characters', '/header-long.html'],
      ['a header that is not a version', '/header-bad.html'],
    ])('drops %s', async (_name, path) => {
      expect((await read(path)).appVersion).toBeUndefined();
    });

    it('reads nothing when it is not asked to, and the same page gives a version when it is (control)', async () => {
      const off = await read('/app-version/meta.html', { readAppVersion: false });
      expect('appVersion' in off).toBe(false);
      expect((await read('/app-version/meta.html')).appVersion).toEqual({ version: '3.1.0', source: 'meta' });
    });

    it('reads nothing from a page that sent the browser to another origin, and the page itself gives a version (control)', async () => {
      const r = await read('/go-other.html');
      expect(other.requests.some((q) => q.url === '/app-version/meta.html')).toBe(true);
      expect(r.appVersion).toBeUndefined();
      expect(r.findings.map((f) => f.target)).toEqual(['redirected-offsite']);
      const direct = await runPagePass(
        await input({ route: '/m', url: `${other.url}/app-version/meta.html`, key: 'version@1440', checks: [stubCheck({})], readAppVersion: true }),
      );
      expect(direct.appVersion).toEqual({ version: '3.1.0', source: 'meta' });
    });

    // The read bounds as a default pass has them: a wait of a phase (30 reads) and of the pass (45 reads) is far longer than one read.
    const READ_MS = 1000;
    const timeouts = { networkIdleMs: 1500, settleMs: 50, readMs: READ_MS, phaseMs: 30 * READ_MS, passMs: 45 * READ_MS, traceMs: READ_MS };
    // A pass that gives up on the read after one read bound loads, settles and reads the page, waits one bound for the
    // version and one to close the page: well under this. One that kept waiting while the page answers would take a phase (30 s).
    const PASS_BOUND_MS = 10 * READ_MS;

    it.each([
      ['a loop in the read', '/app-version/hang.html'],
      ['a then method that only an array of four entries has, so that the page still answers the other reads', '/app-version/then-trap.html'],
    ])('gives no version, no warning, no incomplete entry and no long wait when the read of the page hangs: %s', async (_name, path) => {
      const r = await read(path, { timeouts });
      expect(r.appVersion).toBeUndefined();
      expect(r.warnings).toEqual([]);
      expect(r.findings).toEqual([]);
      expect(r.page.incomplete).toBeUndefined();
      // control: the links of the same pass were read before it, so the page answered and only the read of the version was stuck
      expect(r.links).toEqual([`${versioned.url}/app-version/none.html`]);
      expect(r.page.durationMs).toBeLessThan(PASS_BOUND_MS);
    }, 60_000);

    it.each([
      ['/app-version/hang.html?plain'],
      ['/app-version/then-trap.html?plain'],
    ])('gives the version of the page without the trap, so that the read was made on %s (control)', async (path) => {
      const r = await read(path, { timeouts });
      expect(r.appVersion).toEqual({ version: '3.1.0', source: 'meta' });
    });

    it('closes the page of a read that hung before the trace is stopped, and still saves the trace of a finding', async () => {
      const finding: RawFinding = { checkId: 'overflow', severity: 'high', gating: true, message: 'm', target: 'clip:x' };
      let pagesOpenAtTraceStop = -1;
      const onContext = async (context: BrowserContext): Promise<void> => {
        const stop = context.tracing.stop.bind(context.tracing);
        context.tracing.stop = async (options) => {
          pagesOpenAtTraceStop = context.pages().length;
          return stop(options);
        };
      };
      const r = await read('/app-version/then-trap.html', { timeouts, onContext, checks: [stubCheck({ findings: [finding] })] });
      expect(pagesOpenAtTraceStop).toBe(0);
      expect(r.warnings).toEqual([]);
      expect(r.page.trace).toBe('traces/version@1440.zip');
      expect(r.findings.map((f) => f.evidence.trace)).toEqual(['traces/version@1440.zip']);
      expect(existsSync(join(runDir, 'traces', 'version@1440.zip'))).toBe(true);
    }, 60_000);

    it('reads nothing from a page that stalled on a check, and its only warning is the stall', async () => {
      const stalls: CheckPlugin = {
        id: 'overflow',
        listener: false,
        create: () => {
          let current: Page | undefined;
          return {
            async setup(p: Page) {
              current = p;
            },
            async collect() {
              await current!.evaluate(() => document.querySelector('meta[name="app-version"]')?.getAttribute('content'));
            },
            async evaluate() {
              return [];
            },
            metrics: () => ({}),
          };
        },
      };
      const r = await read('/app-version/hang.html', { timeouts, checks: [stalls] });
      expect(r.appVersion).toBeUndefined();
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toContain('the page did not answer a read within 1 s');
      expect(r.page.incomplete).toEqual(['overflow']);
    }, 60_000);

    it('reads nothing from a page that another origin took over after the pass classified where it landed', async () => {
      const toOther = `${other.url}/app-version/meta.html`;
      const r = await read('/app-version/none.html', { checks: [navigatesTo(toOther)] });
      expect(r.findings).toEqual([]); // control: no landing finding, the pass did not see it leave
      expect(r.appVersion).toBeUndefined();
      // control: the same check sending the page to a page of its own origin gives the version of that page
      const same = await read('/app-version/none.html', { checks: [navigatesTo(`${versioned.url}/app-version/meta.html`)] });
      expect(same.appVersion).toEqual({ version: '3.1.0', source: 'meta' });
    });

    it('makes no request: the request log of a pass that reads has as many entries as one that does not', async () => {
      const entries = async (over: Partial<PagePassInput>): Promise<number> => {
        const r = await read('/app-version/next-data.html', over);
        const log = JSON.parse(readFileSync(join(runDir, r.page.requestLog as string), 'utf8')) as unknown[];
        return log.length;
      };
      const withRead = await entries({});
      const without = await entries({ readAppVersion: false });
      expect(withRead).toBeGreaterThan(0); // control: the log is not empty
      expect(withRead).toBe(without);
    });
  });

  describe('where the page landed', () => {
    const jsPage = (script: string) =>
      `<!doctype html><html lang="en"><title>js</title><body><h1>js</h1><script>setTimeout(() => { ${script}; }, 100);</script></body></html>`;
    let foreign: TestServer;
    let sameOrigin: TestServer;
    beforeAll(async () => {
      foreign = await startServer({ routes: { '/landing': respond.html('<!doctype html><title>f</title><h1>Foreign</h1>') } });
      const ok = respond.html('<!doctype html><html lang="en"><title>ok</title><h1>ok</h1></html>');
      sameOrigin = await startServer({
        routes: {
          '/go-offsite': (req, res) => respond.redirect(`${foreign.url}/landing`)(req, res),
          '/go-login': respond.redirect('/login?next=%2Fgo-login'),
          '/go-sso': respond.redirect('/sso/start'),
          '/go-dashboard': respond.redirect('/dashboard'),
          // client-side redirects: the page loads, then a script sends the browser on while the pass waits for idle
          '/js-login': respond.html(jsPage("location.replace('/login')")),
          '/js-offsite': (req, res) => respond.html(jsPage(`location.replace('${foreign.url}/landing')`))(req, res),
          '/js-sso': respond.html(jsPage("location.replace('/sso/start')")),
          '/js-stay': respond.html(jsPage("document.title = 'still here'")),
          '/login': ok,
          '/sso/start': ok,
          '/dashboard': ok,
        },
      });
    });
    afterAll(async () => {
      await foreign.close();
      await sameOrigin.close();
    });

    const land = async (path: string, over: Partial<PagePassInput> = {}, findings: RawFinding[] = []) => {
      const calls: string[] = [];
      const r = await runPagePass(
        await input({
          route: path,
          url: `${sameOrigin.url}${path}`,
          key: 'landing@1440',
          checks: [stubCheck({ calls, findings })],
          ...over,
        }),
      );
      return { r, calls };
    };
    const trigger: RawFinding = { checkId: 'overflow', severity: 'high', gating: true, message: 'm', target: 'clip:#x' };

    it('a redirect to another origin gates and runs no checks there', async () => {
      const { r, calls } = await land('/go-offsite', {}, [trigger]);
      expect(foreign.requests.some((q) => q.url === '/landing')).toBe(true);
      expect(calls).toEqual(['setup']);
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({
        checkId: 'page',
        target: 'redirected-offsite',
        severity: 'high',
        gating: true,
        route: '/go-offsite',
        viewport: 1440,
      });
      expect(r.findings[0]!.message).toContain(`${foreign.url}/landing`);
      expect(r.links).toEqual([]);
    });

    it('a page that lands on /login gates as redirected to the login page and runs no checks', async () => {
      const { r, calls } = await land('/go-login', {}, [trigger]);
      expect(calls).toEqual(['setup']);
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({ checkId: 'page', target: 'redirected-to-login', severity: 'high', gating: true, route: '/go-login' });
      expect(r.findings[0]!.message).toContain('redirected to the login page');
      expect(r.findings[0]!.message).toContain('/login');
    });

    it('a redirect to a page that is not a login path is an ordinary page', async () => {
      const { r, calls } = await land('/go-dashboard');
      expect(calls).toEqual(['setup', 'collect', 'evaluate']);
      expect(r.findings).toEqual([]);
      // but it is said: the checks ran on a page that is not the one that was asked for (final review A11)
      expect(r.warnings).toEqual(['landed on /dashboard instead of /go-dashboard; checked where it landed']);
    });

    it('a page that stays on its path adds no landing warning (positive control)', async () => {
      const { r } = await land('/dashboard');
      expect(r.warnings).toEqual([]);
    });

    // Final review A11: a spec with `auth` whose saved login expired is sent to a sign-in page the loginPaths list does
    // not know (`/sso/start`, `/session/new`), gets a 200 and must never pass with only a warning.
    describe('a spec with auth that lands on another path of the same origin', () => {
      const signedIn = async (): Promise<string> => {
        const dir = await makeTempDir('sj-auth-landing-');
        const state = join(dir, 'user.json');
        await writeFile(
          state,
          JSON.stringify({
            cookies: [{ name: 'session', value: 'stale', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
            origins: [],
          }),
        );
        return state;
      };

      it('gates as redirected elsewhere when the sign-in page is not a login path, and runs no check there', async () => {
        const storageState = await signedIn();
        const { r, calls } = await land('/go-sso', { storageState }, [trigger]);
        expect(calls).toEqual(['setup']);
        expect(r.findings).toHaveLength(1);
        expect(r.findings[0]).toMatchObject({ checkId: 'page', target: 'redirected-elsewhere', severity: 'high', gating: true, route: '/go-sso', viewport: 1440 });
        expect(r.findings[0]!.message).toContain('/sso/start');
        expect(r.findings[0]!.message).toContain('/go-sso');
        expect(r.warnings).toEqual([]);
        expect(r.links).toEqual([]);
      });

      it('gates a script that sends the page on after load', async () => {
        const storageState = await signedIn();
        const { r, calls } = await land('/js-sso', { storageState }, [trigger]);
        expect(calls).toEqual(['setup']);
        expect(r.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-elsewhere', true]]);
      });

      it('a login path still gates as redirected to the login page (the refresh keys on it)', async () => {
        const storageState = await signedIn();
        const { r } = await land('/go-login', { storageState }, [trigger]);
        expect(r.findings.map((f) => f.target)).toEqual(['redirected-to-login']);
      });

      it('a page that stays on its path is an ordinary page (positive control)', async () => {
        const storageState = await signedIn();
        const { r, calls } = await land('/dashboard', { storageState }, [trigger]);
        expect(calls).toEqual(['setup', 'collect', 'evaluate']);
        expect(r.findings.map((f) => f.checkId)).toEqual(['overflow']);
        expect(r.warnings).toEqual([]);
      });

      it('the same landing without auth stays a warning, not a finding (positive control)', async () => {
        const { r, calls } = await land('/go-sso', {}, [trigger]);
        expect(calls).toEqual(['setup', 'collect', 'evaluate']);
        expect(r.findings.map((f) => f.checkId)).toEqual(['overflow']);
        expect(r.warnings).toEqual(['landed on /sso/start instead of /go-sso; checked where it landed']);
      });
    });

    it('configured loginPaths replace the defaults', async () => {
      const sso = await land('/go-sso', { loginPaths: ['/sso/**'] });
      expect(sso.r.findings.map((f) => f.target)).toEqual(['redirected-to-login']);
      const defaults = await land('/go-login', { loginPaths: ['/sso/**'] });
      expect(defaults.r.findings).toEqual([]);
    });

    it('a login page requested directly is not a redirect', async () => {
      const { r, calls } = await land('/login');
      expect(calls).toEqual(['setup', 'collect', 'evaluate']);
      expect(r.findings).toEqual([]);
    });

    it('a script that sends the page to /login after load gates and runs no check on the login page', async () => {
      const { r, calls } = await land('/js-login', {}, [trigger]);
      expect(calls).toEqual(['setup']);
      expect(r.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-to-login', true]]);
      expect(r.links).toEqual([]);
    });

    it('a script that sends the page to another origin after load gates and runs no check there', async () => {
      const { r, calls } = await land('/js-offsite', {}, [trigger]);
      expect(calls).toEqual(['setup']);
      expect(r.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-offsite', true]]);
    });

    it('a script that changes the page without leaving it is an ordinary page (positive control)', async () => {
      const { r, calls } = await land('/js-stay', {}, [trigger]);
      expect(calls).toEqual(['setup', 'collect', 'evaluate']);
      expect(r.findings.map((f) => f.checkId)).toEqual(['overflow']);
    });
  });

  it('a page that loads at once is requested once and yields no page finding', async () => {
    const own = await startServer({ dir: pagesDir });
    try {
      const r = await runPagePass(await input({ url: `${own.url}/basic.html`, checks: [stubCheck({})] }));
      expect(own.requests.filter((q) => q.url === '/basic.html')).toHaveLength(1);
      expect(r.findings).toEqual([]);
    } finally {
      await own.close();
    }
  });
});
