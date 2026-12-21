import { randomUUID } from 'node:crypto';
import { chromium, request as pwRequest, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { startWsCutter } from '../../../test/helpers/ws-cutter';
import { buildReport, executeRun, exitCodeFor, InfraError, RunInterruptedError, silentLogger, type CheckPlugin, type RawFinding, type ReportMeta, type RunPlan } from '../src/index';
import { page, startLatchedServer, startRunServers, mkSpecIn, basePlanOf, freshRunDir } from './run-harness';

describe('executeRun', () => {
  let browser: Browser;
  let server: TestServer;
  let other: TestServer;
  let root: string;

  const mkSpec = (name: string, frontmatter: string): Spec => mkSpecIn(root, name, frontmatter);
  const basePlan = (over: Partial<RunPlan> = {}): RunPlan => basePlanOf(server, root, over);

  beforeAll(async () => {
    browser = await connectBrowser();
    ({ server, other } = await startRunServers());
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
    await other.close();
  });
  const fresh = async () => {
    root = await freshRunDir();
  };

  describe('a run that crashes keeps what it measured', () => {
    const meta: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: 'http://localhost', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
    const target = (spec: Spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null });
    const interrupted = async (run: Promise<unknown>): Promise<RunInterruptedError> => {
      const error = await run.then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(RunInterruptedError);
      return error as RunInterruptedError;
    };

    it('a browser that disconnects mid-run throws with the pages finished before it, and the report that follows exits 2', async () => {
      await fresh();
      const cutter = await startWsCutter(inject('wsEndpoint'));
      const own = await chromium.connect(cutter.endpoint);
      const site = await startServer({
        routes: {
          '/a': page('A'),
          '/b': (_req, res) => {
            cutter.cut(); // the browser is gone before this page answers
            res.writeHead(200).end();
          },
          '/c': page('C'),
        },
      });
      try {
        const specs = ['a', 'b', 'c'].map((n) => mkSpec(n, `route: /${n}\npurpose: p\nstatus: approved`));
        const error = await interrupted(
          executeRun(basePlan({ baseURL: site.url, concurrency: 1, targets: specs.map(target) }), { checks: [], log: silentLogger, browser: own }),
        );
        expect(error.partial.pages.map((p) => [p.route, p.status])).toEqual([['/a', 200]]);
        expect(error.reason).toBeInstanceOf(Error);
        expect((error.reason as Error).message).toMatch(/closed|disconnected/i);
        const report = buildReport(error.partial, { ...meta, crash: (error.reason as Error).message }, { baseline: null, specs });
        expect(report.summary.exitCode).toBe(2);
        expect(report.pages.map((p) => p.route)).toEqual(['/a']);
        expect(report.warnings.some((w) => w.includes((error.reason as Error).message))).toBe(true);
      } finally {
        await site.close();
        await cutter.close();
      }
    });

    it('stops scheduling pages after the first error, and lets a page already running finish into the partial result', async () => {
      await fresh();
      // /slow1 is held by the server until the auth stub throws, so the order is forced by a latch, not by a timer
      const site = await startLatchedServer(['/slow1'], ['/whoami', '/a', '/b']);
      try {
        const slow = mkSpec('slow', 'route: /slow1\npurpose: p\nstatus: approved');
        const bad = mkSpec('bad', 'route: /whoami\npurpose: p\nauth: broken\nstatus: approved');
        const queuedA = mkSpec('queued-a', 'route: /a\npurpose: p\nstatus: approved');
        const queuedB = mkSpec('queued-b', 'route: /b\npurpose: p\nstatus: approved');
        // concurrency 2: the two workers take `slow` and `bad` first
        const error = await interrupted(
          executeRun(basePlan({ baseURL: site.url, concurrency: 2, targets: [slow, bad, queuedA, queuedB].map(target) }), {
            checks: [],
            log: silentLogger,
            browser,
            auth: {
              async storageStatePath(name) {
                // `slow` is loading (the server holds it) when `bad` fails; letting it go now makes it finish after the failure
                await vi.waitFor(() => expect(site.inFlight()).toBe(1), { timeout: 15_000 });
                site.open('/slow1');
                throw new InfraError(`auth "${name}" is not available`);
              },
            },
          }),
        );
        expect((error.reason as Error).message).toBe('auth "broken" is not available');
        // /slow1 was in flight when `bad` failed and finished; /a and /b were still queued and never started
        expect(error.partial.pages.map((p) => p.route)).toEqual(['/slow1']);
        expect(site.requests.map((q) => q.url)).toContain('/slow1');
        expect(site.requests.map((q) => q.url)).not.toContain('/a');
        expect(site.requests.map((q) => q.url)).not.toContain('/b');
      } finally {
        site.releaseAll();
        await site.close();
      }
    });

    // F18: when the second probe context cannot be created, the first one was left open: the cleanup awaits the rejected
    // promise and has nothing to dispose.
    it('a probe context that cannot be created closes the one made before it, and the run ends interrupted', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const realNew = pwRequest.newContext.bind(pwRequest);
      const disposed = vi.fn();
      let calls = 0;
      const spy = vi.spyOn(pwRequest, 'newContext').mockImplementation(async (options) => {
        calls++;
        if (calls === 2) throw new Error('no more contexts');
        const real = await realNew(options);
        return new Proxy(real, {
          get: (target, key) => {
            if (key === 'dispose') {
              return async () => {
                disposed();
                await target.dispose();
              };
            }
            const value: unknown = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      });
      try {
        const error = await interrupted(
          executeRun(basePlan({ http: { headers: { 'x-a': '1' } }, targets: [target(a)] }), { checks: [], log: silentLogger, browser }),
        );
        expect((error.reason as Error).message).toBe('no more contexts');
        expect(calls).toBe(2); // the plain context was made, the secured one failed (positive control for the spy)
        expect(disposed).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });

    // Final review A5: `admit` runs between rounds, outside the pool, and resolves the auth state of the spec that a
    // newly found link matches; a state that cannot be loaded there used to lose every page of the earlier rounds.
    it('a crawl whose auth state first fails between rounds throws RunInterruptedError with the pages of the first round, and the report exits 2', async () => {
      await fresh();
      const site = await startServer({
        routes: { '/': page('Home', '<a href="/members">members</a> <a href="/about">about</a>'), '/members': page('Members'), '/about': page('About') },
      });
      try {
        const members = mkSpec('members', 'route: /members\npurpose: p\nauth: user\nstatus: approved');
        const error = await interrupted(
          executeRun(
            basePlan({ mode: 'crawl', baseURL: site.url, specs: [members], crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
            {
              checks: [],
              log: silentLogger,
              browser,
              auth: {
                async storageStatePath(name) {
                  throw new InfraError(`auth "${name}": state file is missing and it has no setup script`);
                },
              },
            },
          ),
        );
        expect((error.reason as Error).message).toBe('auth "user": state file is missing and it has no setup script');
        expect(error.partial.pages.map((p) => new URL(p.url).pathname)).toEqual(['/']);
        const report = buildReport(error.partial, { ...meta, mode: 'crawl', baseURL: site.url, crash: (error.reason as Error).message }, { baseline: null, specs: [members] });
        expect(report.summary.exitCode).toBe(2);
        expect(report.pages).toHaveLength(1);
      } finally {
        await site.close();
      }
    });
  });

  // Final review F21, FA #8: pages and findings were sorted but `warnings` kept the order the jobs finished in, and a
  // warning that does not depend on the width was written once per viewport.
  describe('pass warnings (D203)', () => {
    /** A check whose pass always warns, so each page gives one pass warning that names its own path. */
    const warningCheck: CheckPlugin = {
      id: 'overflow',
      listener: false,
      create: (ctx) => ({
        async setup() {},
        async collect() {},
        async evaluate(): Promise<RawFinding[]> {
          return [];
        },
        warnings: () => [`saw ${new URL(ctx.url).pathname}`],
      }),
    };

    /**
     * Runs `/o1`, `/o2` and `/o3` at concurrency 3. Each page's response is held by the server until the test releases it,
     * in `order`, and the next release waits for the progress line of the pass that the last one let finish: the passes
     * finish in exactly that order, with no timer deciding it.
     */
    const runFinishingIn = async (order: string[]): Promise<string[]> => {
      await fresh();
      const specs = ['/o1', '/o2', '/o3'].map((route, i) => mkSpec(`o${i + 1}`, `route: ${route}\npurpose: p\nstatus: approved`));
      const release = new Map<string, () => void>();
      const held = new Map<string, Promise<void>>(order.map((path) => [path, new Promise<void>((resolve) => release.set(path, resolve))]));
      const finished = new Map<string, () => void>();
      const done = new Map<string, Promise<void>>(order.map((path) => [path, new Promise<void>((resolve) => finished.set(path, resolve))]));
      const site = await startServer({
        routes: Object.fromEntries(
          order.map((path): [string, RouteHandler] => [
            path,
            async (req, res) => {
              await held.get(path);
              return page(path)(req, res);
            },
          ]),
        ),
      });
      const log = {
        ...silentLogger,
        info: (message: string) => {
          for (const [path, resolve] of finished) if (message.includes(` ${path}@1440 `)) resolve();
        },
      };
      let running: Promise<unknown> = Promise.resolve();
      try {
        const run = executeRun(
          basePlan({ baseURL: site.url, concurrency: 3, targets: specs.map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null })) }),
          { checks: [warningCheck], log, browser },
        );
        running = run;
        // all three pages are asked for before the first one is let go
        await vi.waitFor(() => expect(site.requests.filter((q) => order.includes(q.url))).toHaveLength(3), { timeout: 15_000 });
        for (const path of order) {
          release.get(path)?.();
          await done.get(path);
        }
        return (await run).warnings;
      } finally {
        for (const resolve of release.values()) resolve();
        await running.catch(() => undefined);
        await site.close();
      }
    };

    it('gives the same warnings whichever pass finishes first', async () => {
      const forward = await runFinishingIn(['/o1', '/o2', '/o3']);
      const reverse = await runFinishingIn(['/o3', '/o2', '/o1']);
      expect(forward).toEqual(['/o1@1440: saw /o1', '/o2@1440: saw /o2', '/o3@1440: saw /o3']);
      expect(reverse).toEqual(forward);
    });

    it('writes a warning that does not depend on the width once, naming every viewport that gave it', async () => {
      await fresh();
      const site = await startServer({ routes: { '/go': respond.redirect('/home'), '/home': page('Home') } });
      try {
        const spec = mkSpec('go', 'route: /go\npurpose: p\nstatus: approved');
        const outcome = await executeRun(
          basePlan({ baseURL: site.url, targets: [{ spec, url: '/go', viewports: [375, 768, 1440], flowViewport: null }] }),
          { checks: [], log: silentLogger, browser },
        );
        expect(outcome.warnings).toEqual(['/go@375,768,1440: landed on /home instead of /go; checked where it landed']);
      } finally {
        await site.close();
      }
    });

    it('keeps the run-level warnings, in the order they came, before the pass warnings', async () => {
      await fresh();
      const site = await startServer({
        routes: { '/': page('Home', '<a href="/bye">bye</a> <a href="/a">a</a> <a href="/b">b</a>'), '/bye': respond.redirect('/logout'), '/logout': page('Out'), '/a': page('A'), '/b': page('B') },
      });
      try {
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, concurrency: 3, crawl: { startURL: `${site.url}/`, maxPages: 2, excludes: [], viewports: [1440] } }),
          { checks: [warningCheck], log: silentLogger, browser },
        );
        expect(outcome.warnings).toEqual([
          `link ${site.url}/bye redirects to the excluded path /logout; not visited`,
          'page limit reached: checked 2 pages and found at least 1 more; raise it with --max-pages <n> (up to 1000)',
          '/@1440: saw /',
          '/a@1440: saw /a',
        ]);
        expect(outcome.excludedPaths).toEqual(['/logout']); // the landing path of /bye, which an exclude glob kept the crawl from visiting
        expect(outcome.skippedPaths).toBeUndefined(); // an anonymous crawl has no safety list
      } finally {
        await site.close();
      }
    });

    // D304: an excluded pathname can hold a token (an unsubscribe or reset link): it is masked where it is recorded, and
    // each place that records one is held by its own test, because a dropped mask at one of them leaves the rest green
    describe('a token in an excluded path is masked wherever the run names the path', () => {
      // a UUID as written, hyphens in: its longest run of letters and digits is 12
      const token = () => randomUUID();
      /** The crawl of `/` of `site`; `plan` and `crawl` are the exclude globs the page pass and the admission each see. */
      const crawlOf = async (site: TestServer, passExcludes: string[], crawlExcludes: string[]) => {
        await fresh();
        return executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, excludes: passExcludes, crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: crawlExcludes, viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
      };

      it('a link the page pass drops for an exclude glob is named as /members/REDACTED', async () => {
        const t = token();
        expect(t).toHaveLength(36);
        const site = await startServer({ routes: { '/': page('Home', `<a href="/members/${t}">m</a> <a href="/about">about</a>`), '/about': page('About') } });
        try {
          const outcome = await crawlOf(site, ['/members/**'], ['/members/**']);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']); // positive control: the crawl ran
          expect(site.requests.map((q) => q.url)).not.toContain(`/members/${t}`);
          expect(outcome.excludedPaths).toEqual(['/members/REDACTED']);
          expect(JSON.stringify(outcome)).not.toContain(t);
        } finally {
          await site.close();
        }
      });

      it('a link that only the crawl exclude list matches (admission) is named as /members/REDACTED', async () => {
        const t = token();
        const site = await startServer({ routes: { '/': page('Home', `<a href="/members/${t}">m</a> <a href="/about">about</a>`), '/about': page('About') } });
        try {
          const outcome = await crawlOf(site, [], ['/members/**']);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']);
          expect(site.requests.map((q) => q.url)).not.toContain(`/members/${t}`);
          expect(outcome.excludedPaths).toEqual(['/members/REDACTED']);
          expect(JSON.stringify(outcome)).not.toContain(t);
        } finally {
          await site.close();
        }
      });

      it('a link redirected to an excluded path is named with both paths masked, in the warning and in excludedPaths', async () => {
        const [from, to] = [token(), token()];
        const site = await startServer({
          routes: {
            '/': page('Home', `<a href="/${from}">go</a> <a href="/about">about</a>`),
            [`/${from}`]: respond.redirect(`/members/${to}`),
            [`/members/${to}`]: page('Members'),
            '/about': page('About'),
          },
        });
        try {
          const outcome = await crawlOf(site, [], ['/members/**']);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']);
          expect(outcome.warnings).toEqual([`link ${site.url}/REDACTED redirects to the excluded path /members/REDACTED; not visited`]);
          expect(outcome.excludedPaths).toEqual(['/members/REDACTED']);
          const text = JSON.stringify(outcome);
          expect(text).not.toContain(from);
          expect(text).not.toContain(to);
        } finally {
          await site.close();
        }
      });

      it('a start URL that is itself excluded, or that lands on an excluded path, is an InfraError with the path masked', async () => {
        const [start, landed] = [token(), token()];
        const site = await startServer({
          routes: { [`/members/${start}`]: page('Start'), '/bye': respond.redirect(`/members/${landed}`), [`/members/${landed}`]: page('Members') },
        });
        try {
          await fresh();
          const run = (path: string) =>
            executeRun(
              basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}${path}`, maxPages: 5, excludes: ['/members/**'], viewports: [1440] } }),
              { checks: [], log: silentLogger, browser },
            ).catch((e: unknown) => e);
          const excluded = await run(`/members/${start}`);
          expect(excluded).toBeInstanceOf(InfraError);
          expect((excluded as Error).message).toBe(
            `cannot crawl ${site.url}/members/${start}: the start path /members/REDACTED is excluded (a built-in exclude or crawl.exclude), so no page would be visited`,
          );
          const redirected = await run('/bye');
          expect(redirected).toBeInstanceOf(InfraError);
          expect((redirected as Error).message).toBe(
            `cannot crawl ${site.url}/bye: it lands on /members/REDACTED, which is excluded (a built-in exclude or crawl.exclude), so no page would be visited`,
          );
          expect((redirected as Error).message).not.toContain(landed);
        } finally {
          await site.close();
        }
      });
    });
  });

  describe('a check that did not complete is never a pass (D140)', () => {
    const meta: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: 'http://localhost', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
    /** A check that either throws in `where` or finishes cleanly, and records which hooks ran. */
    const check = (id: CheckPlugin['id'], throwIn: 'collect' | 'evaluate' | null, ran: string[]): CheckPlugin => ({
      id,
      listener: false,
      create: () => ({
        async setup() {},
        async collect() {
          ran.push(`${id}:collect`);
          if (throwIn === 'collect') throw new Error(`${id} blew up`);
        },
        async evaluate() {
          ran.push(`${id}:evaluate`);
          if (throwIn === 'evaluate') throw new Error(`${id} blew up`);
          return [];
        },
      }),
    });
    const runSpec = async (checks: CheckPlugin[], status: 'approved' | 'draft') => {
      await fresh();
      const a = mkSpec('a', `route: /a\npurpose: p\nstatus: ${status}`);
      const outcome = await executeRun(
        basePlan({ targets: [{ spec: a, url: '/a', viewports: [375, 1440], flowViewport: null }] }),
        { checks, log: silentLogger, browser },
      );
      return { outcome, report: buildReport(outcome, meta, { baseline: null, specs: [a] }) };
    };

    it.each(['collect', 'evaluate'] as const)('a throwing collector marks the check incomplete and exits 3 (throws in %s)', async (where) => {
      const ran: string[] = [];
      const { outcome, report } = await runSpec([check('overflow', where, ran), check('console', null, ran)], 'approved');
      // the passing check ran beside the throwing one, and only the throwing one is incomplete
      expect(ran).toContain('console:evaluate');
      expect(outcome.pages.map((p) => [p.viewport, p.incomplete])).toEqual([[375, ['overflow']], [1440, ['overflow']]]);
      expect(outcome.warnings.join('\n')).toContain(`overflow failed during ${where}`);
      expect(report.summary).toMatchObject({ gating: 0, exitCode: 3 });
      expect(exitCodeFor(report)).toBe(3);
    });

    it('a clean page with all checks complete still exits 0', async () => {
      const { outcome, report } = await runSpec([check('overflow', null, []), check('console', null, [])], 'approved');
      expect(outcome.pages).toHaveLength(2);
      expect(outcome.pages.every((p) => p.incomplete === undefined)).toBe(true);
      expect(report.summary.exitCode).toBe(0);
    });

    it('an incomplete check on a draft spec page does not change the exit code', async () => {
      const { outcome, report } = await runSpec([check('overflow', 'collect', [])], 'draft');
      expect(outcome.pages.map((p) => p.incomplete)).toEqual([['overflow'], ['overflow']]);
      expect(report.pages.map((p) => p.incomplete)).toEqual([undefined, undefined]);
      expect(outcome.warnings.join('\n')).toContain('overflow failed during collect');
      expect(report.summary.exitCode).toBe(0);
    });
  });
});
