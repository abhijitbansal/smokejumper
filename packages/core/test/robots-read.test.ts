import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { HttpOptions } from '@smokejumper/spec';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { readRobots, type RobotsFile } from '../src/robots';

const sites: TestServer[] = [];
afterEach(async () => {
  await Promise.all(sites.splice(0).map((site) => site.close()));
});

async function serve(routes: Record<string, RouteHandler>): Promise<TestServer> {
  const site = await startServer({ routes });
  sites.push(site);
  return site;
}

const RULES = 'User-agent: *\nDisallow: /private\n';

const read = (origin: string, options: { http?: HttpOptions; refused?: (hop: URL) => boolean } = {}): Promise<RobotsFile> =>
  readRobots(origin, { refused: () => false, ...options });

/** What reading gave, in words a test can name. */
function outcome(file: RobotsFile): string {
  if ('tooLarge' in file) return 'too large';
  if (!('rules' in file)) return 'no rules';
  return file.rules.allows(new URL('/private', 'http://127.0.0.1/')) ? 'rules that allow /private' : 'rules that disallow /private';
}

const sent = (body: Buffer | string, headers: Record<string, string> = {}): RouteHandler => (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain', ...headers });
  res.end(body);
};

/** Sends 2 MB and never ends the answer. */
const unending = (type: string): RouteHandler => (_req, res) => {
  res.writeHead(200, { 'content-type': type });
  res.write(`${RULES}#${'x'.repeat(2_000_000)}\n`);
};

/** A comment line that brings `RULES` to `bytes` bytes. */
const padded = (bytes: number): string => `${RULES}${'#'.repeat(bytes - RULES.length)}`;

describe('readRobots: the body', () => {
  it.each([
    ['as it is', sent(RULES)],
    ['packed with gzip', sent(gzipSync(RULES), { 'content-encoding': 'gzip' })],
    ['packed with deflate', sent(deflateSync(RULES), { 'content-encoding': 'deflate' })],
    ['packed with brotli', sent(brotliCompressSync(RULES), { 'content-encoding': 'br' })],
    ['of exactly 500,000 bytes', sent(padded(500_000))],
  ])('takes the rules of a file sent %s', async (_what, robots) => {
    const site = await serve({ '/robots.txt': robots });
    expect(outcome(await read(site.url))).toBe('rules that disallow /private');
  });

  it.each([
    ['is of 500,001 bytes', sent(padded(500_001))],
    ['unpacks to 5 MB', sent(gzipSync(padded(5_000_000)), { 'content-encoding': 'gzip' })],
    ['never ends: it is not waited for', unending('text/plain')],
  ])('stops at the limit when the file %s', async (_what, robots) => {
    const site = await serve({ '/robots.txt': robots });
    expect(outcome(await read(site.url))).toBe('too large');
  });

  it.each([
    ['says it is gzip and is not', sent(RULES, { 'content-encoding': 'gzip' })],
    ['is packed in a way that is not read', sent(RULES, { 'content-encoding': 'zstd' })],
    ['has status 503', respond.text(503, RULES)],
    ['is missing: status 404, whatever the body says', respond.text(404, RULES)],
    ['ends before its stated length', ((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '999' });
      res.write(RULES, () => res.destroy());
    }) as RouteHandler],
  ])('has no rules when the file %s', async (_what, robots) => {
    const site = await serve({ '/robots.txt': robots });
    expect(outcome(await read(site.url))).toBe('no rules');
  });

  it('reads nothing of an answer that is not text, so one that never ends is not waited for', async () => {
    const site = await serve({ '/robots.txt': unending('text/html') });
    const started = Date.now();
    expect(outcome(await read(site.url))).toBe('no rules');
    // the deadline of the whole read is 5 s: an answer refused by its type does not come near it
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('has no rules when the body is slower than 5 s in all', { timeout: 20_000 }, async () => {
    const trickle: RouteHandler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write(RULES);
      const timer = setInterval(() => res.write('#'), 200);
      res.on('close', () => clearInterval(timer));
    };
    const site = await serve({ '/robots.txt': trickle });
    expect(outcome(await read(site.url))).toBe('no rules');
  });

  it('has no rules when nothing answers', async () => {
    const site = await startServer({ routes: {} });
    await site.close();
    expect(outcome(await read(site.url))).toBe('no rules');
  });
});

describe('readRobots: the request', () => {
  it('sends the headers and the credentials of http', async () => {
    const site = await serve({ '/robots.txt': sent(RULES) });
    await read(site.url, { http: { headers: { 'X-Bypass': 'open' }, credentials: { username: 'u', password: 'p' } } });
    expect(site.requests.map((r) => [r.method, r.url, r.headers['x-bypass'], r.headers.authorization])).toEqual([['GET', '/robots.txt', 'open', `Basic ${Buffer.from('u:p').toString('base64')}`]]);
  });

  it('follows five redirects on its own origin', async () => {
    const hops = Object.fromEntries([1, 2, 3, 4].map((n) => [`/hop${n}`, respond.redirect(`/hop${n + 1}`)]));
    const site = await serve({ '/robots.txt': respond.redirect('/hop1'), ...hops, '/hop5': sent(RULES) });
    expect(outcome(await read(site.url))).toBe('rules that disallow /private');
  });

  it('follows no sixth redirect', async () => {
    const hops = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`/hop${n}`, respond.redirect(`/hop${n + 1}`)]));
    const site = await serve({ '/robots.txt': respond.redirect('/hop1'), ...hops, '/hop6': sent(RULES) });
    expect(outcome(await read(site.url))).toBe('no rules');
    expect(site.requests.map((r) => r.url)).not.toContain('/hop6');
  });

  it('requests no address it is told to keep from, and none of another origin', async () => {
    const other = await serve({ '/robots.txt': sent(RULES) });
    const site = await serve({ '/robots.txt': respond.redirect('/kept'), '/kept': sent(RULES) });
    const away = await serve({ '/robots.txt': respond.redirect(`${other.url}/robots.txt`) });
    expect(outcome(await read(site.url, { refused: (hop) => hop.pathname === '/kept' }))).toBe('no rules');
    expect(outcome(await read(away.url))).toBe('no rules');
    expect([site.requests.map((r) => r.url), other.requests]).toEqual([['/robots.txt'], []]);
  });
});
