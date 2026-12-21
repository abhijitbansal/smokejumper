import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import { blockNonLoopback } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { CheckContext, CheckPlugin, LinkStatusCache, PagePassInput, RawFinding } from '../src/index';

export const pagesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');
export const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };

export function stubCheck(opts: {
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

/** The server of the page pass tests: the fixture pages, a tick endpoint and a page that polls for 6500 ms. */
export const startPagePassServer = (): Promise<TestServer> =>
  startServer({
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

/**
 * Builds the input of a page pass at /basic. `ctx` reads the browser and server a test file set up; `onRunDir` hands
 * the run directory of each pass back to the test file, which reads it in its assertions.
 */
export const createInput =
  (ctx: () => { browser: Browser; server: TestServer }, onRunDir: (dir: string) => void = () => undefined) =>
  async (over: Partial<PagePassInput> & { checks: CheckPlugin[] }): Promise<PagePassInput> => {
    const runDir = await makeTempDir('sj-pass-');
    onRunDir(runDir);
    const { browser, server } = ctx();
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
