import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { captureAriaSnapshot, runPagePass, type CheckContext, type CheckPlugin, type PagePassInput, type RawFinding } from '../src/index';
import { createInput, pagesDir, startPagePassServer, stubCheck } from './page-pass-harness';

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

  describe('page text snapshot (D232)', () => {
    const SNAPSHOT_CAP = 200_000;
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

    it('shows text that the page hides in tag characters as codes', async () => {
      const { r, dir } = await passOver('<main><h1>Hello&#xE0067;&#xE006F;</h1></main>');
      expect(readFileSync(join(dir, r.page.snapshot as string), 'utf8')).toContain('heading "Hello\\u{E0067}\\u{E006F}"');
    });

    it('cuts a 240,000 character page at 200,000 characters plus a marker and does not mark the page incomplete', async () => {
      const { r, dir } = await passOver(`<main><p>${'word '.repeat(48_000)}</p></main>`);
      const text = readFileSync(join(dir, r.page.snapshot as string), 'utf8');
      expect(text.length).toBe(SNAPSHOT_CAP + '\n[truncated]'.length);
      expect(text.endsWith('\n[truncated]')).toBe(true);
      expect(r.page.incomplete).toBeUndefined();
      expect(r.warnings).toEqual([]);
    });

    it('redacts a user-info password that the 200,000 character cut would otherwise split before its "@"', async () => {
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
          const real = p.ariaSnapshot.bind(p);
          p.ariaSnapshot = async (...args) => {
            calls.push(args);
            return real(...args);
          };
          return p;
        };
      };
      const { r, dir } = await passOver('<main><h1>Hello</h1></main>', { onContext: recordBodySnapshot });
      expect(calls).toEqual([[{ timeout: 10_000 }]]);
      // positive control: the recorded call is the one that saved the text
      expect(readFileSync(join(dir, r.page.snapshot as string), 'utf8')).toContain('heading "Hello"');
    });

    it('keeps the text of a page that started a navigation which was answered with 204', async () => {
      const own = await startServer({
        routes: { '/page': respond.html(html(`<main><h1>Hello</h1></main><script>addEventListener('load', () => setTimeout(() => { location.href = '/none'; }, 50))</script>`)), '/none': respond.status(204) },
      });
      try {
        const r = await runPagePass(await input({ url: `${own.url}/page`, route: '/page', key: 'page@1440', checks: [] }));
        expect(r.warnings).toEqual([]);
        expect(own.requests.map((q) => q.url)).toContain('/none');
        expect(readFileSync(join(runDir, r.page.snapshot as string), 'utf8')).toContain('heading "Hello"');
      } finally {
        await own.close();
      }
    });

    it('reads a document that has no body, such as a drawing', async () => {
      const own = await startServer({ routes: { '/page': respond.text(200, '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><title>Floor plan</title><text y="20">Kitchen</text></svg>', 'image/svg+xml') } });
      try {
        const r = await runPagePass(await input({ url: `${own.url}/page`, route: '/page', key: 'page@1440', checks: [] }));
        expect(r.warnings.filter((w) => w.startsWith('snapshot'))).toEqual([]);
        expect(readFileSync(join(runDir, r.page.snapshot as string), 'utf8')).toContain('Kitchen');
      } finally {
        await own.close();
      }
    });

    it('warns "snapshot failed: <first line>", sets no snapshot field and finishes the pass when the capture times out', async () => {
      // the call is Playwright's, so the failure is injected at that boundary
      const failBodySnapshot = async (context: BrowserContext): Promise<void> => {
        await blockNonLoopback(context);
        const open = context.newPage.bind(context);
        context.newPage = async () => {
          const p = await open();
          p.ariaSnapshot = async () => {
            throw new Error('page.ariaSnapshot: Timeout 10000ms exceeded.\nCall log:\n  - waiting for the page');
          };
          return p;
        };
      };
      const { r, dir } = await passOver('<main><h1>Hello</h1></main>', { onContext: failBodySnapshot });
      expect(r.warnings).toEqual(['snapshot failed: page.ariaSnapshot: Timeout 10000ms exceeded.']);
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

  // Playwright sometimes never answers a close that comes right after a navigation; the run then waited for it for ever
  it('a page that never closes after its failed first load does not hold the retry, and the report says so', async () => {
    let attempts = 0;
    const flaky = await startServer({
      routes: {
        '/flaky': (req, res) => {
          attempts++;
          if (attempts === 1) req.socket.destroy();
          else respond.html('<!doctype html><title>ok</title><h1>ok</h1>')(req, res);
        },
      },
    });
    const firstPageNeverCloses = async (context: BrowserContext): Promise<void> => {
      await blockNonLoopback(context);
      context.once('page', (page) => {
        page.close = () => new Promise<void>(() => undefined);
      });
    };
    try {
      const r = await runPagePass(await input({ route: '/flaky', url: `${flaky.url}/flaky`, key: 'stuck@1440', checks: [], onContext: firstPageNeverCloses, timeouts: { readMs: 1000 } }));
      expect(attempts).toBe(2);
      expect([r.page.status, r.findings]).toEqual([200, []]);
      expect(r.warnings).toEqual(['could not close the page before the navigation retry: no answer', expect.stringContaining('failed once and succeeded on the retry: ')]);
    } finally {
      await flaky.close();
    }
  }, 20_000);

  describe('the app version a page gives (D347)', () => {
    const noneHtml = readFileSync(join(pagesDir, 'app-version', 'none.html'));
    const withHeader = (value: string): RouteHandler => (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-app-version': value });
      res.end(noneHtml);
    };
    // The five sources, in the order they are tried, each with a different valid value. `/sources-from-N.html` has the
    // sources from the Nth on, so that dropping the leading one, one at a time, shows which one comes next.
    // (the values are in the expected rows of the test that uses these routes)
    const VALUES = ['1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0'] as const;
    const sourcesFrom = (first: number): RouteHandler => (_req, res) => {
      const has = (i: number): boolean => i >= first;
      const meta = (name: string, i: number): string => (has(i) ? `<meta name="${name}" content="${VALUES[i]}">` : '');
      const nextData = has(3) ? `<script id="__NEXT_DATA__" type="application/json">{"buildId":"${VALUES[3]}"}</script>` : '';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(has(4) ? { 'x-app-version': VALUES[4] } : {}) });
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
          ...Object.fromEntries(VALUES.map((_v, i) => [`/sources-from-${i}.html`, sourcesFrom(i)])),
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

    it.each([
      ['all five sources', '/sources-from-0.html', { version: '1.0.0', source: 'meta' }],
      ['no version tag: the app-version tag', '/sources-from-1.html', { version: '2.0.0', source: 'meta' }],
      ['no version or app-version tag: the build tag', '/sources-from-2.html', { version: '3.0.0', source: 'meta' }],
      ['no meta tag: the buildId of the Next.js data', '/sources-from-3.html', { version: '4.0.0', source: 'next-data' }],
      ['only the header', '/sources-from-4.html', { version: '5.0.0', source: 'header' }],
    ])('takes the first source that is there when the page has %s', async (_name, path, expected) => {
      const r = await read(path);
      expect(r.appVersion).toEqual(expected);
      expect(r.warnings).toEqual([]);
    });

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

    it('reads nothing from a page that another origin took over after the pass classified where it landed', async () => {
      const toOther = `${other.url}/app-version/meta.html`;
      const r = await read('/app-version/none.html', { checks: [navigatesTo(toOther)] });
      expect(r.warnings).toEqual([]);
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
});
