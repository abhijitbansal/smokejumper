// What `outside-links` says once a run is over. Loopback servers only: the outside names are made up and resolved here.
import { afterEach, describe, expect, it } from 'vitest';
import type { Suppression } from '@smokejumper/spec';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import type { Network } from '../src/outside-dns';
import { judgeOutside, linkFact, type LinkedPage, type OutsideSettings } from '../src/outside-run';

const servers: TestServer[] = [];
afterEach(async () => void (await Promise.all(servers.splice(0).map((server) => server.close()))));

async function serve(routes: Record<string, RouteHandler>): Promise<TestServer> {
  const server = await startServer({ routes });
  servers.push(server);
  return server;
}

const network: Network = {
  resolve: async (name) => {
    if (name === 'gone.example.org') throw Object.assign(new Error('no such name'), { code: 'ENOTFOUND' });
    return ['127.0.0.1'];
  },
  allowed: (ip) => ip === '127.0.0.1',
};
const settings = (extra: OutsideSettings = {}): OutsideSettings => ({ network, ...extra });

/** A page of an app on a public name, which is the case in which the check is on without a word of the config. */
function page(route: string, hrefs: string[], extra: Partial<LinkedPage> = {}): LinkedPage {
  const links = hrefs.map((href, i) => ({ href, text: `link ${i + 1}`, selector: `a:nth-of-type(${i + 1})` }));
  return { route, url: `https://app.example.org${route}`, width: 1440, signedIn: false, links, ...extra };
}

const judge = (pages: LinkedPage[], extra: OutsideSettings = {}, excludes: string[] = []) =>
  judgeOutside({ pages: pages.map((p) => ({ facts: [linkFact(p)] })), excludes, deadline: Date.now() + 60_000 }, settings(extra));

const outside = (server: TestServer, path: string): string => `http://docs.example.org:${server.port}${path}`;

