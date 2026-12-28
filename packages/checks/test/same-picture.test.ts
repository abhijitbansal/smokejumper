import { deflateSync } from 'node:zlib';
import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { samePicture } from '../src/same-picture';

interface Picture {
  width: number;
  height: number;
  channels: 3 | 4;
  /** the values row by row */
  data: number[];
}

/** The five filters of PNG, applied forwards, as the format writes them (its own decoder reads them backwards). */
function filtered(row: number[], above: number[], filter: number, step: number): number[] {
  return row.map((value, i) => {
    const [left, up, corner] = [row[i - step] ?? 0, above[i] ?? 0, above[i - step] ?? 0];
    const guess = left + up - corner;
    const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
    const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
    const predicted = [0, left, up, Math.floor((left + up) / 2), paeth][filter]!;
    return (value - predicted + 256) % 256;
  });
}

function png({ width, height, channels, data }: Picture, filterOf: (row: number) => number = () => 0): Buffer {
  const chunk = (type: string, body: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    // the checksum is not read
    return Buffer.concat([length, Buffer.from(type), body, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, channels === 3 ? 2 : 6, 0, 0, 0], 8);
  const rows: number[] = [];
  const size = width * channels;
  for (let y = 0; y < height; y += 1) {
    const row = data.slice(y * size, (y + 1) * size);
    const above = y === 0 ? [] : data.slice((y - 1) * size, y * size);
    rows.push(filterOf(y), ...filtered(row, above, filterOf(y), channels));
  }
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const gray = (values: number[]): Picture => ({ width: values.length, height: 1, channels: 3, data: values.flatMap((v) => [v, v, v]) });

describe('samePicture', () => {
  it('takes a difference of up to three levels, as two paintings of one screen have, for none', () => {
    expect(samePicture(png(gray([100, 200, 50])), png(gray([101, 200, 47])))).toBe(true);
  });

  it('tells apart a pixel that differs by four levels', () => {
    expect(samePicture(png(gray([100, 200, 50])), png(gray([100, 196, 50])))).toBe(false);
  });

  it('tells apart pictures of different sizes', () => {
    expect(samePicture(png(gray([1, 2])), png(gray([1, 2, 3])))).toBe(false);
  });

  it('refuses what is not a picture it can read', () => {
    expect(() => samePicture(Buffer.from('not a picture'), png(gray([1])))).toThrow('cannot read the picture');
  });

  const picture = fc
    .record({ width: fc.integer({ min: 1, max: 6 }), height: fc.integer({ min: 1, max: 6 }), channels: fc.constantFrom(3 as const, 4 as const) })
    .chain((size) => fc.record({ data: fc.array(fc.integer({ min: 0, max: 255 }), { minLength: size.width * size.height * size.channels, maxLength: size.width * size.height * size.channels }) }).map((body) => ({ ...size, ...body })));

  test.prop([picture, fc.array(fc.integer({ min: 0, max: 4 }), { minLength: 6, maxLength: 6 })])('reads the pixels whatever filters the rows were written with', (shown, filters) => {
    const plain = png(shown);
    const written = png(shown, (row) => filters[row]!);
    const changed = png({ ...shown, data: shown.data.map((v, i) => (i === shown.data.length - 1 ? (v + 128) % 256 : v)) }, (row) => filters[row]!);

    expect(samePicture(plain, written)).toBe(true);
    expect(samePicture(plain, changed)).toBe(false);
  });
});
