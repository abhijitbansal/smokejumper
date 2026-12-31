// The server for a folder of plain files (D679): it answers as GitHub Pages does, so a check finds what the published site has, and
// it never hands out a file from outside the folder.
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { serveFolder } from '../src/ci/serve';

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  bytes: Buffer;
  body: string;
}

const servers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function folderOf(files: Record<string, string>): Promise<string> {
  const base = await makeTempDir('sj-serve-');
  const folder = join(base, 'site');
  await mkdir(folder);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), text);
  }
  return folder;
}

async function serve(folder: string, url = 'http://localhost:0/') {
  const server = await serveFolder({ folder, url });
  servers.push(server);
  return new URL(server.url);
}

/** The path goes out as written: `fetch` would tidy up a `..` before it is sent. */
function ask(url: URL, path: string, { method = 'GET', headers = {} }: { method?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  return new Promise((done, fail) => {
    const sent = request({ host: '127.0.0.1', port: url.port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        done({ status: res.statusCode ?? 0, headers: res.headers, bytes, body: bytes.toString() });
      });
      res.on('error', fail);
    });
    sent.on('error', fail);
    sent.end();
  });
}

const SITE = { 'index.html': 'home', 'about.html': 'about', 'docs/index.html': 'docs', '404.html': 'lost', 'a b/é.html': 'names' };

describe('serveFolder: which file answers', () => {
  it.each([
    ['/', 'home'],
    ['/?q=1', 'home'],
    ['/about', 'about'],
    ['/about.html', 'about'],
    ['/docs/', 'docs'],
    ['/a%20b/%C3%A9', 'names'],
  ])('answers %s with %s', async (path, body) => {
    const answer = await ask(await serve(await folderOf(SITE)), path);
    expect([answer.status, answer.body]).toEqual([200, body]);
  });

  it('sends a folder without its slash to the address with one, and keeps the query', async () => {
    const answer = await ask(await serve(await folderOf(SITE)), '/docs?tab=2');
    expect([answer.status, answer.headers.location]).toEqual([301, '/docs/?tab=2']);
  });

  it.each([['/none'], ['/about/'], ['/docs/none'], ['//docs']])('answers %s with 404 and the page of the site', async (path) => {
    const answer = await ask(await serve(await folderOf(SITE)), path);
    expect([answer.status, answer.headers['content-type'], answer.body]).toEqual([404, 'text/html; charset=utf-8', 'lost']);
  });

  it('answers 404 with a short text when the site has no page for it', async () => {
    const answer = await ask(await serve(await folderOf({ 'index.html': 'home' })), '/none');
    expect([answer.status, answer.body]).toEqual([404, 'Not found\n']);
  });

  it('answers a folder without an index with 404', async () => {
    expect((await ask(await serve(await folderOf({ 'index.html': 'home', 'img/a.png': 'x' })), '/img/')).status).toBe(404);
  });
});

describe('serveFolder: a site at a path', () => {
  it.each([
    ['/sift/', 200],
    ['/sift/about', 200],
    ['/', 404],
    ['/siftx', 404],
    ['/about', 404],
  ])('answers %s with %d', async (path, status) => {
    expect((await ask(await serve(await folderOf(SITE), 'http://localhost:0/sift/'), path)).status).toBe(status);
  });

  it('sends the path without its slash to the address with one, also when the config has none', async () => {
    const url = await serve(await folderOf(SITE), 'http://localhost:0/sift');
    expect((await ask(url, '/sift')).headers.location).toBe('/sift/');
    expect((await ask(url, '/sift/')).body).toBe('home');
  });
});

describe('serveFolder: what it never hands out', () => {
  async function guarded(): Promise<URL> {
    const folder = await folderOf({ ...SITE, '.git/config': 'SECRET', '.env': 'SECRET' });
    const outside = dirname(folder);
    await writeFile(join(outside, 'secret'), 'SECRET');
    await writeFile(join(outside, 'secret.html'), 'SECRET');
    await symlink(join(outside, 'secret'), join(folder, 'link.txt'));
    await symlink(outside, join(folder, 'up'));
    await symlink(join(folder, '.env'), join(folder, 'env.txt'));
    await symlink(join(folder, '.git'), join(folder, 'git'));
    await symlink(join(folder, 'about.html'), join(folder, 'inner.html'));
    return serve(folder);
  }

  it.each([
    '/../secret', '/%2e%2e/secret', '/%2e%2e%2fsecret', '/docs/../../secret', '/..%5csecret', '/a%00b', '/.git/config', '/%2egit/config', '/.env', '/link.txt', '/env.txt', '/git/config', '/up/secret', '/up/secret.html', '/up/',
  ])('answers %s with 404', async (path) => {
    const answer = await ask(await guarded(), path);
    expect([answer.status, answer.body]).toEqual([404, 'lost']);
  });

  it('follows a link that stays inside', async () => {
    expect((await ask(await guarded(), '/inner.html')).body).toBe('about');
  });

  it('answers a path that cannot be decoded with 400', async () => {
    expect((await ask(await guarded(), '/%zz')).status).toBe(400);
  });

  it('answers a method that would change something with 405', async () => {
    const answer = await ask(await guarded(), '/', { method: 'POST' });
    expect([answer.status, answer.headers.allow]).toEqual([405, 'GET, HEAD']);
  });
});

