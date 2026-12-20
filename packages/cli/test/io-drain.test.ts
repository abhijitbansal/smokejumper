import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { drainOf } from '../src/io';

/** A writable whose reader takes nothing until `release` is called: a pipe whose other end is not reading. */
function stalledReader(): { stream: Writable; release: () => void } {
  const held: Array<() => void> = [];
  const stream = new Writable({
    highWaterMark: 16,
    write(_chunk, _encoding, done) {
      held.push(done);
    },
  });
  return { stream, release: () => held.splice(0).forEach((done) => done()) };
}

/** `true` when `promise` has settled by the time the microtasks and one macrotask have run. */
async function settledSoon(promise: Promise<void>): Promise<boolean> {
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  return settled;
}

describe('drainOf', () => {
  it('resolves at once for a stream that has room', async () => {
    const { stream } = stalledReader();
    stream.write('ab');

    expect(stream.writableNeedDrain).toBe(false);
    expect(await settledSoon(drainOf(stream))).toBe(true);
  });

  it('waits while the reader has not taken what was written, and resolves when it has', async () => {
    const { stream, release } = stalledReader();
    expect(stream.write('x'.repeat(100))).toBe(false);

    const drained = drainOf(stream);
    // control: the stream does need a drain, so a wait that returned at once would be wrong
    expect(stream.writableNeedDrain).toBe(true);
    expect(await settledSoon(drained)).toBe(false);

    release();
    expect(await settledSoon(drained)).toBe(true);
  });

  it('resolves when the stream is destroyed before the reader took the text, so a closed pipe does not hang the command', async () => {
    const { stream } = stalledReader();
    stream.on('error', () => {});
    stream.write('x'.repeat(100));

    const drained = drainOf(stream);
    expect(await settledSoon(drained)).toBe(false);

    stream.destroy();
    expect(await settledSoon(drained)).toBe(true);
  });

  it('resolves when the stream fails, and leaves no listener behind', async () => {
    const { stream } = stalledReader();
    stream.on('error', () => {});
    stream.write('x'.repeat(100));
    const before = stream.listenerCount('drain') + stream.listenerCount('close');

    const drained = drainOf(stream);
    stream.destroy(new Error('EPIPE'));
    await drained;

    expect(stream.listenerCount('drain') + stream.listenerCount('close')).toBe(before);
  });
});
