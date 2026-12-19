// A browser of `SMOKEJUMPER_BROWSER_WS` that cannot be reached: the error may quote the address, and a remote browser's
// address often holds the account (P23). No browser is started: every connection here fails.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { guarded, launchBrowser } from '../src/commands/shared';
import { fakeIo } from './fake-io';

const MARKER = 'SJ-MARKER-7f3a9c';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function listening(server: Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

/** A port with nothing on it. */
async function deadPort(): Promise<number> {
  const probe = createServer();
  const port = await listening(probe);
  await new Promise((done) => probe.close(done));
  return port;
}

/** A port that answers every upgrade with 401. */
async function refusingPort(): Promise<number> {
  const server = createServer();
  server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
  servers.push(server);
  return listening(server);
}

/** What a command prints when it cannot connect to the browser at `ws`. */
async function failedConnect(ws: string) {
  const f = fakeIo('/tmp', { SMOKEJUMPER_BROWSER_WS: ws });
  const code = await guarded(f.io, {}, async () => {
    await launchBrowser(f.io);
    return 0;
  });
  return { code, stderr: f.stderr() };
}

const SAID = 'error: could not start the browser: could not connect to SMOKEJUMPER_BROWSER_WS';

describe('a browser that cannot be reached', () => {
  it.each([
    ['ECONNREFUSED when nothing listens', deadPort, 'ECONNREFUSED'],
    ['the status when the server answers 401', refusingPort, '401'],
  ])('is reported with %s', async (_what, port, reason) => {
    const printed = await failedConnect(`ws://127.0.0.1:${await port()}/x`);

    expect(printed).toEqual({ code: 2, stderr: `${SAID} (${reason})\n` });
  });
});

// Playwright quotes the whole address in its error; `redactText` cannot find a password that holds / ? or #
describe.each([
  ['nothing listens', deadPort],
  ['the server answers 401', refusingPort],
])('a browser that cannot be reached because %s', (_why, port) => {
  it.each([
    ['a user and a password', (at: number) => `ws://ci:${MARKER}@127.0.0.1:${at}/x`],
    ['a user alone', (at: number) => `ws://${MARKER}@127.0.0.1:${at}/x`],
    ['a password with an @', (at: number) => `ws://ci:a@${MARKER}@127.0.0.1:${at}/x`],
    ['a token parameter', (at: number) => `ws://127.0.0.1:${at}/x?token=${MARKER}`],
    ['a password with a space', (at: number) => `ws://ci:a ${MARKER}@127.0.0.1:${at}/x`],
    ['a password with a quote', (at: number) => `ws://ci:a"${MARKER}@127.0.0.1:${at}/x`],
    ['a password with a slash', (at: number) => `ws://ci:a/${MARKER}@127.0.0.1:${at}/x`],
    ['a password with a question mark', (at: number) => `ws://ci:a?${MARKER}@127.0.0.1:${at}/x`],
    ['a password with a hash', (at: number) => `ws://ci:a#${MARKER}@127.0.0.1:${at}/x`],
    ['a token in the path', (at: number) => `ws://127.0.0.1:${at}/${MARKER}`],
  ])('is reported without %s of its address', async (_what, address) => {
    const printed = await failedConnect(address(await port()));

    expect(printed.code).toBe(2);
    expect(printed.stderr.startsWith(`${SAID} (`)).toBe(true);
    expect(printed.stderr).not.toContain(MARKER);
  });
});
