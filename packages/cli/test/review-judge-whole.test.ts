import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { judgedPictures, type JudgeEntry } from '../src/commands/review-judge';
import { TINY_PNG } from './review-shared';
import { makeTempDir } from '../../../test/helpers/tmp';

// The full picture of a judged page is named only when it can be opened, and called the whole page only when it is one.

/** A PNG with the given height in its header. */
const png = (height: number): Buffer => {
  const out = Buffer.from(TINY_PNG);
  out.writeUInt32BE(height, 20);
  return out;
};

async function judged(heights: Record<string, number>): Promise<{ dir: string; entry: JudgeEntry | undefined }> {
  const dir = await makeTempDir('sj-judge-');
  await mkdir(join(dir, 'screenshots'));
  for (const [file, height] of Object.entries(heights)) await writeFile(join(dir, 'screenshots', file), png(height));
  const at = (file: string) => join(dir, 'screenshots', file);
  const entry = {
    specId: 'cart',
    screenshot: at('cart@1440.png'),
    screenshotFull: at('cart@1440-full.png'),
    narrow: { viewport: 375, screenshot: at('cart@375.png'), screenshotFull: at('cart@375-full.png') },
  } as unknown as JudgeEntry;
  return { dir, entry: (await judgedPictures([entry], dir))[0] };
}

describe('the full pictures of a judged page', () => {
  it('keeps one that is the whole page, and says of one at the limit that it is the top', async () => {
    const { dir, entry } = await judged({ 'cart@1440-full.png': 11_999, 'cart@375-full.png': 12_000 });

    expect(entry).toMatchObject({ screenshotFull: join(dir, 'screenshots/cart@1440-full.png'), narrow: { screenshotFull: join(dir, 'screenshots/cart@375-full.png'), screenshotFullTop: 12_000 } });
    expect(entry).not.toHaveProperty('screenshotFullTop');
  });

  it('names none that is not a file of the run', async () => {
    const { entry } = await judged({});

    expect(entry).not.toHaveProperty('screenshotFull');
    expect(entry?.narrow).not.toHaveProperty('screenshotFull');
    expect(entry?.narrow?.screenshot).toMatch(/cart@375\.png$/);
  });
});
