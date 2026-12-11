import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('network guard', () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('blocks fetch to a non-loopback host and names it', async () => {
    await expect(fetch('https://example.com/x')).rejects.toThrow(
      'network access blocked in tests: example.com',
    );
  });

  it('blocks a Request object and a URL object too', async () => {
    await expect(fetch(new Request('https://example.org/'))).rejects.toThrow(
      'network access blocked in tests: example.org',
    );
    await expect(fetch(new URL('https://example.net/'))).rejects.toThrow(
      'network access blocked in tests: example.net',
    );
  });

  it('allows fetch to a loopback server', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(await res.text()).toBe('ok');
    const viaLocalhost = await fetch(`http://localhost:${port}/`);
    expect(await viaLocalhost.text()).toBe('ok');
  });
});
