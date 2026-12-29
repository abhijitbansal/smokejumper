import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { openPicture } from '../src/png-cut';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

interface Shape {
  width: number;
  height: number;
  channels: 3 | 4;
  /** the filter of each row, over and over */
  filters: number[];
}

/** A value for each byte of the picture that no neighbour shares by chance. */
const valueAt = (row: number, byte: number): number => (row * 37 + byte * 11 + ((row * byte) % 7) * 29) & 255;

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** A PNG written by the definition of the five filters, its image data in two parts. */
function png({ width, height, channels, filters }: Shape, header: { depth?: number; colour?: number; interlace?: number } = {}): Buffer {
  const stride = width * channels;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = filters[y % filters.length] as number;
    rows[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? valueAt(y, i - channels) : 0;
      const up = y > 0 ? valueAt(y - 1, i) : 0;
      const corner = i >= channels && y > 0 ? valueAt(y - 1, i - channels) : 0;
      const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter] as number;
      rows[y * (stride + 1) + 1 + i] = (valueAt(y, i) - guess) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([header.depth ?? 8, header.colour ?? (channels === 4 ? 6 : 2), 0, 0, header.interlace ?? 0], 8);
  const data = deflateSync(rows);
  const half = data.length >> 1;
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('tEXt', Buffer.from('a\0b')), chunk('IDAT', data.subarray(0, half)), chunk('IDAT', data.subarray(half)), chunk('IEND', Buffer.alloc(0))]);
}

/** The pixels of a PNG by a second reading of the definition, with the sums of its chunks checked. */
function pixels(bytes: Buffer): { width: number; height: number; rows: number[][] } {
  expect(bytes.subarray(0, 8)).toEqual(SIGNATURE);
  const data: Buffer[] = [];
  const types: string[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    const end = at + 8 + bytes.readUInt32BE(at);
    expect(bytes.readUInt32BE(end)).toBe(crc32(bytes.subarray(at + 4, end)));
    types.push(bytes.toString('ascii', at + 4, at + 8));
    if (types.at(-1) === 'IDAT') data.push(bytes.subarray(at + 8, end));
  }
  expect([types[0], types.at(-1)]).toEqual(['IHDR', 'IEND']);
  const [width, height, channels] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[25] === 6 ? 4 : 3];
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  expect(raw).toHaveLength((stride + 1) * height);
  const rows: number[][] = [];
  for (let y = 0; y < height; y++) {
    const row: number[] = [];
    for (let i = 0; i < stride; i++) {
      const [left, up, corner] = [row[i - channels] ?? 0, rows[y - 1]?.[i] ?? 0, rows[y - 1]?.[i - channels] ?? 0];
      const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][raw[y * (stride + 1)] as number] as number;
      row.push(((raw[y * (stride + 1) + 1 + i] as number) + guess) & 255);
    }
    rows.push(row);
  }
  return { width, height, rows };
}

const wanted = ({ width, channels }: Shape, from: number, height: number): number[][] =>
  Array.from({ length: height }, (_, y) => Array.from({ length: width * channels }, (__, i) => valueAt(from + y, i)));

describe('openPicture', () => {
  it.each<[string, number[]]>([
    ['no filter', [0]],
    ['the left filter', [1]],
    ['the filter of the row above', [2]],
    ['the average filter', [3]],
    ['the Paeth filter', [4]],
    ['all five in turn', [4, 3, 2, 1, 0]],
  ])('cuts the rows that were asked for out of a picture with %s', async (_name, filters) => {
    for (const channels of [3, 4] as const) {
      const shape: Shape = { width: 9, height: 23, channels, filters };
      const picture = await openPicture(png(shape));
      expect([picture?.width, picture?.height]).toEqual([9, 23]);
      for (const [from, height] of [[0, 10], [10, 10], [20, 3]] as const) {
        const cut = pixels(await picture!.cut(from, height));
        expect(cut).toEqual({ width: 9, height, rows: wanted(shape, from, height) });
      }
    }
  });

  it('gives the same bytes for the same rows, also when they are asked for out of order', async () => {
    const shape: Shape = { width: 5, height: 12, channels: 3, filters: [4, 2] };
    const [one, two] = [await openPicture(png(shape)), await openPicture(png(shape))];
    const last = await one!.cut(8, 4);
    await one!.cut(0, 4);
    expect(await one!.cut(8, 4)).toEqual(last);
    expect(await two!.cut(8, 4)).toEqual(last);
  });

  it('refuses rows the picture does not have', async () => {
    const picture = await openPicture(png({ width: 2, height: 4, channels: 3, filters: [0] }));
    await expect(picture!.cut(3, 2)).rejects.toThrow('rows 3 to 5 of a picture of 4');
    await expect(picture!.cut(0, 0)).rejects.toThrow('rows 0 to 0 of a picture of 4');
  });

  const SMALL: Shape = { width: 2, height: 2, channels: 3, filters: [0] };
  it.each<[string, () => Buffer]>([
    ['is no PNG', () => Buffer.from('GIF89a, and a few more bytes to be long enough')],
    ['has 16 bits a value', () => png(SMALL, { depth: 16 })],
    ['has a palette', () => png(SMALL, { colour: 3 })],
    ['is interlaced', () => png(SMALL, { interlace: 1 })],
    ['ends in the middle', () => png(SMALL).subarray(0, 60)],
    ['holds more than its size says', () => { const bytes = png({ ...SMALL, height: 9 }); bytes.writeUInt32BE(2, 20); return bytes; }],
  ])('gives none for a file that %s', async (_name, bytes) => {
    expect(await openPicture(bytes())).toBeUndefined();
  });
});
