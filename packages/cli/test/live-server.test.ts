/** What the server of `report --live` refuses, serves and survives: built as if a hostile web page and a hostile run folder tried to use it. */
import { link, symlink, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES, startLiveServer, type LiveServer } from '../src/live/server';
import { ignoreText, liveRun, send, startLive, tokenOf, writeAsk, type Ask, type LiveRun } from './live-shared';

let run: LiveRun;
let server: LiveServer;
let token: string;

beforeAll(async () => {
  run = await liveRun();
  await writeFile(join(run.root, 'outside.txt'), 'OUTSIDE-THE-RUN');
  await symlink(join(run.root, 'outside.txt'), join(run.runDir, 'screenshots', 'link.png'));
  await symlink(join(run.runDir, 'traces'), join(run.runDir, 'screenshots', 'folder'));
  await symlink(run.root, join(run.runDir, 'requests', 'root'));
  await writeFile(join(run.root, 'secret.json'), '"OUTSIDE-THE-RUN"');
  server = await startLive(run);
  token = await tokenOf(server);
});
afterAll(() => server.close());

/** The status and the text of an answer to bytes sent as they are: no HTTP client sends two `Host` headers. */
function rawHead(port: number, lines: string[]): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (text += chunk));
    socket.on('close', () => resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0), text }));
    socket.on('error', reject);
    socket.write(lines.join('\r\n'));
  });
}

const get = (path: string, headers?: Ask['headers']) => send(server, { path, ...(headers === undefined ? {} : { headers }) });
const at = (rest: string): string => `/${server.key}/${rest}`;

describe('the address of the server', () => {
  it('is 127.0.0.1 with a free port and a key of 43 characters', () => {
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/${server.key}/`);
    expect(server.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('is new for every start, and so is the token', async () => {
    const other = await startLive(run);
    const otherToken = await tokenOf(other);
    await other.close();
    expect([other.key === server.key, otherToken === token, otherToken === other.key]).toEqual([false, false, false]);
  });

  it('is not reachable on another address of this computer', async () => {
    const other = Object.values(networkInterfaces()).flat().find((i) => i !== undefined && i.family === 'IPv4' && !i.internal)?.address ?? '::1';
    const outcome = await new Promise<string>((resolve) => {
      const socket = connect({ host: other, port: server.port });
      socket.once('connect', () => resolve('connected'));
      socket.once('error', () => resolve('refused'));
      socket.setTimeout(3000, () => resolve('timeout'));
    });
    expect(outcome).not.toBe('connected');
  });
});

describe('a request is refused', () => {
  it.each([
    ['another name for the same address', () => ({ host: `localhost:${server.port}` })],
    ['a name that resolves here (DNS rebinding)', () => ({ host: `evil.example:${server.port}` })],
    ['the address with another port', () => ({ host: '127.0.0.1:1' })],
    ['no Host at all', () => ({ host: undefined })],
  ])('with 403 for %s', async (_what, headers) => {
    const r = await get(at(''), headers());
    expect([r.status === 403 || r.status === 400, r.body.includes('<html')]).toEqual([true, false]);
  });

  it.each([
    ['no key', () => '/'],
    ['a wrong key of the right length', () => `/${'A'.repeat(43)}/`],
    ['a short key', () => '/abc/'],
    ['the key without its slash', () => `/${server.key}`],
    ['the key with one more character', () => `/${server.key}x/`],
    ['a file under no key', () => '/screenshots/a@375.png'],
    ['the writing address under no key', () => '/api/ignores'],
    ['a full URL as the path', () => `http://127.0.0.1:${server.port}/${server.key}/`],
  ])('with 404 and no hint for %s', async (_what, path) => {
    const r = await get(path());
    expect([r.status, r.body]).toEqual([404, 'Not found\n']);
  });

  // S19: Node keeps the first of two Host headers, so the second was never looked at; HTTP says to answer such a request with 400
  describe.each([
    ['the right one first', (port: number) => [`127.0.0.1:${port}`, 'evil.example']],
    ['the right one second', (port: number) => ['evil.example', `127.0.0.1:${port}`]],
    ['the same twice', (port: number) => [`127.0.0.1:${port}`, `127.0.0.1:${port}`]],
  ])('with two Host headers, %s', (_what, hosts) => {
    it.each(['page', 'the writing address'])('with 400 for %s, and the page is not sent', async (target) => {
      const path = target === 'page' ? `/${server.key}/` : `/${server.key}/api/ignores`;
      const head = await rawHead(server.port, [`GET ${path} HTTP/1.1`, ...hosts(server.port).map((h) => `Host: ${h}`), `x-smokejumper-token: ${token}`, 'Connection: close', '', '']);
      expect(head.status).toBe(400);
      expect(head.text).not.toContain('<html');
    });
  });

  it('with 200 for one Host header (control)', async () => {
    const head = await rawHead(server.port, [`GET /${server.key}/ HTTP/1.1`, `Host: 127.0.0.1:${server.port}`, 'Connection: close', '', '']);
    expect(head.status).toBe(200);
  });

  it.each(['cross-site', 'same-site', 'anything'])('with 403 when the browser says Sec-Fetch-Site: %s', async (site) => {
    const r = await get(at(''), { 'sec-fetch-site': site });
    expect(r.status).toBe(403);
  });

  it.each(['same-origin', 'none'])('not for Sec-Fetch-Site: %s', async (site) => {
    expect((await get(at(''), { 'sec-fetch-site': site })).status).toBe(200);
  });
});

