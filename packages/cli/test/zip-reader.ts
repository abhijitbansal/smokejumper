// A small zip reader written for the tests, from the file format and not from the writer: what a tool would find in the file.
import { inflateRawSync } from 'node:zlib';

export interface ZipFile {
  name: string;
  data: Buffer;
  flags: number;
  method: number;
  /** the date of the entry, as the two DOS fields say it, in local time */
  date: Date;
  crc: number;
  unixMode: number;
}

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crcOf(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = (TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const dosDate = (date: number, time: number): Date =>
  new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2);

/** The entries in the order of the central directory. Throws when a header, a size or the place of a record does not fit. */
export function readZip(zip: Buffer): ZipFile[] {
  const end = zip.length - 22;
  if (zip.readUInt32LE(end) !== 0x06054b50) throw new Error('no end record at the end of the file');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (at + zip.readUInt32LE(end + 12) !== end) throw new Error('the central directory does not end where the end record starts');
  const files: ZipFile[] = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`no central record ${i}`);
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`no local header for ${name}`);
    const same = [
      [zip.readUInt16LE(local + 6), flags],
      [zip.readUInt16LE(local + 8), method],
      [zip.readUInt32LE(local + 14), crc],
      [zip.readUInt32LE(local + 18), packed],
      [zip.readUInt32LE(local + 22), size],
    ];
    if (same.some(([a, b]) => a !== b)) throw new Error(`the local header of ${name} differs from its central record`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const stored = zip.subarray(start, start + packed);
    const data = method === 8 ? inflateRawSync(stored) : Buffer.from(stored);
    if (data.length !== size || crcOf(data) !== crc) throw new Error(`the content of ${name} does not match its size or its CRC`);
    files.push({ name, data, flags, method, date: dosDate(zip.readUInt16LE(at + 14), zip.readUInt16LE(at + 12)), crc, unixMode: zip.readUInt32LE(at + 38) >>> 16 });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}
