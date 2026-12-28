// Whether two screenshots show the same screen (D602). Their bytes do not say it: the browser paints an unchanged screen
// with a pixel here and there one level off. A screenshot is a PNG of 8 bits a value, RGB or RGBA, not interlaced.
import { inflateSync } from 'node:zlib';

/** The most one value of one pixel may differ between two paintings of one screen. */
const NOISE = 3;
const SIGNATURE = '89504e470d0a1a0a';

interface Pixels {
  width: number;
  height: number;
  data: Buffer;
}

function chunksOf(png: Buffer): Map<string, Buffer[]> {
  if (png.subarray(0, 8).toString('hex') !== SIGNATURE) throw new Error('cannot read the picture: it is no PNG');
  const chunks = new Map<string, Buffer[]>();
  for (let at = 8; at + 8 <= png.length; at += 12 + png.readUInt32BE(at)) {
    const type = png.toString('latin1', at + 4, at + 8);
    chunks.set(type, [...(chunks.get(type) ?? []), png.subarray(at + 8, at + 8 + png.readUInt32BE(at))]);
  }
  return chunks;
}

/** What a filter of PNG had taken from a value: its neighbour to the left, above, their mean, or the nearest of three. */
function predicted(filter: number, left: number, up: number, corner: number): number {
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return (left + up) >> 1;
  if (filter !== 4) return 0;
  const guess = left + up - corner;
  const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

function pixelsOf(png: Buffer): Pixels {
  const chunks = chunksOf(png);
  const header = chunks.get('IHDR')?.[0];
  const step = header?.[9] === 2 ? 3 : header?.[9] === 6 ? 4 : 0;
  if (header === undefined || header[8] !== 8 || step === 0 || header[12] !== 0) throw new Error('cannot read the picture: not 8-bit RGB or RGBA');
  const [width, height] = [header.readUInt32BE(0), header.readUInt32BE(4)];
  const raw = inflateSync(Buffer.concat(chunks.get('IDAT') ?? []));
  const size = width * step;
  const data = Buffer.alloc(size * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (size + 1)]!;
    for (let x = 0; x < size; x += 1) {
      const at = y * size + x;
      const left = x >= step ? data[at - step]! : 0;
      const up = y > 0 ? data[at - size]! : 0;
      const corner = x >= step && y > 0 ? data[at - size - step]! : 0;
      // a Buffer keeps the lowest 8 bits of what is written
      data[at] = raw[y * (size + 1) + 1 + x]! + predicted(filter, left, up, corner);
    }
  }
  return { width, height, data };
}

/** True when no value of any pixel differs by more than the noise of two paintings. */
export function samePicture(a: Buffer, b: Buffer): boolean {
  if (a.equals(b)) return true;
  const [first, second] = [pixelsOf(a), pixelsOf(b)];
  if (first.width !== second.width || first.height !== second.height || first.data.length !== second.data.length) return false;
  for (let i = 0; i < first.data.length; i += 1) if (Math.abs(first.data[i]! - second.data[i]!) > NOISE) return false;
  return true;
}
