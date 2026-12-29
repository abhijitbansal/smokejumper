import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { pg, project, report, review } from './review-shared';

// `review --max-pictures`: a host that takes only so many pictures at once gets jobs it can do.

/** A page with its first screen and `parts` slices: `parts + 1` pictures. */
const sliced = (route: string, width: number, parts: number): PageResult => {
  const page = pg(route, width);
  return { ...page, screenshotParts: Array.from({ length: parts }, (_, i) => (page.screenshot as string).replace(/\.png$/, `-part${i + 1}.png`)) };
};
const both = (route: string, parts: number): PageResult[] => [sliced(route, 375, parts), sliced(route, 1440, parts)];

async function packed(rep: Report, args: string[]) {
  const p = await project(rep);
  const r = await review(p.cwd, [p.dir, ...args]);
  expect(r).toMatchObject({ code: 0 });
  const pack = JSON.parse(await readFile(join(p.dir, 'review', 'pack.json'), 'utf8')) as { visualJobs: Array<{ routes: string[] }> };
  const pictures = async (n: number) => (await readFile(join(p.dir, 'review', `visual-${n}.md`), 'utf8')).match(/[\w-]+@\d+(?:-part\d+)?\.png/g) ?? [];
  return { ...p, routes: pack.visualJobs.map((job) => job.routes), pictures };
}

describe('review --max-pictures', () => {
  it('puts two pages into one job as long as their pictures fit', async () => {
    // 6 pictures a page
    const rep = report([...both('/a', 2), ...both('/b', 2), ...both('/c', 2)]);
    expect((await packed(rep, ['--max-pictures', '12'])).routes).toEqual([['/a', '/b'], ['/c']]);
    const larger = report([...both('/a', 2), sliced('/b', 375, 2), sliced('/b', 1440, 3), ...both('/c', 2)]);
    expect((await packed(larger, ['--max-pictures', '12'])).routes).toEqual([['/a'], ['/b'], ['/c']]);
  });

  it('splits a page with too many pictures by its widths', async () => {
    const { routes, pictures } = await packed(report(both('/a', 7)), ['--max-pictures', '12']);
    expect(routes).toEqual([['/a'], ['/a']]);
    expect(new Set((await pictures(1)).map((name) => name.split(/[@.-]/)[1]))).toEqual(new Set(['375']));
    expect(await pictures(2)).toHaveLength(8);
  });

  it('attaches both answers to a page that was split', async () => {
    const { dir, cwd } = await packed(report(both('/a', 7)), ['--max-pictures', '12']);
    const files = await Promise.all(
      [375, 1440].map(async (viewport, i) => {
        const file = join(dir, 'review', `visual-answer-${i + 1}.json`);
        const finding = { route: '/a', viewport, category: 'layout', severity: 'low', confidence: 'high', title: `The ${viewport === 375 ? 'menu wraps' : 'table is cut'}`, detail: 'd', evidence: 'e', loss: 'l' };
        await writeFile(file, JSON.stringify({ reviewer: {}, answers: [{ route: '/a', question: 2, found: i === 0 }], findings: [finding] }));
        return ['--ingest', file];
      }),
    );
    expect(await review(cwd, [dir, ...files.flat()])).toMatchObject({ code: 0 });
    const stored = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report;
    expect(stored.review?.findings.map((f) => f.title).sort()).toEqual(['The menu wraps', 'The table is cut']);
    // one reader saw it at one size, the other did not at the other: it was found
    expect(stored.review?.pageAnswers).toEqual([{ route: '/a', question: 2, found: true }]);
  });

  it('still refuses one question answered in two files for a page that was not split', async () => {
    const { dir, cwd } = await packed(report([...both('/a', 0), ...both('/b', 0), ...both('/c', 0)]), []);
    const files = await Promise.all(
      [1, 2].map(async (n) => {
        const file = join(dir, 'review', `visual-answer-${n}.json`);
        await writeFile(file, JSON.stringify({ reviewer: {}, answers: [{ route: '/a', question: 2, found: false }], findings: [] }));
        return ['--ingest', file];
      }),
    );
    const r = await review(cwd, [dir, ...files.flat()]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('answers: question 2 of /a is answered 2 times');
  });

  it.each([
    [['--max-pictures', '11'], 'error: --max-pictures must be a whole number from 12 to 1000 (got "11"): one page at one width can have 12\n'],
    [['--max-pictures', 'many'], 'error: --max-pictures must be a whole number from 12 to 1000 (got "many"): one page at one width can have 12\n'],
    [['--max-pictures', '20', '--no-visual'], 'error: --max-pictures cannot be used with --no-visual\n'],
    [['--max-pictures', '20', '--ingest', 'a.json'], 'error: --max-pictures cannot be used with --ingest\n'],
    [['--max-pictures', '20', '--judge-only'], 'error: --max-pictures cannot be used with --judge-only\n'],
  ])('refuses %j', async (args, error) => {
    const p = await project();
    expect(await review(p.cwd, [p.dir, ...args])).toMatchObject({ code: 2, stderr: error });
  });
});
