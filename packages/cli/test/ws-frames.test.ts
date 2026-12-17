// The frames of the connection to Chrome (RFC 6455): what a server may send and what ends the connection. Bytes are pushed
// straight into the reader, so a split at any boundary is exercised, which a socket cannot promise (TCP joins writes).
import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import {
  encodeFrame,
  frameReader,
  MAX_CONNECTION_BYTES,
  MAX_CONNECTION_FRAMES,
  MAX_FRAMES_PER_MESSAGE,
  MAX_MESSAGE_BYTES,
  OPCODE,
} from '../src/auth/ws-frames';
import { serverFrame } from './ws-peer';

const MIB = 1024 * 1024;

/** Everything the reader says about the bytes pushed into it, in order. */
function reading() {
  const said: string[] = [];
  const push = frameReader({
    text: (text) => void said.push(`text:${text}`),
    ping: (payload) => void said.push(`ping:${payload.toString('latin1')}`),
    close: (payload) => void said.push(`close:${payload.toString('hex')}`),
    fail: () => void said.push('fail'),
  });
  return { said, push };
}

function read(...chunks: Buffer[]): string[] {
  const { said, push } = reading();
  for (const chunk of chunks) push(chunk);
  return said;
}

const text = (value: string | Buffer, options: { fin?: boolean; opcode?: number } = {}) =>
  serverFrame({ opcode: OPCODE.text, payload: Buffer.from(value), ...options });

describe('a message', () => {
  it.each([
    ['empty', ''],
    ['short', '{"id":1}'],
    ['of 125 bytes, the longest with a 7-bit length', 'a'.repeat(125)],
    ['of 126 bytes, the shortest with a 16-bit length', 'b'.repeat(126)],
    ['of 65535 bytes, the longest with a 16-bit length', 'c'.repeat(65_535)],
    ['of 65536 bytes, the shortest with a 64-bit length', 'd'.repeat(65_536)],
  ])('%s is read whole', (_what, value) => {
    expect(read(text(value))).toEqual([`text:${value}`]);
  });

  it('in fragments is read once, when the last one arrives', () => {
    const { said, push } = reading();
    push(text('Chro', { fin: false }));
    push(serverFrame({ fin: false, opcode: OPCODE.continuation, payload: Buffer.from('m') }));
    const before = [...said];
    push(serverFrame({ opcode: OPCODE.continuation, payload: Buffer.from('e') }));

    expect(before).toEqual([]);
    expect(said).toEqual(['text:Chrome']);
  });

  it('cut inside a character between two fragments is decoded as one', () => {
    const bytes = Buffer.from('é€😀');

    const said = read(text(bytes.subarray(0, 3), { fin: false }), serverFrame({ opcode: OPCODE.continuation, payload: bytes.subarray(3) }));

    expect(said).toEqual(['text:é€😀']);
  });

  it('with a ping between two fragments is still read, after the ping', () => {
    const said = read(
      text('a', { fin: false }),
      serverFrame({ opcode: OPCODE.ping, payload: Buffer.from('p') }),
      serverFrame({ opcode: OPCODE.continuation, payload: Buffer.from('b') }),
    );

    expect(said).toEqual(['ping:p', 'text:ab']);
  });

  it('arrives the same when every byte comes alone, header bytes and the bytes of a character included', () => {
    const stream = Buffer.concat([
      text('é€😀', { fin: false }),
      serverFrame({ opcode: OPCODE.continuation, payload: Buffer.from('x'.repeat(300)) }),
      serverFrame({ opcode: OPCODE.ping, payload: Buffer.from('p') }),
      text('y'.repeat(70_000)),
    ]);
    const { said, push } = reading();

    for (let index = 0; index < stream.length; index += 1) push(stream.subarray(index, index + 1));

    expect(said).toEqual([`text:é€😀${'x'.repeat(300)}`, 'ping:p', `text:${'y'.repeat(70_000)}`]);
  });

  // whatever TCP does to the stream, the same messages come out
  prop.prop([
    fc.array(fc.string({ unit: 'binary', maxLength: 300 }), { minLength: 1, maxLength: 5 }),
    fc.array(fc.nat(2_000), { maxLength: 12 }),
  ])('is the same for any split of the stream into chunks', (messages, cuts) => {
    const stream = Buffer.concat(
      messages.flatMap((message) => {
        const bytes = Buffer.from(message);
        const half = Math.floor(bytes.length / 2);
        return [text(bytes.subarray(0, half), { fin: false }), serverFrame({ opcode: OPCODE.continuation, payload: bytes.subarray(half) })];
      }),
    );
    const at = [0, ...cuts.map((cut) => cut % (stream.length + 1)).sort((a, b) => a - b), stream.length];

    const said = read(...at.slice(1).map((end, index) => stream.subarray(at[index], end)));

    // a lone surrogate cannot be written as UTF-8: what was written is what must be read
    expect(said).toEqual(messages.map((message) => `text:${Buffer.from(message).toString()}`));
  });
});

