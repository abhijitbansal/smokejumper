/**
 * A zip writer on node:zlib (D416): no zip64, UTF-8 names, one file at a time as a stream, so memory does not grow with the run.
 * The sizes and the CRC of a file are written into its local header after its content, so no data descriptor is needed.
 */
import { createReadStream } from 'node:fs';
import { type FileHandle, readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

export interface ZipEntry {
  /** with `/` between folders, relative, no `..` */
  name: string;
  mtime: Date;
  /** a file to read, with `change` to read it whole and rewrite it when its turn comes, or the content itself */
  from: { path: string; change?: (content: Buffer) => Buffer } | { content: Buffer };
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

const dosTime = (at: Date): number => (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
/** The DOS date starts in 1980: an older file gets 1980-01-01. */
const dosDate = (at: Date): number =>
  at.getFullYear() < 1980 ? (1 << 5) | 1 : ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();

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

/** A file as it is on disk is streamed; one that is changed is read here, so only one of them is in memory at a time. */
async function sourceOf(from: ZipEntry['from']): Promise<Readable> {
  if ('content' in from) return Readable.from([from.content]);
  return from.change === undefined ? createReadStream(from.path) : Readable.from([from.change(await readFile(from.path))]);
}

/** Writes the content of `entry` at `start` and fills in its CRC and sizes. */
async function writeContent(handle: FileHandle, entry: ZipEntry, written: Written, start: number): Promise<void> {
  const source = await sourceOf(entry.from);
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
  if (written.method === 0) await pipeline(source, counted, save);
  else await pipeline(source, counted, createDeflateRaw(), save);
}

/** Writes `entries`, in the order given, into the empty file of `handle`, and returns the size of the zip. */
export async function writeZip(handle: FileHandle, entries: readonly ZipEntry[]): Promise<number> {
  const records: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const written: Written = {
      name: Buffer.from(entry.name, 'utf8'),
      method: STORED.test(entry.name) ? 0 : 8,
      time: dosTime(entry.mtime),
      date: dosDate(entry.mtime),
      crc: 0,
      packed: 0,
      size: 0,
      offset,
    };
    const start = offset + localHeader(written).length;
    await writeContent(handle, entry, written, start);
    await writeAt(handle, localHeader(written), offset);
    records.push(centralRecord(written));
    offset = start + written.packed;
  }
  const directory = Buffer.concat(records);
  const end = Buffer.concat([directory, endRecord(records.length, directory.length, offset)]);
  await writeAt(handle, end, offset);
  return offset + end.length;
}
