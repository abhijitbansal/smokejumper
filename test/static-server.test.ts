import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { respond, startServer } from './helpers/static-server';

const bodyOf = (url: string): Promise<string> =>
  new Promise((resolve, reject) => {
    get(url, { agent: false }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });

const closing: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** A server of somebody else on `[::1]` only, as the browser server of Playwright is. */
async function strangerOnIpv6(): Promise<number> {
  const stranger = createServer((_req, res) => res.end('Running'));
  await new Promise<void>((resolve, reject) => stranger.once('error', reject).listen(0, '::1', resolve));
  closing.push(() => new Promise((resolve) => stranger.close(resolve)));
  return (stranger.address() as AddressInfo).port;
}

// `localhost` is 127.0.0.1 and [::1]: a port that is free on one can belong to another program on the other
describe('startServer', () => {
  it('answers on both addresses of localhost, and counts the requests of both', async () => {
    const site = await startServer({ routes: { '/': respond.html('mine') } });
    closing.push(site.close);
    expect(await Promise.all(['127.0.0.1', '[::1]', 'localhost'].map((host) => bodyOf(`http://${host}:${site.port}/`)))).toEqual(['mine', 'mine', 'mine']);
    expect(site.requests).toHaveLength(3);
  });

  it('refuses a port whose [::1] side belongs to another program, and leaves nothing listening there', async () => {
    const port = await strangerOnIpv6();
    await expect(startServer({ port, routes: { '/': respond.html('mine') } })).rejects.toThrow('EADDRINUSE');
    await expect(bodyOf(`http://127.0.0.1:${port}/`)).rejects.toThrow('ECONNREFUSED');
  });

  it('closes both addresses', async () => {
    const site = await startServer({ routes: { '/': respond.html('mine') } });
    await site.close();
    for (const host of ['127.0.0.1', '[::1]']) await expect(bodyOf(`http://${host}:${site.port}/`)).rejects.toThrow('ECONNREFUSED');
  });
});
