import { gzipSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { bmp, deadCode, noise } from '../fixtures/buggy-shop/lib/perf-payload.ts';

const KB = 1024;
const BMP_HEADER_BYTES = 54;

const gzipRatio = (data: string | Uint8Array): number => gzipSync(data).length / (typeof data === 'string' ? Buffer.byteLength(data) : data.length);

describe('noise', () => {
  it('returns exactly the requested number of base-64 characters', () => {
    const text = noise(1000, 1);
    expect(text).toHaveLength(1000);
    expect(text).toMatch(/^[A-Za-z0-9+/]+$/);
  });

  it('returns the empty string for 0 bytes', () => {
    expect(noise(0, 1)).toBe('');
  });

  it('gives the same text for the same seed and another text for another seed', () => {
    expect(noise(500, 7)).toBe(noise(500, 7));
    expect(noise(500, 7)).not.toBe(noise(500, 8));
  });

  it('is not compressible below 70 percent of its size by gzip, and not above 90 percent either', () => {
    // 6 bits of entropy per 8-bit character: about 75 percent; the fixtures rely on the audit seeing a payload that stays large in transit
    const ratio = gzipRatio(noise(600 * KB, 1));
    expect(ratio).toBeGreaterThanOrEqual(0.7);
    expect(ratio).toBeLessThanOrEqual(0.9);
  });
});

describe('bmp', () => {
  const u32 = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset).getUint32(at, true);
  const u16 = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset).getUint16(at, true);

  it('writes a 24-bit header whose size fields match the data (400x300 is 360,054 bytes)', () => {
    const image = bmp(400, 300, 1);
    expect(image.length).toBe(360_054);
    expect(String.fromCharCode(image[0] as number, image[1] as number)).toBe('BM');
    expect(u32(image, 2)).toBe(360_054);
    expect(u32(image, 10)).toBe(BMP_HEADER_BYTES);
    expect(u32(image, 14)).toBe(40);
    expect(u32(image, 18)).toBe(400);
    expect(u32(image, 22)).toBe(300);
    expect(u16(image, 26)).toBe(1);
    expect(u16(image, 28)).toBe(24);
    expect(u32(image, 30)).toBe(0);
    expect(u32(image, 34)).toBe(360_000);
  });

  it('pads each row to a multiple of 4 bytes (a 3x2 image has 12-byte rows)', () => {
    const image = bmp(3, 2, 1);
    expect(image.length).toBe(BMP_HEADER_BYTES + 2 * 12);
    expect(u32(image, 2)).toBe(image.length);
    expect(u32(image, 34)).toBe(24);
    // the 3 padding bytes at the end of each row stay zero
    for (const rowEnd of [BMP_HEADER_BYTES + 12, BMP_HEADER_BYTES + 24]) expect([...image.slice(rowEnd - 3, rowEnd)]).toEqual([0, 0, 0]);
  });

  it('needs no padding when the row is already a multiple of 4 (a 40x30 image is 3,654 bytes)', () => {
    expect(bmp(40, 30, 2).length).toBe(3_654);
  });

  it('gives the same bytes for the same seed and other pixels for another seed', () => {
    expect(bmp(20, 20, 3)).toEqual(bmp(20, 20, 3));
    expect(bmp(20, 20, 3)).not.toEqual(bmp(20, 20, 4));
  });

  it('has pixels gzip cannot shrink (the image stays the size of its file in transit)', () => {
    expect(gzipRatio(bmp(400, 300, 1))).toBeGreaterThanOrEqual(0.9);
  });
});

describe('deadCode', () => {
  it('is at least the requested size and no more than one function over', () => {
    const code = deadCode(700 * KB);
    expect(code.length).toBeGreaterThanOrEqual(700 * KB);
    expect(code.length).toBeLessThan(700 * KB + 100);
  });

  it('is valid JavaScript that declares functions and runs none of them', () => {
    const code = deadCode(2 * KB);
    const lines = code.split('\n').filter((line) => line !== '');
    expect(lines.length).toBeGreaterThan(10);
    // a line that is not a function declaration would be a statement that runs when the script loads
    for (const line of lines) expect(line).toMatch(/^function dead\d+\(\) \{ return \d+; \}$/);
    // running it declares the functions and has no other effect
    expect(runInNewContext(`${code}\ntypeof dead0`)).toBe('function');
  });

  it('gzips far below 300 KB at 700 KB, so large-js stays quiet on it', () => {
    expect(gzipSync(deadCode(700 * KB)).length).toBeLessThan(300 * KB);
  });

  it('gives the same code each time', () => {
    expect(deadCode(4 * KB)).toBe(deadCode(4 * KB));
  });
});
