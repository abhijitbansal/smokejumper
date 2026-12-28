/** A page too long to be pictured to its end is said at the ingest too, not only in the pack (D592): nobody looked at the rest. */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pg, project, report, review } from './review-shared';

const END = { at: 12_000, of: 22_761 };
const LINE = 'not seen in full: /long at 375 px, where the pictures show the top 12000 of 22761 px\n';

async function ingest(args: string[] = []) {
  const run = report([pg('/long', 375, { slicesEnd: END }), pg('/long', 1440), pg('/short', 375, { slicesEnd: { at: 900, of: 900 } })]);
  const p = await project(run);
  expect((await review(p.cwd, [p.dir])).code).toBe(0);
  await mkdir(join(p.dir, 'review'), { recursive: true });
  const answer = join(p.dir, 'review', 'answer.json');
  await writeFile(answer, JSON.stringify({ reviewer: {}, findings: [] }));
  return review(p.cwd, [p.dir, '--ingest', answer, ...args]);
}

describe('review --ingest of a run with a page longer than its pictures', () => {
  it('says which page and width were not seen to the end, and of no other', async () => {
    const { code, stderr } = await ingest();
    expect(code).toBe(0);
    expect(stderr).toContain(LINE);
    expect(stderr.match(/not seen in full/g)).toHaveLength(1);
  });

  it('says it with --check, and not with --quiet', async () => {
    expect((await ingest(['--check'])).stderr).toContain(LINE);
    expect((await ingest(['--quiet'])).stderr).toBe('');
  });
});