describe('serveFolder: how a file is sent', () => {
  it.each([
    ['a.css', 'text/css; charset=utf-8'],
    ['a.js', 'text/javascript; charset=utf-8'],
    ['a.mjs', 'text/javascript; charset=utf-8'],
    ['a.json', 'application/json; charset=utf-8'],
    ['a.svg', 'image/svg+xml'],
    ['a.png', 'image/png'],
    ['a.webp', 'image/webp'],
    ['a.woff2', 'font/woff2'],
    ['a.xml', 'application/xml; charset=utf-8'],
    ['a.txt', 'text/plain; charset=utf-8'],
    ['a.webmanifest', 'application/manifest+json; charset=utf-8'],
    ['a.wasm', 'application/wasm'],
    ['a.PNG', 'image/png'],
    ['a.unknown', 'application/octet-stream'],
    ['CNAME', 'application/octet-stream'],
  ])('gives %s the type %s', async (name, type) => {
    const answer = await ask(await serve(await folderOf({ 'index.html': 'home', [name]: 'x' })), `/${name}`);
    expect([answer.status, answer.headers['content-type']]).toEqual([200, type]);
  });

  it('gives HEAD the length and no body', async () => {
    const answer = await ask(await serve(await folderOf(SITE)), '/about', { method: 'HEAD' });
    expect([answer.status, answer.headers['content-length'], answer.body]).toEqual([200, '5', '']);
  });

  // GitHub Pages does, and without it the rule `uncompressed-text` reports a fault that the published site has not
  it('sends text with gzip to a browser that takes it, and a picture as it is', async () => {
    const url = await serve(await folderOf({ 'index.html': 'home '.repeat(500), 'a.png': 'x'.repeat(2500) }));
    const headers = { 'accept-encoding': 'gzip, br' };
    const page = await ask(url, '/', { headers });
    expect([page.headers['content-encoding'], gunzipSync(page.bytes).toString()]).toEqual(['gzip', 'home '.repeat(500)]);
    expect((await ask(url, '/a.png', { headers })).headers['content-encoding']).toBeUndefined();
    expect((await ask(url, '/')).headers['content-encoding']).toBeUndefined();
  });

  it.each([
    ['bytes=2-4', 206, 'bytes 2-4/10', '234'],
    ['bytes=7-', 206, 'bytes 7-9/10', '789'],
    ['bytes=-2', 206, 'bytes 8-9/10', '89'],
    ['bytes=8-99', 206, 'bytes 8-9/10', '89'],
    ['bytes=10-', 416, 'bytes */10', ''],
    ['lines=1-2', 200, undefined, '0123456789'],
  ])('answers a video asked for with %s with %d', async (range, status, contentRange, body) => {
    const url = await serve(await folderOf({ 'index.html': 'home', 'a.mp4': '0123456789' }));
    const answer = await ask(url, '/a.mp4', { headers: { range } });
    expect([answer.status, answer.headers['content-range'], answer.body]).toEqual([status, contentRange, body]);
  });
});

describe('serveFolder: when it cannot serve', () => {
  it('names a folder that is not there', async () => {
    const folder = join(await makeTempDir('sj-serve-'), 'dist');
    await expect(serveFolder({ folder, url: 'http://localhost:0' })).rejects.toThrow(`ci.app.serve: there is no folder ${folder}. Build the site first, or correct the name`);
  });

  it('names a file that stands in its place', async () => {
    const folder = join(await folderOf(SITE), 'about.html');
    await expect(serveFolder({ folder, url: 'http://localhost:0' })).rejects.toThrow(`ci.app.serve: ${folder} is a file, not a folder`);
  });

  it('names a folder that holds no page', async () => {
    const folder = await folderOf({ 'readme.md': 'x', '.cache/a.html': 'x', 'node_modules/b/c.html': 'x' });
    await expect(serveFolder({ folder, url: 'http://localhost:0' })).rejects.toThrow(`ci.app.serve: ${folder} holds no .html file. Build the site first, or correct the name`);
  });

  it('takes a folder whose only page is in a folder of it', async () => {
    expect((await ask(await serve(await folderOf({ 'en/index.html': 'hello' })), '/en/')).body).toBe('hello');
  });

  it('names a port that is in use', async () => {
    const other = createServer();
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    const { port } = other.address() as { port: number };
    try {
      await expect(serveFolder({ folder: await folderOf(SITE), url: `http://localhost:${port}` })).rejects.toThrow(`port ${port} is in use. Stop what uses it, or set another port in ci.app.url`);
    } finally {
      await new Promise((done) => other.close(done));
    }
  });
});

describe('serveFolder: its address', () => {
  it('gives the address with its real port and the path of the site', async () => {
    const url = await serve(await folderOf(SITE), 'http://localhost:0/sift/');
    expect(url.hostname).toBe('localhost');
    expect(Number(url.port)).toBeGreaterThan(0);
    expect(url.pathname).toBe('/sift/');
  });

  const outer = Object.values(networkInterfaces()).flat().find((at) => at !== undefined && at.family === 'IPv4' && !at.internal)?.address;

  it.skipIf(outer === undefined)('does not answer on the address that other machines see', async () => {
    const url = await serve(await folderOf(SITE));
    const reached = await new Promise((done) => {
      const sent = request({ host: outer, port: url.port, timeout: 5000 }, () => done('answered'));
      sent.on('timeout', () => sent.destroy());
      sent.on('error', () => done('refused'));
      sent.end();
    });
    expect(reached).toBe('refused');
  });

  it('frees the port when it is closed', async () => {
    const folder = await folderOf(SITE);
    const first = await serveFolder({ folder, url: 'http://localhost:0' });
    await first.close();
    const second = await serveFolder({ folder, url: first.url });
    servers.push(second);
    expect(second.url).toBe(first.url);
  });
});
