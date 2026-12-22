// F14: the marker of a skill folder (`.smokejumper-skill.json`) is read as the marker of the commands is: a regular file, no link,
// a size limit. A folder that a clone or a download made may hold a link, a very large file or a named pipe under that name.
import { execFileSync } from 'node:child_process';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { SKILL_MARKER_FILE, readMarker } from '../src/skills/tree';

const MARKER = { version: '0.4.0', sha256: 'abc', files: ['SKILL.md'] };
const LIMIT = 64 * 1024;
const isolated = process.platform === 'win32';

/** A marker of exactly `bytes` bytes: the JSON, then spaces, which JSON allows after a value. */
const markerOfSize = (bytes: number): string => {
  const json = JSON.stringify(MARKER);
  return json + ' '.repeat(bytes - json.length);
};

describe('readMarker of a skill folder', () => {
  it('reads a regular file (control)', async () => {
    const dir = await makeTempDir('sj-marker-');
    await writeFile(join(dir, SKILL_MARKER_FILE), JSON.stringify(MARKER));

    expect(await readMarker(dir)).toEqual(MARKER);
  });

  it.skipIf(isolated)('ignores a marker that is a link, though it points at a good one', async () => {
    const dir = await makeTempDir('sj-marker-');
    await mkdir(join(dir, 'skill'));
    await writeFile(join(dir, 'real.json'), JSON.stringify(MARKER));
    await symlink(join(dir, 'real.json'), join(dir, 'skill', SKILL_MARKER_FILE));

    expect(await readMarker(join(dir, 'skill'))).toBeNull();
  });

  it('reads a file of exactly the size limit and ignores one byte more', async () => {
    const at = await makeTempDir('sj-marker-');
    const over = await makeTempDir('sj-marker-');
    await writeFile(join(at, SKILL_MARKER_FILE), markerOfSize(LIMIT));
    await writeFile(join(over, SKILL_MARKER_FILE), markerOfSize(LIMIT + 1));

    expect(await readMarker(at)).toEqual(MARKER);
    expect(await readMarker(over)).toBeNull();
  });

  it('ignores a folder of that name', async () => {
    const dir = await makeTempDir('sj-marker-');
    await mkdir(join(dir, SKILL_MARKER_FILE));

    expect(await readMarker(dir)).toBeNull();
  });

  it('says nothing when there is no file (control)', async () => {
    expect(await readMarker(await makeTempDir('sj-marker-'))).toBeNull();
  });

  // The pipe is made in this test's own folder. A read that opened it would wait for a writer that never comes, so the answer is
  // raced against a timeout, so that a regression fails this test and does not stop the run.
  it.skipIf(isolated)('ignores a named pipe, and does not wait for a writer', async () => {
    const dir = await makeTempDir('sj-marker-');
    execFileSync('mkfifo', [join(dir, SKILL_MARKER_FILE)]);
    const never = new Promise<'waited'>((resolve) => setTimeout(() => resolve('waited'), 3000).unref());

    expect(await Promise.race([readMarker(dir), never])).toBeNull();
  });
});
