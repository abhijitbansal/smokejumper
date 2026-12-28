// Loopback servers only: the outside names are made up and resolved by the test. The browser follows none of them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRun, silentLogger, type CheckPlugin, type RunPlan } from '@smokejumper/core';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { Network } from '../src/outside-dns';
import { outsideLinksCheck } from '../src/outside-links';
import { pagesDir } from './helpers';

const network: Network = {
  resolve: async (name) => {
    if (name === 'gone.example.org') throw Object.assign(new Error('no such name'), { code: 'ENOTFOUND' });
    return ['127.0.0.1'];
  },
  allowed: (ip) => ip === '127.0.0.1',
};

let browser: Browser;
let other: TestServer;
let app: TestServer;

beforeAll(async () => {
  browser = await connectBrowser();
  other = await startServer({
    routes: {
      '/removed': respond.status(410),
      '/live': respond.status(200),
      '/moved': respond.redirect('/live', 301),
      'HEAD /get-only': respond.status(405),
      'GET /get-only': respond.status(200),
      '/members': respond.status(403),
    },
  });
  const fixture = (name: string) => readFileSync(join(pagesDir, name), 'utf8').replaceAll('OUTSIDE_PORT', String(other.port));
  const pages = Object.fromEntries(['/outside-links-dead.html', '/outside-links-ok.html'].map((path) => [path, respond.cookie('session', 'abc', respond.html(fixture(path.slice(1))))]));
  app = await startServer({ routes: pages });
});
afterAll(async () => {
  await browser.close();
  await app.close();
  await other.close();
});

async function crawl(check: CheckPlugin, extra: Partial<RunPlan> = {}) {
  other.requests.length = 0;
  const start = `${app.url}/outside-links-dead.html`;
  const plan: RunPlan = {
    mode: 'crawl',
    baseURL: start,
    targets: [],
    specs: [],
    crawl: { startURL: start, maxPages: 5, excludes: [], viewports: [375, 1440] },
    excludes: [],
    concurrency: 2,
    devServer: false,
    runDir: await makeTempDir('sj-outside-'),
    deadline: Date.now() + 60_000,
    ...extra,
  };
  return executeRun(plan, { checks: [check], log: silentLogger, browser });
}

describe('outside-links', () => {
  it('reports each dead link of the crawled pages once a run, and nothing about the links that are fine', async () => {
    const outcome = await crawl(outsideLinksCheck({ network, enabledByConfig: true }));

    const port = other.port;
    expect(outcome.findings.filter((f) => f.viewport === 375).map((f) => [f.route, f.target, f.details])).toEqual([
      ['/outside-links-dead.html', `docs.example.org:${port}/old-guide`, { ruleId: 'dead-link', url: `http://docs.example.org:${port}/old-guide`, status: 404, routes: ['/outside-links-dead.html'], texts: ['The old guide'] }],
      ['/outside-links-dead.html', 'gone.example.org/', { ruleId: 'dead-link', url: 'http://gone.example.org/', routes: ['/outside-links-dead.html'], texts: ['Our partner'] }],
      ['/outside-links-dead.html', `docs.example.org:${port}/removed`, { ruleId: 'dead-link', url: `http://docs.example.org:${port}/removed`, status: 410, routes: ['/outside-links-dead.html'], texts: ['Release notes'] }],
    ]);
    expect(outcome.findings.map((f) => f.viewport).sort((a, b) => a - b)).toEqual([375, 375, 375, 1440, 1440, 1440]);
    expect(outcome.findings.every((f) => !f.gating && f.selector !== undefined)).toBe(true);
    expect(outcome.warnings).toEqual(['outside-links did not check 4 of 10 outside addresses (never requested: 3, refused the request: 1)']);
    expect(outcome.looked?.checks).toEqual(['outside-links']);
    expect(outcome.looked?.unchecked).toEqual(
      [`http://files.example.org:${port}/logout`, `http://files.example.org:${port}/members`, `http://files.example.org:${port}/unsubscribe`, `http://localhost:${port}/old-guide`].sort(),
    );
    expect(other.requests.map((r) => `${r.method} ${r.url}`).sort()).toEqual(
      ['GET /get-only', 'GET /old-guide', 'HEAD /get-only', 'HEAD /live', 'HEAD /live', 'HEAD /members', 'HEAD /moved', 'HEAD /old-guide', 'HEAD /removed'].sort(),
    );
    expect(other.requests.filter((r) => 'cookie' in r.headers || 'authorization' in r.headers || 'referer' in r.headers)).toEqual([]);
  });

  it('asks nothing of an app on this machine that the config did not turn on, and says so', async () => {
    const outcome = await crawl(outsideLinksCheck({ network }));

    expect(outcome.findings).toEqual([]);
    expect(outcome.warnings).toEqual(['outside-links was off: the app is on this machine or a private network. checks.outside-links.enabled: true turns it on. Not checked: 10 outside addresses']);
    expect(outcome.looked?.checks).toEqual([]);
    expect(other.requests).toEqual([]);
  });

  it('asks nothing in a run that sends configured HTTP access', async () => {
    const outcome = await crawl(outsideLinksCheck({ network, enabledByConfig: true }), { http: { headers: { 'x-preview': 'secret-value' } } });

    expect(outcome.findings).toEqual([]);
    expect(outcome.warnings.filter((w) => w.startsWith('outside-links'))).toEqual([
      'outside-links was off: the run signs in or sends configured HTTP access, and the links of such pages may be private. Not checked: 10 outside addresses',
    ]);
    expect(other.requests).toEqual([]);
  });
});
