// A page whose connection broke is asked for again once the other pages of the round are done (D633): one lost connection of
// the computer that runs the tool is no fault of the site.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRun, silentLogger, type CheckPlugin, type RunPlan } from '../src/index';
import { connectBrowser } from '../../../test/helpers/browser';
import { startServer, type RouteHandler } from '../../../test/helpers/static-server';
import { basePlanOf, freshRunDir, mkSpecIn, page } from './run-harness';

let browser: Browser;
beforeAll(async () => {
  browser = await connectBrowser();
});
afterAll(() => browser.close());

/** Breaks the connection the first `times` times a document is asked for, then answers with the page. */
function breaks(times: number, then: RouteHandler) {
  let asked = 0;
  const route: RouteHandler = (req, res) => {
    // a crawl asks for the head of a link before it loads the page: that one is answered
    if (req.method === 'HEAD' || req.headers['sec-fetch-dest'] !== 'document') return then(req, res);
    asked++;
    if (asked <= times) return void req.socket.destroy();
    return then(req, res);
  };
  return { route, asked: () => asked };
}

/** What `broken-links` reports of a link with no answer: `core` may not import the check. */
const linkCheck: CheckPlugin = {
  id: 'broken-links',
  listener: false,
  create: (ctx) => ({
    async setup() {},
    async collect() {},
    async evaluate() {
      const url = `${ctx.origin}/shaky`;
      const { status, error } = await ctx.links.check(url);
      return status === null ? [{ checkId: 'broken-links', target: 'link:/shaky', severity: 'medium', gating: true, message: 'lost', details: { url, status, error } }] : [];
    },
  }),
};

const site = (routes: Record<string, RouteHandler>) => startServer({ routes: { '/': page('Home', Object.keys(routes).map((path) => `<a href="${path}">${path}</a>`).join(' ')), ...routes } });

async function crawl(url: string, over: Partial<RunPlan> = {}, checks: CheckPlugin[] = []) {
  const plan = basePlanOf({ url } as Parameters<typeof basePlanOf>[0], await freshRunDir(), { mode: 'crawl', crawl: { startURL: `${url}/`, maxPages: 10, excludes: [], viewports: [1440] }, ...over });
  return executeRun(plan, { checks, log: silentLogger, browser });
}
const found = (outcome: Awaited<ReturnType<typeof executeRun>>) => outcome.findings.map((f) => [f.route, f.checkId, f.gating]);
const statuses = (outcome: Awaited<ReturnType<typeof executeRun>>) => outcome.pages.map((p) => [p.route, p.viewport, p.status]);

