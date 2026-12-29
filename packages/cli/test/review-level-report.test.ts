import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { project, review } from './review-shared';

// A reader of the report has to know that a cheap review found few faults because it was one.

async function attached(args: string[]) {
  const p = await project();
  expect(await review(p.cwd, [p.dir, ...args])).toMatchObject({ code: 0 });
  const file = join(p.dir, 'review', 'answer.json');
  await writeFile(file, JSON.stringify({ reviewer: { model: 'small-1' }, findings: [] }));
  expect(await review(p.cwd, [p.dir, '--ingest', file])).toMatchObject({ code: 0 });
  const stored = JSON.parse(await readFile(join(p.dir, 'report.json'), 'utf8')) as Report;
  return { level: stored.review?.level, html: await readFile(join(p.dir, 'report.html'), 'utf8') };
}
const SAID = 'Economy level: a small model read the pages and the pictures. It finds fewer faults than the thorough level.';

describe('the level of a review in the report', () => {
  it('is stored and said for an economy one', async () => {
    const { level, html } = await attached(['--level', 'economy']);
    expect(level).toBe('economy');
    expect(html).toContain(SAID);
  });

  it('is absent for a thorough one, whose report is as before', async () => {
    const { level, html } = await attached([]);
    expect(level).toBeUndefined();
    expect(html).not.toContain('Economy level');
  });
});