describe('judgeOutside', () => {
  it('makes one finding for a dead address, on the first route that links to it, naming every page and link text', async () => {
    const server = await serve({ '/ok': respond.status(200) });
    const dead = outside(server, '/dead?page=2');

    const out = await judge([
      page('/pricing', [dead]),
      page('/about', [outside(server, '/ok'), `${dead}#install`]),
      page('/about', [outside(server, '/ok'), `${dead}#usage`], { width: 375 }),
    ]);

    const finding = {
      checkId: 'outside-links',
      severity: 'medium',
      gating: false,
      message: `A link to another site is dead: ${dead} answers 404 (link text "link 2" on /about; "link 1" on /pricing)`,
      target: `docs.example.org:${server.port}/dead?page=2`,
      selector: 'a:nth-of-type(2)',
      details: { ruleId: 'dead-link', url: dead, status: 404, routes: ['/about', '/pricing'], texts: ['link 2', 'link 1'] },
      route: '/about',
      url: 'https://app.example.org/about',
      evidence: {},
    };
    expect(out).toEqual({ findings: [{ ...finding, viewport: 375 }, { ...finding, viewport: 1440 }], warnings: [] });
  });

  it('asks each address once a run, whatever its fragment and however many pages link to it', async () => {
    const server = await serve({ '/a': respond.status(200) });

    await judge([page('/', [outside(server, '/a#x'), outside(server, '/a#y')]), page('/b', [outside(server, '/a')])]);

    expect(server.requests.map((request) => `${request.method} ${request.url}`)).toEqual(['HEAD /a']);
  });

  it('says that a host name does not exist', async () => {
    const out = await judge([page('/', ['https://gone.example.org/start'])]);

    expect(out.findings.map((f) => [f.message, f.details])).toEqual([
      [
        'A link to another site is dead: the host name of https://gone.example.org/start does not exist (link text "link 1" on /)',
        { ruleId: 'dead-link', url: 'https://gone.example.org/start', routes: ['/'], texts: ['link 1'] },
      ],
    ]);
  });

  it('counts what it did not check, by reason, and names the addresses for compare', async () => {
    const server = await serve({ '/refused': respond.status(403), '/broken': respond.status(500), '/ok': respond.status(200) });
    const hrefs = [
      outside(server, '/ok'),
      outside(server, '/refused'),
      outside(server, '/broken'),
      outside(server, '/unsubscribe'),
      outside(server, '/join?token=9f3c1d5e7a2b4c6d'),
      'http://192.168.1.1/router',
      outside(server, '/admin/x'),
    ];

    const out = await judge([page('/', hrefs)], {}, ['/admin/**']);

    expect(out.findings).toEqual([]);
    expect(out.warnings).toEqual(['outside-links did not check 6 of 7 outside addresses (never requested: 4, refused the request: 1, answered a server error: 1)']);
    expect(out.unchecked).toEqual([
      'http://192.168.1.1/router',
      outside(server, '/admin/x'),
      outside(server, '/broken'),
      outside(server, '/join?token=REDACTED'),
      outside(server, '/refused'),
      outside(server, '/unsubscribe'),
    ]);
    expect(server.requests.map((request) => request.url).sort()).toEqual(['/broken', '/ok', '/refused']);
  });

  it('does not ask an address whose path holds a secret, and does not write the secret', async () => {
    const server = await serve({});

    const out = await judge([page('/', [outside(server, '/invite/9f3c1d5e7a2b4c6d8e0f1a3b5c7d9e1f')])]);

    expect(server.requests).toEqual([]);
    expect(out.unchecked).toEqual([outside(server, '/invite/REDACTED')]);
    expect(JSON.stringify(out)).not.toContain('9f3c1d5e7a2b4c6d8e0f1a3b5c7d9e1f');
  });

  it('checks 100 addresses and says how many it left out', async () => {
    const server = await serve({ '/p': respond.status(200) });
    const hrefs = Array.from({ length: 102 }, (_, i) => `http://h${i % 9}.example.org:${server.port}/p?n=${i}`);

    const out = await judge([page('/', hrefs)]);

    expect(server.requests).toHaveLength(100);
    expect(out.warnings).toEqual(['outside-links did not check 2 of 102 outside addresses (past the limit of 100 a run: 2)']);
    expect(out.unchecked).toEqual([hrefs[100], hrefs[101]].sort());
  });

  it('stays off for a run that signs in, even with the config’s yes', async () => {
    const server = await serve({});
    const pages = [page('/', [outside(server, '/a'), outside(server, '/b')]), page('/me', [outside(server, '/a')], { signedIn: true })];

    const out = await judge(pages, { enabledByConfig: true });

    expect(out).toEqual({
      findings: [],
      off: true,
      warnings: ['outside-links was off: the run signs in or sends configured HTTP access, and the links of such pages may be private. Not checked: 2 outside addresses'],
    });
    expect(server.requests).toEqual([]);
  });

  it.each([
    ['a loopback address', 'http://127.0.0.1:3000'],
    ['localhost', 'http://localhost:3000'],
    ['a private address', 'http://192.168.0.10'],
    ['a name of a private network', 'http://shop.internal'],
  ])('stays off for an app on %s unless the config turns it on', async (_what, origin) => {
    const server = await serve({});
    const pages = [page('/', [outside(server, '/dead')], { url: `${origin}/` })];

    const off = await judge(pages);
    expect(off).toEqual({
      findings: [],
      off: true,
      warnings: ['outside-links was off: the app is on this machine or a private network. checks.outside-links.enabled: true turns it on. Not checked: 1 outside address'],
    });
    expect(server.requests).toEqual([]);

    const on = await judge(pages, { enabledByConfig: true });
    expect(on.findings).toHaveLength(1);
  });

  it('stays off for an app whose public name resolves to a private address', async () => {
    const server = await serve({});
    const inside: Network = { ...network, resolve: async (name) => (name === 'app.example.org' ? ['10.0.0.5'] : ['127.0.0.1']) };

    const out = await judge([page('/', [outside(server, '/dead')])], { network: inside });

    expect(out.off).toBe(true);
    expect(server.requests).toEqual([]);
  });

  it('says nothing about being off when the pages link to no other site', async () => {
    expect(await judge([page('/', [], { url: 'http://127.0.0.1:3000/' })])).toEqual({ findings: [], off: true, warnings: [] });
    expect(await judge([page('/', [])])).toEqual({ findings: [], warnings: [] });
  });

  it('lists a finding as ignored only when every page that links to it has a matching pattern', async () => {
    const server = await serve({});
    const rule: Suppression = { pattern: 'docs.example.org*/**', reason: 'moved' };
    const href = outside(server, '/dead');

    const every = await judge([page('/', [href], { ignore: [rule] }), page('/b', [href], { ignore: [rule] })]);
    const some = await judge([page('/', [href], { ignore: [rule] }), page('/b', [href])]);

    expect(every.findings.map((f) => f.suppressedBy)).toEqual([rule]);
    expect(some.findings.map((f) => f.suppressedBy)).toEqual([undefined]);
    expect(some.findings).toHaveLength(1);
  });
});
