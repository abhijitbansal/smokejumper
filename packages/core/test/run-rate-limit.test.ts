// A crawl whose start URL answers 429 says what that means and what to do; every other status is said as it was. The
// probe of the start URL is real, against a loopback server; no page is loaded.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger } from '../src/index';
import { freshRunDir } from './run-harness';

let site: TestServer;

beforeAll(async () => {
  site = await startServer({
    routes: {
      '/busy': (_req, res) => void res.writeHead(429, { 'content-type': 'text/html' }).end('<title>Slow down</title>'),
      '/busy-text': (_req, res) => void res.writeHead(429, { 'content-type': 'text/plain' }).end('slow down'),
      '/down': (_req, res) => void res.writeHead(503, { 'content-type': 'text/plain' }).end('down'),
    },
  });
});
afterAll(async () => {
  await site.close();
});

/** The message of a crawl from `path` that has no page to start on. */
async function refusalOf(path: string): Promise<string> {
  const startURL = `${site.url}${path}`;
  const plan = {
    mode: 'crawl' as const, baseURL: site.url, targets: [], specs: [], excludes: [], concurrency: 1, devServer: false,
    runDir: await freshRunDir(), deadline: Date.now() + 60_000, crawl: { startURL, maxPages: 10, excludes: [], viewports: [1440] },
  };
  return executeRun(plan, { checks: [], log: silentLogger, browser: {} as Browser }).then(
    () => 'the crawl did not fail',
    (error: Error) => error.message,
  );
}

const LIMITED = 'the site limits requests: wait, then run it again with "concurrency: 1" in smokejumper.config.yaml';

describe('a crawl whose start URL has no page', () => {
  it.each(['/busy', '/busy-text'])('says that the site limits requests and what to do, for a 429 on %s', async (path) => {
    expect(await refusalOf(path)).toBe(`cannot crawl ${site.url}${path}: status 429; ${LIMITED}`);
  });

  it('says only the status of any other answer', async () => {
    expect(await refusalOf('/down')).toBe(`cannot crawl ${site.url}/down: status 503 (not HTML)`);
  });
});
