// The memory a read can be made to cost. Parsed size follows the number of values, not of bytes: one 32 MiB reply of
// empty objects once took the read to 2.8 GB (D300). And replies of an honest shape add up: seven origins of the largest
// ones were all kept. Its own file, because the high-water mark of the process is the oracle.
import { afterEach, describe, expect, it } from 'vitest';
import { importFromChrome, NothingSaved } from '../src/auth/chrome-attach';
import { closePeers, serverFrame, startPeer } from './ws-peer';

const MIB = 1024 * 1024;
const ORIGIN = 'http://localhost:9';
/** Peer and client in one process. Above what a refused read costs, and below what it cost before the refusal. */
const GROWTH_LIMIT = 512 * MIB;

afterEach(closePeers);

const results: Record<string, unknown> = {
  'Target.createTarget': { targetId: 'T' },
  'Target.attachToTarget': { sessionId: 'S' },
  'Storage.getCookies': { cookies: [] },
};

/** A text frame of `before`, `middle` and `after`. */
const reply = (before: string, middle: Buffer, after: string): Buffer =>
  serverFrame({ opcode: 1, payload: Buffer.concat([Buffer.from(before), middle, Buffer.from(after)]) });
const cookiesReply = (id: number, cookies: Buffer): Buffer => reply(`{"id":${id},"result":{"cookies":[`, cookies, ']}}');
const storageReply = (id: number, origin: string, entries: Buffer): Buffer =>
  reply(`{"id":${id},"result":{"result":{"value":{"origin":"${origin}","entries":[`, entries, ']}}}}');

/**
 * A read of `origins` from a peer that answers a command with what `hostile` gives for it, and else as Chrome would, and
 * how much the most this process held grew by.
 */
async function read(origins: readonly string[], hostile: (method: string, id: number, origin: string) => Buffer | undefined) {
  let at = '';
  let loads = 0;
  const peer = await startPeer({
    onFrame: (frame, { socket }) => {
      if (frame.opcode === 8) return void socket.end(serverFrame({ opcode: 8, payload: frame.payload }));
      const { id, method, params } = JSON.parse(frame.payload.toString()) as { id: number; method: string; params: { url?: string } };
      const say = (message: object): void => void socket.write(serverFrame({ opcode: 1, payload: Buffer.from(JSON.stringify(message)) }));
      if (method === 'Page.navigate') {
        at = new URL(params.url as string).origin;
        loads += 1;
        say({ id, result: { loaderId: `L${loads}` } });
        return say({ method: 'Page.lifecycleEvent', sessionId: 'S', params: { name: 'load', loaderId: `L${loads}` } });
      }
      const answer = hostile(method, id, at);
      if (answer) return void socket.write(answer);
      say({ id, result: method === 'Runtime.evaluate' ? { result: { value: { origin: at, entries: [] } } } : (results[method] ?? {}) });
    },
  });
  // the high-water mark, in KiB: a parse holds the event loop, so no timer sees the peak. It only rises, and on Linux a
  // process starts with that of its parent: a mark the read did not move says nothing was held above it
  const before = { rss: process.memoryUsage().rss, mark: process.resourceUsage().maxRSS };
  const why = await importFromChrome({ endpoint: peer.url, origins }).then(
    () => undefined,
    (error: NothingSaved) => error.why,
  );
  const mark = process.resourceUsage().maxRSS;
  return { why, growth: mark > before.mark ? mark * 1024 - before.rss : 0 };
}

describe('a 32 MiB reply of empty objects', () => {
  /** 32 MiB less room for the reply around them, as `{}` objects: about 11 million values. */
  const objects = Buffer.from(`${'{},'.repeat(Math.floor((32 * MIB - 300) / 3))}{}`);

  it.each(['Storage.getCookies', 'Runtime.evaluate'])('to %s is refused before it is parsed', async (hostile) => {
    const run = await read([ORIGIN], (method, id, origin) => {
      if (method !== hostile) return undefined;
      return method === 'Storage.getCookies' ? cookiesReply(id, objects) : storageReply(id, origin, objects);
    });

    expect(run.growth).toBeLessThan(GROWTH_LIMIT);
    expect(run.why).toBe('Chrome could not be read');
  });
});

describe('eight origins of values full of lone surrogates', () => {
  // each is 6 bytes on the wire (`\ud800`) and 6 in the state file, but one character: 41.6 million of them were once kept
  // by a cap of 64 million characters, and made a 254 MiB file (D301, P25 N1). Counted as written, the read stops at the third.
  it('are refused at the third, and not all kept', async () => {
    const value = Buffer.from(`{"name":"k","value":"${'\\ud800'.repeat(5_200_000)}"}`);
    const origins = Array.from({ length: 8 }, (_, index) => `http://d${index}.test`);

    const run = await read(origins, (method, id, origin) => (method === 'Runtime.evaluate' ? storageReply(id, origin, value) : undefined));

    expect(run.growth).toBeLessThan(GROWTH_LIMIT);
    expect(run.why).toBe('the sign-in is too large to save');
  }, 60_000);
});

describe('seven origins of the largest honest localStorage', () => {
  // about 270 MiB when the read stops at the second origin, 650 when all seven are kept
  it('are refused at the second, and not all kept', async () => {
    // four values of nearly 8 MiB, each with a character past Latin-1, so that a text holds two bytes a character
    const value = `€${'v'.repeat(8 * MIB - 100)}`;
    const entries = Buffer.from([0, 1, 2, 3].map((index) => `{"name":"k${index}","value":"${value}"}`).join(','));
    const origins = Array.from({ length: 7 }, (_, index) => `http://d${index}.test`);

    const run = await read(origins, (method, id, origin) => (method === 'Runtime.evaluate' ? storageReply(id, origin, entries) : undefined));

    expect(run.growth).toBeLessThan(GROWTH_LIMIT);
    expect(run.why).toBe('the sign-in is too large to save');
  }, 60_000);
});
