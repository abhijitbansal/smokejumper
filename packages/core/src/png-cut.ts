/**
 * Cuts rows out of a PNG the browser wrote. The slices of a page come from its one full picture this way, so they show what
 * it shows: each capture of the whole page tells the page that its window changed, and a page that then loads a picture anew
 * lost it in the next slice.
 */
import { promisify } from 'node:util';
import { crc32, deflate, inflate } from 'node:zlib';

const deflated = promisify(deflate);
const inflated = promisify(inflate) as (data: Buffer, options: { maxOutputLength: number }) => Promise<Buffer>;

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const HEADER_LENGTH = 13;
/** Values of a pixel by the colour type of the header: red, green and blue, and those with alpha. The browser writes no other. */
const CHANNELS: Readonly<Record<number, number>> = { 2: 3, 6: 4 };
/** More than any picture the page pass takes: 4,000 by 12,000 px with alpha. */
const MAX_DATA_BYTES = 200_000_000;

export interface Picture {
  width: number;
  height: number;
  /** A PNG of `height` rows from row `from` on. */
  cut: (from: number, height: number) => Promise<Buffer>;
}

/** The chunks of a PNG by name, or none when it is none or ends in the middle. */
function chunksOf(bytes: Buffer): { header: Buffer; data: Buffer } | undefined {
  if (!bytes.subarray(0, SIGNATURE.length).equals(SIGNATURE)) return undefined;
  const data: Buffer[] = [];
  let header: Buffer | undefined;
  for (let at = SIGNATURE.length; at + 12 <= bytes.length; ) {
    const type = bytes.toString('ascii', at + 4, at + 8);
    const end = at + 8 + bytes.readUInt32BE(at);
    if (end + 4 > bytes.length) return undefined;
    if (type === 'IHDR') header = bytes.subarray(at + 8, end);
    if (type === 'IDAT') data.push(bytes.subarray(at + 8, end));
    if (type === 'IEND') return header?.length === HEADER_LENGTH ? { header, data: Buffer.concat(data) } : undefined;
    at = end + 4;
  }
  return undefined;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** The guess of the Paeth filter: of left, up and corner the one nearest to left + up - corner. */
function paeth(left: number, up: number, corner: number): number {
  const byLeft = Math.abs(up - corner);
  const byUp = Math.abs(left - corner);
  const byCorner = Math.abs(left + up - 2 * corner);
  return byLeft <= byUp && byLeft <= byCorner ? left : byUp <= byCorner ? up : corner;
}

/** Turns `row`, which holds the values of the row above, into those of the row that `stored` holds, its filter first. */
function decodeRow(stored: Buffer, row: Buffer, channels: number): void {
  const filter = stored[0];
  const above = filter === 4 ? Buffer.from(row) : undefined;
  for (let i = 0; i < row.length; i++) {
    const value = stored[i + 1] as number;
    const left = i >= channels ? (row[i - channels] as number) : 0;
    const up = row[i] as number;
    if (filter === 0) row[i] = value;
    else if (filter === 1) row[i] = value + left;
    else if (filter === 2) row[i] = value + up;
    else if (filter === 3) row[i] = value + ((left + up) >> 1);
    else row[i] = value + paeth(left, up, i >= channels ? ((above as Buffer)[i - channels] as number) : 0);
  }
}

/**
 * The picture in `bytes`, or none when it is not a whole PNG of 8 bits a value, in full colour and not interlaced. A cut
 * needs the values of its first row alone: the rows below are stored as differences to it and go over as they are.
 */
export async function openPicture(bytes: Buffer): Promise<Picture | undefined> {
  const chunks = chunksOf(bytes);
  if (chunks === undefined) return undefined;
  const { header } = chunks;
  const [width, height, channels] = [header.readUInt32BE(0), header.readUInt32BE(4), CHANNELS[header[9] as number]];
  if (channels === undefined || header[8] !== 8 || header[12] !== 0) return undefined;
  const stride = 1 + width * channels;
  const size = stride * height;
  if (size === 0 || size > MAX_DATA_BYTES) return undefined;
  const stored = await inflated(chunks.data, { maxOutputLength: size }).catch(() => undefined);
  if (stored?.length !== size) return undefined;
  const storedRow = (y: number): Buffer => stored.subarray(y * stride, (y + 1) * stride);

  const row = Buffer.alloc(stride - 1);
  let decoded = -1;
  const decodeTo = (y: number): void => {
    if (y < decoded) {
      row.fill(0);
      decoded = -1;
    }
    while (decoded < y) decodeRow(storedRow(++decoded), row, channels);
  };
  const cut = async (from: number, rows: number): Promise<Buffer> => {
    if (!(from >= 0 && rows > 0 && from + rows <= height)) throw new Error(`rows ${from} to ${from + rows} of a picture of ${height}`);
    decodeTo(from);
    const data = Buffer.concat([Buffer.from([0]), row, stored.subarray((from + 1) * stride, (from + rows) * stride)]);
    const size = Buffer.from(header);
    size.writeUInt32BE(rows, 4);
    return Buffer.concat([SIGNATURE, chunk('IHDR', size), chunk('IDAT', await deflated(data)), chunk('IEND', Buffer.alloc(0))]);
  };
  return { width, height, cut };
}
