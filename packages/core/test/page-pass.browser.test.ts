import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { captureAriaSnapshot, DEFAULT_EXCLUDES, runPagePass, type CheckContext, type CheckPlugin, type RawFinding } from '../src/index';
import { createInput, startPagePassServer, stubCheck } from './page-pass-harness';

describe('runPagePass', () => {
  let browser: Browser;
  let server: TestServer;
  let runDir: string;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startPagePassServer();
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  const input = createInput(() => ({ browser, server }), (dir) => {
    runDir = dir;
  });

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
    expect(f.evidence.screenshot).toMatch(/^screenshots\/[0-9a-f]{12}-[0-9a-f]{8}@1440\.png$/);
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
    // the text of a blocked request: a name that does not resolve fails in other words
    expect(ext?.failure).toContain('net::ERR_BLOCKED_BY_CLIENT');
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
});
