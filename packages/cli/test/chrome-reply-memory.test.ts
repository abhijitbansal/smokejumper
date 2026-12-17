// The memory a hostile reply can cost (D300). Parsed size follows the number of values, not of bytes: one 32 MiB reply of
// empty objects once took the read to 2.8 GB. Its own file, because the high-water mark of the process is the oracle.
import { afterEach, describe, expect, it } from 'vitest';
import { importFromChrome, NothingSaved } from '../src/auth/chrome-attach';
import { closePeers, serverFrame, startPeer } from './ws-peer';

const MIB = 1024 * 1024;
const ORIGIN = 'http://localhost:9';
/** Above what the reply costs as bytes and text, peer and client in one process, and far below what it costs parsed. */
const GROWTH_LIMIT = 512 * MIB;

afterEach(closePeers);

/** 32 MiB less room for the reply around them, as `{}` objects: about 11 million values. */
const objects = Buffer.from(`${'{},'.repeat(Math.floor((32 * MIB - 300) / 3))}{}`);
const reply = (before: string, after: string): Buffer => serverFrame({ opcode: 1, payload: Buffer.concat([Buffer.from(before), objects, Buffer.from(after)]) });

const results: Record<string, unknown> = {
  'Target.createTarget': { targetId: 'T' },
  'Target.attachToTarget': { sessionId: 'S' },
  'Page.navigate': { loaderId: 'L' },
  'Runtime.evaluate': { result: { value: { origin: ORIGIN, entries: [] } } },
  'Storage.getCookies': { cookies: [] },
};

/** A read from a peer that answers `hostile` with the objects, and how much the most this process held grew by. */
async function read(hostile: 'Runtime.evaluate' | 'Storage.getCookies') {
  const peer = await startPeer({
    onFrame: (frame, { socket }) => {
      if (frame.opcode === 8) return void socket.end(serverFrame({ opcode: 8, payload: frame.payload }));
      const { id, method } = JSON.parse(frame.payload.toString()) as { id: number; method: string };
      const say = (message: object): void => void socket.write(serverFrame({ opcode: 1, payload: Buffer.from(JSON.stringify(message)) }));
      if (method === hostile) {
        const [before, after] =
          method === 'Storage.getCookies'
            ? [`{"id":${id},"result":{"cookies":[`, ']}}']
            : [`{"id":${id},"result":{"result":{"value":{"origin":"${ORIGIN}","entries":[`, ']}}}}'];
        return void socket.write(reply(before, after));
      }
      say({ id, result: results[method] ?? {} });
      if (method === 'Page.navigate') say({ method: 'Page.lifecycleEvent', sessionId: 'S', params: { name: 'load', loaderId: 'L' } });
    },
  });
  // the high-water mark, in KiB: a parse holds the event loop, so no timer sees the peak. It only rises, and on Linux a
  // process starts with that of its parent: a mark the read did not move says nothing was held above it
  const before = { rss: process.memoryUsage().rss, mark: process.resourceUsage().maxRSS };
  const why = await importFromChrome({ endpoint: peer.url, origins: [ORIGIN] }).then(
    () => undefined,
    (error: NothingSaved) => error.why,
  );
  const mark = process.resourceUsage().maxRSS;
  return { why, growth: mark > before.mark ? mark * 1024 - before.rss : 0 };
}

describe('a 32 MiB reply of empty objects', () => {
  it.each(['Storage.getCookies', 'Runtime.evaluate'] as const)('to %s is refused before it is parsed', async (method) => {
    const run = await read(method);

    expect(run.growth).toBeLessThan(GROWTH_LIMIT);
    expect(run.why).toBe('Chrome could not be read');
  });
});
