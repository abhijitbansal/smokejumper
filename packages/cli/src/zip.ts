/**
 * A zip writer on node:zlib (D416): no zip64, UTF-8 names, one file at a time as a stream, so memory does not grow with the run.
 * The sizes and the CRC of a file are written into its local header after its content, so no data descriptor is needed.
 */
import type { FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

export interface ZipEntry {
  /** with `/` between folders, relative, no `..` */
  name: string;
  mtime: Date;
  /** the content itself, or a function that gives it as a stream when the entry's turn comes: one file is open at a time, so memory does not grow with the run */
  from: { open: () => Promise<Readable> } | { content: Buffer };
}

/** Compressed already: stored as they are. */
const STORED = /\.(?:png|jpe?g|webp|zip)$/i;
const UTF8_NAMES = 0x0800;
/** Unix, zip 2.0 features: `unzip` and Archive Utility then read the file rights. */
const MADE_BY = 0x0314;
const NEEDS = 20;
const FILE_RIGHTS = (0o100644 << 16) >>> 0;

interface Written {
  name: Buffer;
  method: number;
  time: number;
  date: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
}

/** The first and the last moment the two DOS fields can say, in local time (the seconds are in steps of two). */
const FIRST_DOS = { date: (1 << 5) | 1, time: 0 };
const LAST_DOS = { date: (127 << 9) | (12 << 5) | 31, time: (23 << 11) | (59 << 5) | 29 };

/**
 * The DOS date and time of a file. They run from 1980-01-01 00:00:00 to 2107-12-31 23:59:58: a file dated outside that gets the
 * nearest end of it (date and time together), and the zip is written.
 */
function dosStamp(at: Date): { date: number; time: number } {
  const year = at.getFullYear();
  if (year < 1980) return FIRST_DOS;
  if (year > 2107) return LAST_DOS;
  return { date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(), time: (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1) };
}

/** The fields a local header and a central record share, from "version needed" to the length of the name. */
function shared(entry: Written): Buffer {
  const fields = Buffer.alloc(26);
  fields.writeUInt16LE(NEEDS, 0);
  fields.writeUInt16LE(UTF8_NAMES, 2);
  fields.writeUInt16LE(entry.method, 4);
  fields.writeUInt16LE(entry.time, 6);
  fields.writeUInt16LE(entry.date, 8);
  fields.writeUInt32LE(entry.crc, 10);
  fields.writeUInt32LE(entry.packed, 14);
  fields.writeUInt32LE(entry.size, 18);
  fields.writeUInt16LE(entry.name.length, 22);
  return fields;
}

const signature = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};

const localHeader = (entry: Written): Buffer => Buffer.concat([signature(0x04034b50), shared(entry), entry.name]);

function centralRecord(entry: Written): Buffer {
  const madeBy = Buffer.alloc(2);
  madeBy.writeUInt16LE(MADE_BY);
  // comment length, disk, internal attributes, external attributes, place of the local header
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(FILE_RIGHTS, 6);
  tail.writeUInt32LE(entry.offset, 10);
  return Buffer.concat([signature(0x02014b50), madeBy, shared(entry), tail, entry.name]);
}

function endRecord(count: number, length: number, offset: number): Buffer {
  const record = Buffer.alloc(22);
  record.writeUInt32LE(0x06054b50, 0);
  record.writeUInt16LE(count, 8);
  record.writeUInt16LE(count, 10);
  record.writeUInt32LE(length, 12);
  record.writeUInt32LE(offset, 16);
  return record;
}

async function writeAt(handle: FileHandle, bytes: Buffer, position: number): Promise<void> {
  let done = 0;
  while (done < bytes.length) done += (await handle.write(bytes, done, bytes.length - done, position + done)).bytesWritten;
}

/** Writes the content of `entry` at `start` and fills in its CRC and sizes. */
async function writeContent(handle: FileHandle, entry: ZipEntry, written: Written, start: number, signal?: AbortSignal): Promise<void> {
  const source = 'content' in entry.from ? Readable.from([entry.from.content]) : await entry.from.open();
  const counted = async function* (chunks: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    for await (const chunk of chunks) {
      written.crc = crc32(chunk, written.crc);
      written.size += chunk.length;
      yield chunk;
    }
  };
  const save = async (chunks: AsyncIterable<Buffer>): Promise<void> => {
    for await (const chunk of chunks) {
      await writeAt(handle, chunk, start + written.packed);
      written.packed += chunk.length;
    }
  };
  // the signal ends the pipeline inside one entry too, so a very large file does not run on after a Ctrl-C
  const options = signal === undefined ? {} : { signal };
  if (written.method === 0) await pipeline(source, counted, save, options);
  else await pipeline(source, counted, createDeflateRaw(), save, options);
}

/**
 * Writes `entries`, in the order given, into the empty file of `handle`, and returns the size of the zip. A `signal` that is aborted
 * stops it before the next entry, and inside the entry that is being written, with an `AbortError`.
 */
export async function writeZip(handle: FileHandle, entries: readonly ZipEntry[], signal?: AbortSignal): Promise<number> {
  const records: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    signal?.throwIfAborted();
    const stamp = dosStamp(entry.mtime);
    const written: Written = {
      name: Buffer.from(entry.name, 'utf8'),
      method: STORED.test(entry.name) ? 0 : 8,
      time: stamp.time,
      date: stamp.date,
      crc: 0,
      packed: 0,
      size: 0,
      offset,
    };
    const start = offset + localHeader(written).length;
    await writeContent(handle, entry, written, start, signal);
    await writeAt(handle, localHeader(written), offset);
    records.push(centralRecord(written));
    offset = start + written.packed;
  }
  const directory = Buffer.concat(records);
  const end = Buffer.concat([directory, endRecord(records.length, directory.length, offset)]);
  await writeAt(handle, end, offset);
  return offset + end.length;
}