describe('a page whose connection broke', () => {
  it('is loaded once the others are done, with its links, and is no fault then; the run says it needed that', async () => {
    const lost = breaks(2, page('Lost', '<a href="/behind">behind</a>'));
    const server = await site({ '/a': page('A'), '/lost': lost.route });
    try {
      const outcome = await crawl(server.url);
      expect(found(outcome)).toEqual([]);
      expect(statuses(outcome)).toContainEqual(['/lost', 1440, 200]);
      expect(outcome.warnings.join('\n')).toMatch(/\/lost@1440: did not load at first, and answered when it was asked for again: .*net::ERR_/);
      // its link was followed: the crawl asked for the page behind it
      expect(server.requests.some((r) => r.url === '/behind')).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('is reported once when it is lost again', async () => {
    const gone = breaks(Number.POSITIVE_INFINITY, page('Gone'));
    const server = await site({ '/a': page('A'), '/gone': gone.route });
    try {
      const outcome = await crawl(server.url);
      expect(found(outcome)).toEqual([['/gone', 'page', true]]);
      expect(statuses(outcome).filter(([route]) => route === '/gone')).toEqual([['/gone', 1440, null]]);
      expect(gone.asked()).toBe(4); // two tries, each with its own retry
    } finally {
      await server.close();
    }
  });

  it('is not asked for again when no page of the run loaded: the app is down', async () => {
    const down = breaks(Number.POSITIVE_INFINITY, page('Home'));
    const server = await startServer({ routes: { '/': down.route } });
    try {
      const root = await freshRunDir();
      const spec = mkSpecIn(root, 'home', 'route: /\npurpose: p\nstatus: approved');
      const outcome = await executeRun(basePlanOf(server, root, { specs: [spec], targets: [{ spec, url: '/', viewports: [1440], flowViewport: null }] }), { checks: [], log: silentLogger, browser });
      expect(found(outcome)).toEqual([['/', 'page', true]]);
      expect(down.asked()).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('gives up after three addresses that stay lost, and reports the others as they were', async () => {
    const lost = ['/l1', '/l2', '/l3', '/l4', '/l5'].map((path) => [path, breaks(Number.POSITIVE_INFINITY, page(path))] as const);
    const server = await site({ '/a': page('A'), ...Object.fromEntries(lost.map(([path, b]) => [path, b.route])) });
    try {
      const outcome = await crawl(server.url);
      expect(found(outcome).map(([route]) => route).sort()).toEqual(['/l1', '/l2', '/l3', '/l4', '/l5']);
      expect(lost.reduce((sum, [, b]) => sum + b.asked(), 0)).toBe(5 * 2 + 3 * 2);
    } finally {
      await server.close();
    }
  });

  it('is asked for again in a run of specs too', async () => {
    const lost = breaks(2, page('Lost'));
    const server = await site({ '/a': page('A'), '/lost': lost.route });
    try {
      const root = await freshRunDir();
      const specs = ['/a', '/lost'].map((route, i) => mkSpecIn(root, `s${i}`, `route: ${route}\npurpose: p\nstatus: approved`));
      const outcome = await executeRun(basePlanOf(server, root, { specs, targets: specs.map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null })) }), { checks: [], log: silentLogger, browser });
      expect(found(outcome)).toEqual([]);
      expect(statuses(outcome)).toEqual([['/a', 1440, 200], ['/lost', 1440, 200]]);
    } finally {
      await server.close();
    }
  });

  it('is asked for again when it carries credentials, which ask for it by hand first', async () => {
    let asked = 0;
    const guarded: RouteHandler = (req, res) => {
      asked++;
      // the HEAD and the GET of the request by hand
      if (asked <= 2) return void req.socket.destroy();
      return page('Guarded')(req, res);
    };
    const server = await site({ '/a': page('A'), '/guarded': guarded });
    try {
      const root = await freshRunDir();
      const specs = ['/a', '/guarded'].map((route, i) => mkSpecIn(root, `s${i}`, `route: ${route}\npurpose: p\nstatus: approved`));
      const outcome = await executeRun(
        basePlanOf(server, root, { specs, http: { headers: { 'x-preview': 'yes' } }, targets: specs.map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null })) }),
        { checks: [], log: silentLogger, browser },
      );
      expect(found(outcome)).toEqual([]);
      expect(statuses(outcome)).toContainEqual(['/guarded', 1440, 200]);
    } finally {
      await server.close();
    }
  });
});

describe('a link whose connection broke', () => {
  it.each([
    ['is no broken link when it answers at the end of the run', 2, []],
    ['is reported when it stays lost', Number.POSITIVE_INFINITY, [['/', 'broken-links', true]]],
  ])('%s', async (_name, times, expected) => {
    let asked = 0;
    const server = await startServer({
      routes: {
        '/': page('Home', '<a href="/shaky">shaky</a>'),
        '/shaky': (req, res) => (++asked <= times ? void req.socket.destroy() : page('Shaky')(req, res)),
      },
    });
    try {
      const root = await freshRunDir();
      const spec = mkSpecIn(root, 'home', 'route: /\npurpose: p\nstatus: approved');
      const outcome = await executeRun(basePlanOf(server, root, { specs: [spec], targets: [{ spec, url: '/', viewports: [1440], flowViewport: null }] }), { checks: [linkCheck], log: silentLogger, browser });
      expect(found(outcome)).toEqual(expected);
      expect(outcome.warnings.some((w) => w.startsWith('1 link was not reached at first'))).toBe(expected.length === 0);
    } finally {
      await server.close();
    }
  });

  it('is visited by a crawl all the same', async () => {
    let asked = 0;
    const server = await startServer({
      routes: {
        '/': page('Home', '<a href="/shaky">shaky</a>'),
        '/shaky': (req, res) => (++asked <= 2 ? void req.socket.destroy() : page('Shaky')(req, res)),
      },
    });
    try {
      const outcome = await crawl(server.url, {}, [linkCheck]);
      expect(statuses(outcome)).toEqual([['/', 1440, 200], ['/shaky', 1440, 200]]);
      expect(found(outcome)).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