describe('what fails the connection', () => {
  it.each([
    ['RSV1, which is how a compressed message is marked', 0x40],
    ['RSV2', 0x20],
    ['RSV3', 0x10],
  ])('a frame with %s', (_what, bit) => {
    const marked = text('{}');
    marked[0] = marked[0]! | bit;

    expect(read(marked)).toEqual(['fail']);
  });

  it('a masked frame from the server', () => {
    expect(read(encodeFrame(OPCODE.text, Buffer.from('{}')))).toEqual(['fail']);
  });

  it.each([
    ['binary, which CDP never sends', 0x2],
    ['the reserved data opcode 3', 0x3],
    ['the reserved data opcode 7', 0x7],
    ['the reserved control opcode 11', 0xb],
    ['the reserved control opcode 15', 0xf],
  ])('a frame that is %s', (_what, opcode) => {
    expect(read(serverFrame({ opcode, payload: Buffer.from('x') }))).toEqual(['fail']);
  });

  it.each([
    ['close', OPCODE.close],
    ['ping', OPCODE.ping],
    ['pong', OPCODE.pong],
  ])('a fragmented %s', (_what, opcode) => {
    expect(read(serverFrame({ fin: false, opcode, payload: Buffer.alloc(0) }))).toEqual(['fail']);
  });

  it.each([
    ['close', OPCODE.close],
    ['ping', OPCODE.ping],
    ['pong', OPCODE.pong],
  ])('a %s of more than 125 bytes', (_what, opcode) => {
    expect(read(serverFrame({ opcode, payload: Buffer.alloc(126, 'x') }))).toEqual(['fail']);
  });

  it('a ping of 125 bytes is read (control for the row above)', () => {
    expect(read(serverFrame({ opcode: OPCODE.ping, payload: Buffer.alloc(125, 'x') }))).toEqual([`ping:${'x'.repeat(125)}`]);
  });

  it('a pong says nothing and fails nothing', () => {
    expect(read(serverFrame({ opcode: OPCODE.pong, payload: Buffer.from('x') }), text('after'))).toEqual(['text:after']);
  });

  it('a close of one byte, which holds half a status code', () => {
    expect(read(serverFrame({ opcode: OPCODE.close, payload: Buffer.from([3]) }))).toEqual(['fail']);
  });

  it('a continuation with no message open', () => {
    expect(read(serverFrame({ opcode: OPCODE.continuation, payload: Buffer.from('x') }))).toEqual(['fail']);
  });

  it('a new text frame while a message is open', () => {
    expect(read(text('a', { fin: false }), text('b'))).toEqual(['fail']);
  });

  it.each([
    ['a byte that UTF-8 never uses', Buffer.from([0xff])],
    ['a character that is cut off', Buffer.from('€').subarray(0, 2)],
  ])('a text that holds %s', (_what, bytes) => {
    expect(read(text(bytes))).toEqual(['fail']);
  });

  it('nothing pushed after a failure is read', () => {
    expect(read(serverFrame({ opcode: 0x3, payload: Buffer.alloc(0) }), text('late'))).toEqual(['fail']);
  });

  it('nothing after a close frame is read', () => {
    const close = serverFrame({ opcode: OPCODE.close, payload: Buffer.from([3, 232]) });

    expect(read(Buffer.concat([close, text('late')]), text('later'))).toEqual(['close:03e8']);
  });
});

