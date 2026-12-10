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

  // Mcli1 review #6: only a rejected import was caught, so a main that throws while it starts left Node to print the
  // stack and exit 1, the code that means "gating findings"
  it('exits 2 with one error line when main throws synchronously', async () => {
    const r = recorder();
    const main = vi.fn(() => {
      throw new Error('cannot start\n    at somewhere');
    });
    const code = await startCli(() => Promise.resolve({ main }), r.io);
    expect(code).toBe(2);
    expect(main).toHaveBeenCalledTimes(1);
    expect(r.stderr()).toBe('error: cannot start\n');
  });

  it('names a non-Error thrown by main by its text', async () => {
    const r = recorder();
    const code = await startCli(() => Promise.resolve({ main: () => { throw 'boom'; } }), r.io);
    expect(code).toBe(2);
    expect(r.stderr()).toBe('error: boom\n');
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
