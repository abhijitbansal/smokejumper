import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request as pwRequest, type APIRequestContext, type Browser } from 'playwright';
import type { ChecksConfig, HttpOptions } from '@smokejumper/spec';
import { createLinkStatusCache, isDestructivePath, runPagePass, type CheckPlugin, type LinkStatusCache, type PagePassResult, type PerfContext, type SecurityContext } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { frontHttps } from '../../../test/helpers/https-front';
import { startServer, type ServerOptions, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';

export const pagesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');

export interface RunOptions {
  path: string;
  width?: number;
  checks: CheckPlugin[];
  checksConfig?: ChecksConfig;
  devServer?: boolean;
  excludes?: string[];
  apiOrigins?: string[];
  /** Config `loginPaths`; absent means the default list. */
  loginPaths?: string[];
  /** A saved sign-in and `http` access of the pass, as `run.ts` hands them over. */
  storageState?: string;
  http?: HttpOptions;
  /** Thresholds and viewport role handed to the `perf` check; absent means the check gets none. */
  perf?: PerfContext;
  /** Rule switches handed to the `security` check; absent means every rule is on. */
  security?: SecurityContext;
  /** `checks.a11y` of the config, handed to the `a11y` check; absent means the default (nothing gates). */
  a11y?: { gate: boolean };
  /** Open the page as `https://localhost:<port>`, served from the same plain server (`frontHttps`). */
  https?: boolean;
  server?: TestServer;
  /**
   * Open the page as `http://<publicHost>`, a public name that is never looked up: every request to it is answered from the
   * loopback server. `links` then answers for its link probes, which leave the browser.
   */
  publicHost?: string;
  links?: LinkStatusCache;
  /**
   * A name under `.localhost` that the page may load from: the browser finds it on this machine, and it is another site
   * than the page's own, which `localhost` and `127.0.0.1` are not.
   */
  otherSite?: string;
  /** The pass carries credentials (a saved sign-in, http access): destructive paths are never requested, and its link probe skips them as `run.ts` makes it do. */
  guardDestructive?: boolean;
  timeouts?: { navigationMs?: number; networkIdleMs?: number; settleMs?: number; readMs?: number; logReadMs?: number };
}

export interface Env {
  browser: Browser;
  server: TestServer;
  /** `runDir` is where the pass wrote `requests/<key>.json`, for a test that reads the request log back. */
  run(opts: RunOptions): Promise<PagePassResult & { runDir: string }>;
  close(): Promise<void>;
}

export async function createEnv(serverOpts: Partial<ServerOptions> = {}): Promise<Env> {
  const browser = await connectBrowser();
  const server = await startServer({ dir: pagesDir, ...serverOpts });
  const api: APIRequestContext = await pwRequest.newContext();
  const links = createLinkStatusCache(api);
  const guardedLinks = createLinkStatusCache(api, { skip: (u) => isDestructivePath(u.pathname) });
  return {
    browser,
    server,
    async run(opts) {
      const width = opts.width ?? 1440;
      const target = opts.server ?? server;
      const runDir = await makeTempDir('sj-check-');
      const result = await runPagePass({
        browser,
        route: opts.path.split('?')[0] as string,
        url: `${opts.publicHost !== undefined ? `http://${opts.publicHost}` : opts.https ? `https://localhost:${target.port}` : target.url}${opts.path}`,
        width,
        checks: opts.checks,
        ...(opts.checksConfig ? { checksConfig: opts.checksConfig } : {}),
        devServer: opts.devServer ?? false,
        links: opts.links ?? (opts.guardDestructive === true ? guardedLinks : links),
        ...(opts.guardDestructive === true ? { guardDestructive: true } : {}),
        excludes: opts.excludes ?? [],
        ...(opts.apiOrigins ? { apiOrigins: opts.apiOrigins } : {}),
        ...(opts.loginPaths ? { loginPaths: opts.loginPaths } : {}),
        ...(opts.storageState !== undefined ? { storageState: opts.storageState } : {}),
        ...(opts.http ? { http: opts.http } : {}),
        ...(opts.perf ? { perf: opts.perf } : {}),
        ...(opts.security ? { security: opts.security } : {}),
        ...(opts.a11y ? { a11y: opts.a11y } : {}),
        runDir,
        key: `test@${width}`,
        timeouts: opts.timeouts ?? { networkIdleMs: 2000, settleMs: 100 },
        onContext: async (context) => {
          await blockNonLoopback(context);
          // the route added last is asked first
          if (opts.otherSite !== undefined) await context.route(`http://${opts.otherSite}:*/**`, (route) => route.continue());
          if (opts.https) await frontHttps(context, target.port);
          if (opts.publicHost !== undefined) {
            await context.route(`http://${opts.publicHost}/**`, async (route) => {
              const { pathname, search } = new URL(route.request().url());
              await route.fulfill({ response: await route.fetch({ url: `${target.url}${pathname}${search}`, maxRedirects: 0 }) });
            });
          }
        },
      });
      return { ...result, runDir };
    },
    async close() {
      await api.dispose();
      await browser.close();
      await server.close();
    },
  };
}

export function summarize(result: PagePassResult) {
  return result.findings.map((f) => ({
    check: f.checkId,
    severity: f.severity,
    gating: f.gating,
    target: f.target,
    selector: f.selector,
    suppressed: f.suppressedBy !== undefined,
  }));
}
