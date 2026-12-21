// The zip writer stops inside one large entry when its signal is aborted, not only between entries (review 4, U16).
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { writeZip } from '../src/zip';
import { makeTempDir } from '../../../test/helpers/tmp';

const CHUNKS = 2000;

describe('writeZip and a signal', () => {
  it('stops in the middle of one entry, and does not read the rest of it', async () => {
    const dir = await makeTempDir('sj-zip-writer-');
    const handle = await open(join(dir, 'a.zip'), 'wx');
    const controller = new AbortController();
    let read = 0;
    async function* slow(): AsyncGenerator<Buffer> {
      for (let i = 0; i < CHUNKS; i += 1) {
        read += 1;
        if (read === 5) controller.abort();
        yield Buffer.from('0123456789');
        await new Promise((resolve) => setImmediate(resolve));
      }
    }

    const written = writeZip(handle, [{ name: 'big.txt', mtime: new Date(), from: { open: async () => Readable.from(slow()) } }], controller.signal);

    await expect(written).rejects.toThrow();
    await handle.close();
    expect(read).toBeLessThan(CHUNKS / 10);
  });

  it('writes the whole entry when the signal is never aborted', async () => {
    const dir = await makeTempDir('sj-zip-writer-');
    const handle = await open(join(dir, 'a.zip'), 'wx');

    const bytes = await writeZip(handle, [{ name: 'a.txt', mtime: new Date(), from: { content: Buffer.from('hello') } }], new AbortController().signal);
    await handle.close();

    expect(bytes).toBeGreaterThan(40);
  });
});
