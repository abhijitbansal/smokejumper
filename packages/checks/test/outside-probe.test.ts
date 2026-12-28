// Loopback servers only. The names are made up and resolved by the test, so no request and no DNS question leaves the machine.
import { afterEach, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { systemResolve, type Network } from '../src/outside-dns';
import { probeAll, probeAddress, type ProbeOptions } from '../src/outside-probe';

const RULES = { excludes: [], excludeQuery: [] };
const servers: TestServer[] = [];
afterEach(async () => void (await Promise.all(servers.splice(0).map((server) => server.close()))));

async function serve(routes: Record<string, RouteHandler>): Promise<TestServer> {
  const server = await startServer({ routes });
  servers.push(server);
  return server;
}

const failing = (code: string): Error => Object.assign(new Error(code), { code });

/** A network of made-up names, all on this machine; `127.0.0.1` alone may be reached. */
function loopback(names: Record<string, string[] | Error> = {}): Network {
  return {
    resolve: async (name) => {
      const found = names[name] ?? ['127.0.0.1'];
      if (found instanceof Error) throw found;
      return found;
    },
    allowed: (ip) => ip === '127.0.0.1',
  };
}

const options = (extra: Partial<ProbeOptions> = {}): ProbeOptions => ({ rules: RULES, network: loopback(), ...extra });
const at = (server: TestServer, path: string, host = 'site.example.org'): URL => new URL(`http://${host}:${server.port}${path}`);
const seen = (server: TestServer): string[] => server.requests.map((request) => `${request.method} ${request.url}`);
const byMethod = (head: number, get: number): Record<string, RouteHandler> => ({ 'HEAD /p': respond.status(head), 'GET /p': respond.status(get) });

describe('probeAddress', () => {
  it('asks once with HEAD, and sends no cookie, no sign-in and no referrer', async () => {
    const server = await serve({ '/p': respond.cookie('session', 'abc') });

    expect(await probeAddress(at(server, '/p?q=1'), options())).toEqual({ state: 'alive' });

    expect(seen(server)).toEqual(['HEAD /p?q=1']);
    expect(Object.keys(server.requests[0]!.headers).sort()).toEqual(['accept', 'connection', 'host', 'user-agent']);
    expect(server.requests[0]!.headers['user-agent']).toBe('smokejumper');
  });

  it.each([404, 405, 501])('asks again with GET when HEAD answers %i, and believes GET', async (status) => {
    const alive = await serve(byMethod(status, 200));
    const dead = await serve(byMethod(status, 404));

    expect(await probeAddress(at(alive, '/p'), options())).toEqual({ state: 'alive' });
    expect(await probeAddress(at(dead, '/p'), options())).toEqual({ state: 'dead', status: 404 });
    expect(seen(dead)).toEqual(['HEAD /p', 'GET /p']);
  });

  it('takes 410 for dead at once', async () => {
    const server = await serve({ '/p': respond.status(410) });

    expect(await probeAddress(at(server, '/p'), options())).toEqual({ state: 'dead', status: 410 });
    expect(seen(server)).toEqual(['HEAD /p']);
  });

  it.each([
    [401, 'refused'],
    [403, 'refused'],
    [429, 'refused'],
    [500, 'server-error'],
    [503, 'server-error'],
    [400, 'other'],
    [999, 'other'],
  ])('reads %i as not checked (%s)', async (status, why) => {
    const server = await serve({ '/p': respond.status(status) });

    expect(await probeAddress(at(server, '/p'), options())).toEqual({ state: 'not-checked', why });
  });

  it('reads 405 to GET too as a refusal', async () => {
    const server = await serve({ '/p': respond.status(405) });

    expect(await probeAddress(at(server, '/p'), options())).toEqual({ state: 'not-checked', why: 'refused' });
    expect(seen(server)).toEqual(['HEAD /p', 'GET /p']);
  });

  it('follows redirects by hand, without a referrer, to the answer at the end', async () => {
    const server = await serve({
      '/a': respond.redirect('/b', 301),
      '/b': respond.redirect('/c', 307),
      '/c': respond.status(200),
      '/gone': respond.redirect('/missing', 308),
    });

    expect(await probeAddress(at(server, '/a'), options())).toEqual({ state: 'alive' });
    expect(await probeAddress(at(server, '/gone'), options())).toEqual({ state: 'dead', status: 404 });

    expect(seen(server)).toEqual(['HEAD /a', 'HEAD /b', 'HEAD /c', 'HEAD /gone', 'HEAD /missing', 'GET /gone', 'GET /missing']);
    expect(server.requests.filter((request) => 'referer' in request.headers)).toEqual([]);
  });

  it('gives up after five redirects', async () => {
    const server = await serve({ '/loop': respond.redirect('/loop') });

    expect(await probeAddress(at(server, '/loop'), options())).toEqual({ state: 'not-checked', why: 'redirects' });
    expect(seen(server)).toHaveLength(6);
  });

  it.each([
    ['a private literal', 'http://10.0.0.1/admin'],
    ['the metadata address', 'http://169.254.169.254/latest/meta-data/'],
    ['a name that resolves to a private address', 'http://inside.example.org/'],
    ['a name with a public and a private address', 'http://both.example.org/'],
    ['a sign-out address', '/logout'],
    ['an address with a user', 'http://someone@site.example.org/'],
    ['an address with a token', '/next?token=abc'],
    ['another protocol', 'file:///etc/hosts'],
  ])('does not follow a redirect to %s', async (_what, location) => {
    const server = await serve({ '/p': respond.redirect(location) });
    const network = loopback({ 'inside.example.org': ['192.168.1.4'], 'both.example.org': ['127.0.0.1', '10.0.0.7'] });

    expect(await probeAddress(at(server, '/p'), options({ network }))).toEqual({ state: 'not-checked', why: 'never-requested' });
    expect(seen(server)).toEqual(['HEAD /p']);
  });

  it('asks a name that resolves to a private address nothing', async () => {
    const server = await serve({ '/p': respond.status(404) });
    const network = loopback({ 'site.example.org': ['127.0.0.1', '10.0.0.7'] });

    expect(await probeAddress(at(server, '/p'), options({ network }))).toEqual({ state: 'not-checked', why: 'never-requested' });
    expect(server.requests).toEqual([]);
  });

  it('asks this machine nothing without the test seam, by address or by name', async () => {
    const server = await serve({ '/p': respond.status(404) });
    // the names resolve here and nothing says which addresses may be reached, as in a run of a user
    const guarded: ProbeOptions = { rules: RULES, network: { resolve: loopback().resolve } };

    expect(await probeAddress(new URL(`http://127.0.0.1:${server.port}/p`), guarded)).toEqual({ state: 'not-checked', why: 'never-requested' });
    expect(await probeAddress(at(server, '/p'), guarded)).toEqual({ state: 'not-checked', why: 'never-requested' });
    expect(server.requests).toEqual([]);
  });

  it('reports a host name that does not exist', async () => {
    const network = loopback({ 'gone.example.org': failing('ENOTFOUND') });

    expect(await probeAddress(new URL('https://gone.example.org/x'), options({ network }))).toEqual({ state: 'dead', status: null });
  });

  it.each(['EAI_AGAIN', 'ETIMEOUT', 'ENODATA'])('reads a DNS failure of code %s as not checked', async (code) => {
    const network = loopback({ 'slow.example.org': failing(code) });

    expect(await probeAddress(new URL('https://slow.example.org/'), options({ network }))).toEqual({ state: 'not-checked', why: 'network' });
  });

  it('reads a refused connection as not checked', async () => {
    const server = await startServer();
    await server.close();

    expect(await probeAddress(at(server, '/'), options())).toEqual({ state: 'not-checked', why: 'network' });
  });

  it('reads trouble with TLS as not checked', async () => {
    const server = await serve({});

    expect(await probeAddress(new URL(`https://site.example.org:${server.port}/`), options())).toEqual({ state: 'not-checked', why: 'tls' });
  });

  it('stops waiting for an answer that does not come', async () => {
    const server = await serve({ '/p': () => undefined });

    expect(await probeAddress(at(server, '/p'), options({ addressMs: 200 }))).toEqual({ state: 'not-checked', why: 'timeout' });
  });
});

describe('probeAll', () => {
  it('has at most four requests at once and one a host', async () => {
    const now = new Map<string, number>();
    const most = { all: 0, host: 0 };
    let release: () => void = () => undefined;
    const four = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held: RouteHandler = async (req, res) => {
      const host = req.headers.host!;
      now.set(host, (now.get(host) ?? 0) + 1);
      const all = [...now.values()].reduce((sum, count) => sum + count, 0);
      most.all = Math.max(most.all, all);
      most.host = Math.max(most.host, now.get(host)!);
      if (all === 4) release();
      // held until four wait, so that the most at once does not hang on the speed of the machine
      await Promise.race([four, new Promise((resolve) => setTimeout(resolve, 2000))]);
      await new Promise((resolve) => setImmediate(resolve));
      now.set(host, now.get(host)! - 1);
      res.end();
    };
    const server = await serve({ '/a': held, '/b': held });
    const urls = ['one', 'two', 'three', 'four', 'five', 'six'].flatMap((name) => ['/a', '/b'].map((path) => at(server, path, `${name}.example.org`)));

    const done = await probeAll(urls, options());

    expect(most).toEqual({ all: 4, host: 1 });
    expect(done.verdicts.size).toBe(12);
    expect(done.leftOut).toEqual([]);
  });

  it('checks at most 100 addresses, in the order given, and names the rest', async () => {
    const server = await serve({ '/p': respond.status(200) });
    const urls = Array.from({ length: 103 }, (_, i) => at(server, `/p?n=${i}`, `h${i % 7}.example.org`));

    const done = await probeAll(urls, options());

    expect(server.requests).toHaveLength(100);
    expect(done.verdicts.size).toBe(100);
    expect(done.leftOut).toEqual(urls.slice(100).map((url) => url.href));
  });

  it('ends at the time limit of the whole step, and says what it did not get to', async () => {
    const server = await serve({ '/p': () => undefined, '/q': () => undefined });
    const urls = [at(server, '/p'), at(server, '/q')];

    const done = await probeAll(urls, options({ stepMs: 300 }));

    expect([...done.verdicts.values()]).toEqual([
      { state: 'not-checked', why: 'timeout' },
      { state: 'not-checked', why: 'timeout' },
    ]);
    expect(seen(server)).toEqual(['HEAD /p']);
  });
});

describe('systemResolve', () => {
  const answers = (lookup: string[] | Error, four: Error, six: Error, env: Record<string, string> = {}) =>
    systemResolve('gone.example.org', {
      lookup: async () => {
        if (lookup instanceof Error) throw lookup;
        return lookup;
      },
      resolve4: async () => Promise.reject(four),
      resolve6: async () => Promise.reject(six),
      env,
    }).then(
      (found) => ({ found }),
      (e: NodeJS.ErrnoException) => ({ code: e.code }),
    );
  const no = failing('ENOTFOUND');

  it('gives every address the system knows', async () => {
    expect(await answers(['93.184.216.34'], no, no)).toEqual({ found: ['93.184.216.34'] });
  });

  it('says a name does not exist only when the system and DNS both say so', async () => {
    expect(await answers(no, no, no)).toEqual({ code: 'ENOTFOUND' });
    expect(await answers(no, failing('ECONNREFUSED'), failing('ECONNREFUSED'))).toEqual({ code: 'ENOANSWER' });
    expect(await answers(no, no, failing('ETIMEOUT'))).toEqual({ code: 'ENOANSWER' });
    expect(await answers(no, failing('ENODATA'), no)).toEqual({ code: 'ENOANSWER' });
    expect(await answers(failing('EAI_AGAIN'), no, no)).toEqual({ code: 'EAI_AGAIN' });
  });

  it.each(['HTTP_PROXY', 'https_proxy', 'ALL_PROXY'])('takes no name for gone behind a proxy (%s)', async (name) => {
    expect(await answers(no, no, no, { [name]: 'http://proxy.example.org:8080' })).toEqual({ code: 'ENOANSWER' });
  });
});
