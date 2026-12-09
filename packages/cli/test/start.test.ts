import { describe, expect, it, vi } from 'vitest';
import { startCli } from '../src/start';

function recorder() {
  let err = '';
  return { io: { err: (text: string) => void (err += text) }, stderr: () => err };
}

describe('startCli', () => {
  it('exits 2 with an error line when the CLI cannot be loaded, so a broken install is not read as "gating findings"', async () => {
    const r = recorder();
    const code = await startCli(() => Promise.reject(new Error('Cannot find module x')), r.io);
    expect(code).toBe(2);
    expect(r.stderr()).toBe('error: Cannot find module x\n');
  });

  it('names a rejection that is not an Error by its text, and its first line only', async () => {
    const r = recorder();
    expect(await startCli(() => Promise.reject('boom'), r.io)).toBe(2);
    expect(r.stderr()).toBe('error: boom\n');
    const multi = recorder();
    expect(await startCli(() => Promise.reject(new Error('first\n    at second')), multi.io)).toBe(2);
    expect(multi.stderr()).toBe('error: first\n');
  });

  it('an error with an empty message still says something', async () => {
    const r = recorder();
    expect(await startCli(() => Promise.reject(new Error('')), r.io)).toBe(2);
    expect(r.stderr()).toBe('error: unknown error\n');
  });

  it('runs main once and returns 0 when the CLI loads (positive control)', async () => {
    const r = recorder();
    const main = vi.fn();
    const code = await startCli(() => Promise.resolve({ main }), r.io);
    expect(code).toBe(0);
    expect(main).toHaveBeenCalledTimes(1);
    expect(r.stderr()).toBe('');
  });
});