describe('the size of a message', () => {
  const header = (declared: number, options: { fin?: boolean; opcode?: number } = {}) =>
    serverFrame({ opcode: OPCODE.text, payload: Buffer.alloc(0), declared, ...options });

  it.each([
    ['one byte over the limit', MAX_MESSAGE_BYTES + 1],
    ['1 GiB', 1024 * MIB],
    ['2 to the power of 63, a 64-bit length with its top bit set', 2 ** 63],
  ])('a frame that declares %s fails on its header, before any payload', (_what, declared) => {
    expect(read(header(declared))).toEqual(['fail']);
  });

  it('a message of exactly the limit is read', () => {
    const said = read(text(Buffer.alloc(MAX_MESSAGE_BYTES, 'x')));

    expect(said.map((line) => line.length)).toEqual([MAX_MESSAGE_BYTES + 'text:'.length]);
  });

  it('fragments that pass the limit together fail on the header that passes it', () => {
    const said = read(text(Buffer.alloc(MIB, 'x'), { fin: false }), header(MAX_MESSAGE_BYTES - MIB + 1, { opcode: OPCODE.continuation }));

    expect(said).toEqual(['fail']);
  });

  /** A message of `count` empty frames. */
  function emptyFrames(count: number): Buffer[] {
    const more = serverFrame({ fin: false, opcode: OPCODE.continuation, payload: Buffer.alloc(0) });
    return [
      text('', { fin: false }),
      ...new Array<Buffer>(count - 2).fill(more),
      serverFrame({ opcode: OPCODE.continuation, payload: Buffer.alloc(0) }),
    ];
  }

  it('a message of the most frames allowed is read', () => {
    expect(read(Buffer.concat(emptyFrames(MAX_FRAMES_PER_MESSAGE)))).toEqual(['text:']);
  });

  it('a message of one frame more fails, however little its frames hold', () => {
    expect(read(Buffer.concat(emptyFrames(MAX_FRAMES_PER_MESSAGE + 1)))).toEqual(['fail']);
  });

  it('the frames of one message are not counted against the next', () => {
    const half = Buffer.concat(emptyFrames(MAX_FRAMES_PER_MESSAGE));

    expect(read(half, half)).toEqual(['text:', 'text:']);
  });
});

// a peer that stays under every limit of one message could still be kept reading without end
describe('the size of a connection', () => {
  /** What the reader says of `count` copies of `chunk`, then of `last`: how many texts and pings, and how often it failed. */
  function counted(chunk: Buffer, count: number, last: Buffer) {
    const told = { texts: 0, pings: 0, fails: 0 };
    const push = frameReader({
      text: () => void (told.texts += 1),
      ping: () => void (told.pings += 1),
      close: () => {},
      fail: () => void (told.fails += 1),
    });
    for (let index = 0; index < count; index += 1) push(chunk);
    const before = { ...told };
    push(last);
    return { before, after: told };
  }

  it('messages of the most bytes in all are read, and one byte more fails on its header', () => {
    const messages = MAX_CONNECTION_BYTES / MAX_MESSAGE_BYTES;
    const oneByteMore = serverFrame({ opcode: OPCODE.text, payload: Buffer.alloc(0), declared: 1 });

    const { before, after } = counted(text(Buffer.alloc(MAX_MESSAGE_BYTES, 'x')), messages, oneByteMore);

    expect(messages).toBe(8);
    expect(before).toEqual({ texts: 8, pings: 0, fails: 0 });
    expect(after).toEqual({ texts: 8, pings: 0, fails: 1 });
  });

  it('the most frames in all are read, control frames included, and one more fails', () => {
    const ping = serverFrame({ opcode: OPCODE.ping, payload: Buffer.alloc(0) });
    const thousand = Buffer.concat(new Array<Buffer>(1_000).fill(ping));

    const { before, after } = counted(thousand, MAX_CONNECTION_FRAMES / 1_000, ping);

    expect(before).toEqual({ texts: 0, pings: 100_000, fails: 0 });
    expect(after).toEqual({ texts: 0, pings: 100_000, fails: 1 });
  });
});

describe('a frame of the client', () => {
  /** The test's own reading of a masked frame. */
  function unmask(frame: Buffer): { first: number; isMasked: boolean; payload: Buffer } {
    const short = frame[1]! & 0x7f;
    const start = short === 126 ? 4 : short === 127 ? 10 : 2;
    const mask = frame.subarray(start, start + 4);
    const payload = Buffer.from(frame.subarray(start + 4).map((byte, index) => byte ^ mask[index % 4]!));
    return { first: frame[0]!, isMasked: (frame[1]! & 0x80) !== 0, payload };
  }

  it.each([
    [0, 1 + 1 + 4],
    [125, 2 + 4 + 125],
    [126, 4 + 4 + 126],
    [65_535, 4 + 4 + 65_535],
    [65_536, 10 + 4 + 65_536],
  ])('of %i bytes is final, masked and the shortest frame that holds it', (size, frameLength) => {
    const payload = Buffer.alloc(size, 'q');

    const frame = encodeFrame(OPCODE.text, payload);

    expect(frame.length).toBe(Math.max(frameLength, 2 + 4));
    expect(unmask(frame)).toEqual({ first: 0x81, isMasked: true, payload });
  });

  it('has a new mask each time', () => {
    const masks = [1, 2].map(() => encodeFrame(OPCODE.text, Buffer.alloc(8)).subarray(2, 6).toString('hex'));

    expect(masks[0]).not.toBe(masks[1]);
  });
});
