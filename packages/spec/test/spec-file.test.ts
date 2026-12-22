/**
 * The bounded reader reads at most its limit, whatever the look at the file's size said before (D424): a file that grows
 * between the two is refused, not read into memory. The look is doubled here to answer the size the file had before it grew.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { readSpecFile } from '../src/spec-file';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const open = async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args);
    const stat = handle.stat.bind(handle);
    handle.stat = (async () => Object.assign(await stat(), { size: 1 })) as typeof handle.stat;
    return handle;
  };
  return { ...actual, open };
});

const LIMIT = 5 * 1024 * 1024;

async function fileOf(bytes: number): Promise<string> {
  const file = join(await makeTempDir('sj-spec-file-'), 'grown.yaml');
  await writeFile(file, 'x'.repeat(bytes));
  return file;
}

describe('a spec file that grew after its size was looked at', () => {
  it('is refused when it is over the limit', async () => {
    expect(await readSpecFile(await fileOf(LIMIT + 1))).toEqual({ refused: 'is larger than 5 MiB, so it was not read' });
  });

  it('is read whole when it is exactly the limit', async () => {
    const read = await readSpecFile(await fileOf(LIMIT));

    expect('text' in read ? read.text.length : read).toBe(LIMIT);
  });
});
