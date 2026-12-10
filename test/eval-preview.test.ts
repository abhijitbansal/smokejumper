import { describe, expect, it } from 'vitest';
import { parsePreviewOrigin, previewEnv } from '../scripts/eval-preview.ts';

const ESC = String.fromCharCode(27);
// what vite's printServerUrls prints when CI is set: the port is bold (measured with a vite preview probe)
const colouredLine = `  ${ESC}[32m➜${ESC}[39m  ${ESC}[1mLocal${ESC}[22m:   ${ESC}[36mhttp://127.0.0.1:${ESC}[1m51001${ESC}[22m/${ESC}[39m`;

describe('parsePreviewOrigin', () => {
  it('reads the origin from a plain line', () => {
    expect(parsePreviewOrigin('  ➜  Local:   http://127.0.0.1:4173/\n')).toBe('http://127.0.0.1:4173');
  });

  it('reads the origin from a line coloured as it is under CI=true, where the port is bold', () => {
    expect(parsePreviewOrigin(colouredLine)).toBe('http://127.0.0.1:51001');
  });

  it('waits for the closing slash: output cut mid-port is not an origin, and the whole port is read once the rest arrives', () => {
    const partial = '  Local:   http://127.0.0.1:5100';
    expect(parsePreviewOrigin(partial)).toBeNull();
    expect(parsePreviewOrigin(`${partial}1/\n`)).toBe('http://127.0.0.1:51001');
  });

  it('returns null while the output has no address', () => {
    expect(parsePreviewOrigin('')).toBeNull();
    expect(parsePreviewOrigin(`${ESC}[1mvite preview${ESC}[22m starting`)).toBeNull();
  });
});

describe('previewEnv', () => {
  it('turns colour off and drops FORCE_COLOR, whatever the caller environment sets', () => {
    const env = previewEnv({ CI: 'true', FORCE_COLOR: '1', PATH: '/bin' }, { HELD_OUT_API_ORIGIN: 'http://127.0.0.1:9' });
    expect(env.NO_COLOR).toBe('1');
    expect(env).not.toHaveProperty('FORCE_COLOR');
    expect(env.PATH).toBe('/bin');
    expect(env.HELD_OUT_API_ORIGIN).toBe('http://127.0.0.1:9');
  });
});