describe('a write is refused and changes nothing', () => {
  const broken: Array<[string, number, (ask: ReturnType<typeof writeAsk>) => Ask]> = [
    ['sent with PUT', 405, (a) => ({ ...a, method: 'PUT' })],
    ['sent with DELETE', 405, (a) => ({ ...a, method: 'DELETE' })],
    ['with no Origin', 403, (a) => ({ ...a, headers: { ...a.headers, origin: undefined } })],
    ['from another origin on this computer', 403, (a) => ({ ...a, headers: { ...a.headers, origin: 'http://127.0.0.1:1' } })],
    ['from the Origin null of a sandboxed page', 403, (a) => ({ ...a, headers: { ...a.headers, origin: 'null' } })],
    ['from localhost with the same port', 403, (a) => ({ ...a, headers: { ...a.headers, origin: a.headers.origin?.replace('127.0.0.1', 'localhost') } })],
    ['as a form posts it', 415, (a) => ({ ...a, headers: { ...a.headers, 'content-type': 'application/x-www-form-urlencoded' } })],
    ['as text, which needs no preflight', 415, (a) => ({ ...a, headers: { ...a.headers, 'content-type': 'text/plain' } })],
    ['with no content type', 415, (a) => ({ ...a, headers: { ...a.headers, 'content-type': undefined } })],
    ['with no token', 403, (a) => ({ ...a, headers: { ...a.headers, 'x-smokejumper-token': undefined } })],
    ['with a wrong token', 403, (a) => ({ ...a, headers: { ...a.headers, 'x-smokejumper-token': 'x'.repeat(43) } })],
    ['with the key as the token', 403, (a) => ({ ...a, headers: { ...a.headers, 'x-smokejumper-token': server.key } })],
    ['marked cross-site', 403, (a) => ({ ...a, headers: { ...a.headers, 'sec-fetch-site': 'cross-site' } })],
    ['for another Host', 403, (a) => ({ ...a, headers: { ...a.headers, host: `evil.example:${server.port}` } })],
    ['under a wrong key', 404, (a) => ({ ...a, path: `/${'A'.repeat(43)}/api/ignores` })],
    ['to the page itself', 405, (a) => ({ ...a, path: at('') })],
    ['to a file of the run', 405, (a) => ({ ...a, path: at('requests/a.json') })],
  ];

  it.each(broken)('%s', async (_what, status, change) => {
    const r = await send(server, change(writeAsk(server, token)));
    expect([r.status, await ignoreText(run)]).toEqual([status, null]);
  });

  const tooLong = (): string => JSON.stringify({ action: 'save', reason: 'x', ignore: [], pad: 'x'.repeat(MAX_BODY_BYTES + 1) });

  it('with a body over the limit, said by its length, in words that name the limit', async () => {
    const r = await send(server, writeAsk(server, token, tooLong()));
    expect([r.status, await ignoreText(run)]).toEqual([413, null]);
    expect((JSON.parse(r.body) as { error: string }).error).toBe(`The body is over ${Math.ceil(MAX_BODY_BYTES / 1024)} KB. Nothing was written`);
  });

  it('with a body over the limit that does not say its length', async () => {
    const ask = writeAsk(server, token, tooLong());
    const r = await send(server, { ...ask, headers: { ...ask.headers, 'content-length': undefined, 'transfer-encoding': 'chunked' } });
    expect([r.status, await ignoreText(run)]).toEqual([413, null]);
  });

  // S15: a save of every entry that the file takes is a request that the server reads (it is then refused by its ids, not by its size)
  it.each([
    ['a save of 2000 single pages', () => ({ action: 'save', reason: 'x', ignore: Array.from({ length: 2000 }, (_, n) => ({ id: n.toString(16).padStart(12, '0'), everywhere: false })) })],
    ['a save of 2000 single pages with a reason of 200 characters that are all escaped', () => ({ action: 'save', reason: '"'.repeat(200), ignore: Array.from({ length: 2000 }, (_, n) => ({ id: n.toString(16).padStart(12, '0'), everywhere: false })) })],
    ['an undo of 2000 entries', () => ({ action: 'undo', entries: Array.from({ length: 2000 }, (_, n) => n.toString(16).padStart(12, '0')) })],
  ])('reads %s, and refuses it by its ids, not its size', async (_what, body) => {
    const r = await send(server, writeAsk(server, token, body()));
    expect([r.status, r.status === 413, await ignoreText(run)]).toEqual([400, false, null]);
  });

  it('when it is a read: GET of the writing address with a change in its query writes nothing', async () => {
    const r = await get(at('api/ignores?action=save&id=aaaaaaaaaaa1&reason=x'), { 'x-smokejumper-token': token });
    expect([r.status, (JSON.parse(r.body) as { ignored: unknown[] }).ignored, await ignoreText(run)]).toEqual([200, [], null]);
  });

  it('when a preflight asks for leave: no answer carries a CORS header', async () => {
    const r = await send(server, { method: 'OPTIONS', path: at('api/ignores'), headers: { origin: 'http://127.0.0.1:1', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-smokejumper-token' } });
    expect([r.status, Object.keys(r.headers).filter((h) => h.startsWith('access-control'))]).toEqual([405, []]);
  });

  it('when the read of the ignore entries has no token', async () => {
    expect((await get(at('api/ignores'))).status).toBe(403);
  });
});

describe('the files of the run', () => {
  it.each([
    ['screenshots/a@375.png', 'image/png', 'PNG-BYTES-A'],
    ['screenshots/a%40375.png', 'image/png', 'PNG-BYTES-A'],
    ['requests/a.json', 'application/json; charset=utf-8', '[{"url":"http://localhost:3100/api/a"}]'],
    ['lighthouse/a.json', 'application/json; charset=utf-8', '{"audits":{}}'],
    ['snapshots/home-judge.yml', 'text/plain; charset=utf-8', '- heading "Home"'],
    ['drafts/home.md', 'text/plain; charset=utf-8', '# draft'],
    // what an anomaly of `analyze` may cite, so the page links to it
    ['analysis/stats.json', 'application/json; charset=utf-8', '{"flags":[]}'],
  ])('serves %s as %s, inert', async (path, type, body) => {
    const r = await get(at(path));
    expect([r.status, r.headers['content-type'], r.body]).toEqual([200, type, body]);
    expect([r.headers['x-content-type-options'], r.headers['content-security-policy']]).toEqual(['nosniff', "default-src 'none'; frame-ancestors 'none'; sandbox"]);
  });

  it.each([
    ['a path above the run', '../../../smokejumper.config.yaml'],
    ['the same, encoded', '%2e%2e/%2e%2e/%2e%2e/smokejumper.config.yaml'],
    ['an encoded slash', 'screenshots/..%2f..%2f..%2f..%2fsecret.json'],
    ['dots after a folder', 'requests/../../../../secret.json'],
    ['a backslash', 'screenshots/..%5c..%5csecret.json'],
    ['a NUL', 'requests/a.json%00.png'],
    ['a broken escape', 'requests/a%zz.json'],
    ['an empty segment', 'requests//a.json'],
    ['a link to a file outside', 'screenshots/link.png'],
    ['a link to a folder of traces', 'screenshots/folder/a.zip'],
    ['a link to a folder above the run', 'requests/root/secret.json'],
    ['a Lighthouse HTML page', 'lighthouse/a.html'],
    ['a trace', 'traces/a.zip'],
    ['an SVG', 'screenshots/shot.svg'],
    ['the report on disk', 'report.html'],
    ['the report data', 'report.json'],
    ['the model log', 'llm.jsonl'],
    ['a folder', 'screenshots'],
    ['a type in the wrong folder', 'traces/a.json'],
    ['a file that is not there', 'screenshots/none.png'],
  ])('does not serve %s', async (_what, path) => {
    const r = await get(at(path));
    expect([r.status, r.body]).toEqual([404, 'Not found\n']);
  });

  it('does not serve a file over 20 MB, and still serves the others', async () => {
    await writeFile(join(run.runDir, 'screenshots', 'huge.png'), Buffer.alloc(20 * 1024 * 1024 + 1));
    expect([(await get(at('screenshots/huge.png'))).status, (await get(at('screenshots/a@375.png'))).status]).toEqual([404, 200]);
  });

  it('serves a file at exactly 20 MB', async () => {
    await writeFile(join(run.runDir, 'screenshots', 'edge.png'), Buffer.alloc(20 * 1024 * 1024));
    const r = await get(at('screenshots/edge.png'));
    expect([r.status, r.headers['content-length']]).toEqual([200, String(20 * 1024 * 1024)]);
  });

  it('answers HEAD with the headers and no body', async () => {
    const r = await send(server, { method: 'HEAD', path: at('screenshots/a@375.png') });
    expect([r.status, r.headers['content-length'], r.body]).toEqual([200, '11', '']);
  });
});

describe('every answer', () => {
  it.each([
    ['the page', '', 200],
    ['a file', 'screenshots/a@375.png', 200],
    ['a refusal', 'nothing', 404],
  ])('of %s forbids caching, framing, referrers and sniffing', async (_what, path, status) => {
    const r = await get(at(path));
    expect(r.status).toBe(status);
    expect(r.headers).toMatchObject({
      'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'cross-origin-resource-policy': 'same-origin',
      'cross-origin-opener-policy': 'same-origin', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff',
    });
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control') || h === 'server' || h === 'set-cookie')).toEqual([]);
  });

  it('for the page has the policy of the page as a header, with connect-src self', async () => {
    const r = await get(at(''));
    const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(r.body)?.[1]?.replace(/&#39;/g, "'");
    expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(meta).toContain("; connect-src 'self'");
    expect(r.headers['content-security-policy']).toBe(`${meta}; frame-ancestors 'none'`);
  });
});

describe('a bad request', () => {
  it.each([
    ['bytes that are no HTTP', 'not http at all\r\n\r\n'],
    ['a request cut in its head', 'GET / HTTP/1.1\r\nHost: '],
    ['headers over the limit', `GET / HTTP/1.1\r\nHost: x\r\nX-Big: ${'a'.repeat(40_000)}\r\n\r\n`],
    ['an upgrade to another protocol', 'GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'],
    ['a tunnel', 'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com\r\n\r\n'],
  ])('(%s) does not end the server', async (_what, bytes) => {
    await new Promise<void>((resolve) => {
      const socket = connect({ host: '127.0.0.1', port: server.port }, () => socket.end(bytes));
      socket.on('data', () => undefined);
      socket.on('error', () => resolve());
      socket.on('close', () => resolve());
    });
    expect((await get(at(''))).status).toBe(200);
  });

  it('whose head never ends is cut off by the server', async () => {
    // over 1 s by need: the limit on the head is 5 s, and the server looks once a second
    const closed = await new Promise<boolean>((resolve) => {
      const socket = connect({ host: '127.0.0.1', port: server.port }, () => socket.write('GET / HTTP/1.1\r\nHost: '));
      const patience = setTimeout(() => resolve(false), 15_000);
      socket.on('data', () => undefined);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        clearTimeout(patience);
        resolve(true);
      });
    });
    expect(closed).toBe(true);
  });

  it('that fails inside answers 500 with no path and no stack, and the server goes on', async () => {
    const failing = await liveRun();
    // a server whose entries fail for a reason it did not foresee
    let itsToken = '';
    const broken = await startLiveServer({
      runDir: failing.runDir,
      page: (token) => {
        itsToken = token;
        return { html: '<!doctype html>', policy: "default-src 'none'" };
      },
      ignores: { state: () => Promise.reject(new TypeError(`boom in ${failing.root}`)), apply: () => Promise.reject(new Error(`boom in ${failing.root}`)), settled: async () => undefined },
    });
    const written = await send(broken, writeAsk(broken, itsToken));
    const read = await send(broken, { path: `/${broken.key}/api/ignores`, headers: { 'x-smokejumper-token': itsToken } });
    const bare = '{"error":"Something went wrong. Nothing is known to have been written"}';
    expect([written.status, written.body, read.status, read.body]).toEqual([500, bare, 500, bare]);
    expect((await send(broken, { path: `/${broken.key}/` })).status).toBe(200);
    await broken.close();
  });
});

describe('closing', () => {
  it('ends the server even with a connection that never finishes its request', async () => {
    const short = await startLive(run);
    const socket = connect({ host: '127.0.0.1', port: short.port });
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    socket.write('POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\n');
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    socket.on('error', () => undefined);
    socket.on('data', () => undefined);
    await short.close();
    await closed;
    await expect(send(short, { path: `/${short.key}/` })).rejects.toThrow(/ECONNREFUSED/);
  });

  it('keeps a hard link in the run folder readable, as it is a file of the folder', async () => {
    await link(join(run.runDir, 'screenshots', 'a@375.png'), join(run.runDir, 'screenshots', 'twice.png'));
    expect((await get(at('screenshots/twice.png'))).status).toBe(200);
  });
});
