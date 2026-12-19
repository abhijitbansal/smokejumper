// The frames of a WebSocket (RFC 6455), for a client that asked for no extension. What the server sends is checked on each
// header, before its payload is stored, against the limits of one message and of the connection. They bound what is read;
// what a message costs once parsed is bounded apart, by its count of values (chrome-reply.ts).
import { randomFillSync } from 'node:crypto';

/** The most that one message may hold, in bytes of payload. Chrome's reply to `Storage.getCookies` is a few MB for a large profile. */
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
/** The most frames one message may have: without it, empty fragments would be stored without end. */
export const MAX_FRAMES_PER_MESSAGE = 16_384;
/**
 * The most that all the messages of one connection may hold, and the most frames it may have, control frames included.
 * They bound what a peer can make this process read in one `auth from-chrome`, whatever its messages say.
 */
export const MAX_CONNECTION_BYTES = 8 * MAX_MESSAGE_BYTES;
export const MAX_CONNECTION_FRAMES = 100_000;

export const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

const FIN = 0x80;
const RESERVED_BITS = 0x70;
const OPCODE_BITS = 0x0f;
const MASKED = 0x80;
const LENGTH_BITS = 0x7f;
/** The 7-bit length that says the length is in the next 2 bytes, and the one for the next 8. */
const LENGTH_IN_2 = 126;
const LENGTH_IN_8 = 127;
const LONGEST_HEADER = 10;
const MAX_CONTROL_BYTES = 125;
const MASK_BYTES = 4;

export interface FrameHandlers {
  text(text: string): void;
  ping(payload: Buffer): void;
  close(payload: Buffer): void;
  /** The server broke the protocol or a limit. Nothing is read after this. */
  fail(): void;
}

interface Header {
  isFinal: boolean;
  hasReservedBit: boolean;
  isMasked: boolean;
  opcode: number;
  length: number;
}

/** The bytes of a header whose first `have` bytes are in `head`. */
function headerSize(head: Buffer, have: number): number {
  if (have < 2) return 2;
  const short = head[1]! & LENGTH_BITS;
  return short === LENGTH_IN_2 ? 4 : short === LENGTH_IN_8 ? LONGEST_HEADER : 2;
}

function headerOf(head: Buffer): Header {
  const short = head[1]! & LENGTH_BITS;
  return {
    isFinal: (head[0]! & FIN) !== 0,
    hasReservedBit: (head[0]! & RESERVED_BITS) !== 0,
    isMasked: (head[1]! & MASKED) !== 0,
    opcode: head[0]! & OPCODE_BITS,
    // a length with its top bit set is far over every limit here, so it needs no check of its own
    length: short === LENGTH_IN_2 ? head.readUInt16BE(2) : short === LENGTH_IN_8 ? Number(head.readBigUInt64BE(2)) : short,
  };
}

/** The data frames of the message that has not ended. */
interface Message {
  parts: Buffer[];
  bytes: number;
}

const isControl = (opcode: number): boolean => opcode === OPCODE.close || opcode === OPCODE.ping || opcode === OPCODE.pong;

/** Whether a frame with `header` may come now, `message` being the one that is open. */
function isAllowed(header: Header, message: Message | undefined): boolean {
  if (header.hasReservedBit || header.isMasked) return false;
  if (isControl(header.opcode)) return header.isFinal && header.length <= MAX_CONTROL_BYTES;
  // CDP sends text only: a binary frame, like a reserved opcode, is refused
  if (header.opcode !== (message ? OPCODE.continuation : OPCODE.text)) return false;
  return (message?.parts.length ?? 0) < MAX_FRAMES_PER_MESSAGE && (message?.bytes ?? 0) + header.length <= MAX_MESSAGE_BYTES;
}

/** The text of a whole message, or undefined when it is not UTF-8. */
function textOf(parts: Buffer[]): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(parts.length === 1 ? parts[0] : Buffer.concat(parts));
  } catch {
    return undefined;
  }
}

/** Acts on a whole control frame. False when nothing more is to be read. */
function control(on: FrameHandlers, opcode: number, payload: Buffer): boolean {
  if (opcode === OPCODE.ping) on.ping(payload);
  if (opcode !== OPCODE.close) return true;
  // one byte is half a status code
  if (payload.length === 1) on.fail();
  else on.close(payload);
  return false;
}

/** Joins the data frames of a message and tells `on` what the frames say. */
function messages(on: FrameHandlers) {
  let open: Message | undefined;
  let frames = 0;
  let bytes = 0;
  return {
    /** False when no frame with `header` may come now. Said before its payload is read, or a byte of it stored. */
    admit(header: Header): boolean {
      frames += 1;
      bytes += header.length;
      if (frames > MAX_CONNECTION_FRAMES || bytes > MAX_CONNECTION_BYTES || !isAllowed(header, open)) return false;
      if (!isControl(header.opcode)) {
        open ??= { parts: [], bytes: 0 };
        open.bytes += header.length;
      }
      return true;
    },
    /** Acts on a whole frame that was admitted. False when nothing more is to be read. */
    take(header: Header, payload: Buffer): boolean {
      if (isControl(header.opcode)) return control(on, header.opcode, payload);
      open!.parts.push(payload);
      if (!header.isFinal) return true;
      const text = textOf(open!.parts);
      open = undefined;
      if (text === undefined) on.fail();
      else on.text(text);
      return text !== undefined;
    },
  };
}

/**
 * Takes the bytes from the server in chunks of any size and tells `on` what they hold. A payload is copied into one
 * buffer of the declared size as it arrives, so small chunks are not kept.
 */
export function frameReader(on: FrameHandlers): (chunk: Buffer) => void {
  const frames = messages(on);
  const head = Buffer.alloc(LONGEST_HEADER);
  let have = 0;
  let body: { header: Header; payload: Buffer; filled: number } | undefined;
  let isOver = false;

  return (chunk) => {
    let at = 0;
    while (!isOver) {
      if (!body) {
        const copied = chunk.copy(head, have, at, at + headerSize(head, have) - have);
        at += copied;
        have += copied;
        // how long the header is can be told only from its first 2 bytes
        if (have < headerSize(head, have)) {
          if (at === chunk.length) return;
          continue;
        }
        const header = headerOf(head);
        have = 0;
        isOver = !frames.admit(header);
        if (isOver) return on.fail();
        body = { header, payload: Buffer.allocUnsafe(header.length), filled: 0 };
      }
      const copied = chunk.copy(body.payload, body.filled, at, at + body.payload.length - body.filled);
      at += copied;
      body.filled += copied;
      if (body.filled < body.payload.length) return;
      const { header, payload } = body;
      body = undefined;
      isOver = !frames.take(header, payload);
    }
  };
}

/** One final frame of the client: masked with a new random key, as a client's frames must be. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const { length } = payload;
  const extended = length < LENGTH_IN_2 ? 0 : length <= 0xffff ? 2 : 8;
  const start = 2 + extended + MASK_BYTES;
  const frame = Buffer.allocUnsafe(start + length);
  frame[0] = FIN | opcode;
  frame[1] = MASKED | (extended === 0 ? length : extended === 2 ? LENGTH_IN_2 : LENGTH_IN_8);
  if (extended === 2) frame.writeUInt16BE(length, 2);
  if (extended === 8) frame.writeBigUInt64BE(BigInt(length), 2);
  randomFillSync(frame, start - MASK_BYTES, MASK_BYTES);
  for (let index = 0; index < length; index += 1) frame[start + index] = payload[index]! ^ frame[start - MASK_BYTES + (index % MASK_BYTES)]!;
  return frame;
}
