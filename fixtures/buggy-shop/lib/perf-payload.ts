// Payloads for the planted perf bugs. Nothing large is committed: every payload is generated per request from a seed.

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BMP_HEADER_BYTES = 54;
const BMP_INFO_HEADER_BYTES = 40;
const BMP_BYTES_PER_PIXEL = 3;
const BMP_ROW_ALIGNMENT = 4;

/** mulberry32: a small seeded generator, so the same seed gives the same bytes on every request and every machine. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `bytes` seeded base-64 characters: 6 bits of entropy per 8-bit character, so gzip leaves about 75 percent of it. */
export function noise(bytes: number, seed: number): string {
  const next = seeded(seed);
  const codes = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++) codes[i] = BASE64_ALPHABET.charCodeAt(Math.floor(next() * BASE64_ALPHABET.length));
  return Buffer.from(codes).toString('latin1');
}

/** A valid 24-bit BMP of seeded pixels. Random pixels do not compress, so the file is its size in transit. */
export function bmp(width: number, height: number, seed: number): Uint8Array {
  const rowBytes = Math.ceil((width * BMP_BYTES_PER_PIXEL) / BMP_ROW_ALIGNMENT) * BMP_ROW_ALIGNMENT;
  const pixelBytes = rowBytes * height;
  const out = new Uint8Array(BMP_HEADER_BYTES + pixelBytes);
  const view = new DataView(out.buffer);
  out[0] = 0x42; // B
  out[1] = 0x4d; // M
  view.setUint32(2, out.length, true);
  view.setUint32(10, BMP_HEADER_BYTES, true);
  view.setUint32(14, BMP_INFO_HEADER_BYTES, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true); // colour planes
  view.setUint16(28, 8 * BMP_BYTES_PER_PIXEL, true);
  view.setUint32(34, pixelBytes, true);
  view.setInt32(38, 2835, true); // 72 dpi
  view.setInt32(42, 2835, true);
  const next = seeded(seed);
  for (let row = 0; row < height; row++) {
    const start = BMP_HEADER_BYTES + row * rowBytes;
    // the bytes after the last pixel of a row are padding and stay zero
    for (let i = 0; i < width * BMP_BYTES_PER_PIXEL; i++) out[start + i] = Math.floor(next() * 256);
  }
  return out;
}

/** Functions that nothing calls, at least `bytes` long, one per line: V8 coverage reports every body as unused, and gzip shrinks the repetition far below the source. */
export function deadCode(bytes: number): string {
  const lines: string[] = [];
  let length = 0;
  for (let i = 0; length < bytes; i++) {
    const line = `function dead${i}() { return ${i}; }\n`;
    lines.push(line);
    length += line.length;
  }
  return lines.join('');
}
