import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/program';
import { estimateLines, reviewEstimate, type ReviewSize } from '../src/commands/review-cost';
import { fakeIo } from './fake-io';
import { answer, attach, crawl, FIRST, SECOND, addRun } from './review-reuse-shared';
import { pg, project, report, TWO_ROUTES } from './review-shared';

// What a review costs is said before anything is read: pictures, jobs and tokens, for each level.

const EIGHT: ReviewSize = { thorough: { readers: 4, pages: 8, pictures: 120, answers: 8 }, economy: { pages: 8, pageJobs: 2, pictures: [30, 30, 30, 30] } };
const size = (thorough: Partial<ReviewSize['thorough']>, economy: Partial<ReviewSize['economy']> = {}): ReviewSize => ({ thorough: { ...EIGHT.thorough, ...thorough }, economy: { ...EIGHT.economy, ...economy } });

describe('reviewEstimate', () => {
  it('counts the thorough level as readers on the strongest model, and the joining alone on the own model', () => {
    expect(reviewEstimate(EIGHT).thorough).toEqual({ readers: 4, pages: 8, pictures: 120, strongest: 972_000, small: 0, own: 264_000 });
  });

  // the trial of the readers: pictures and tokens of the twelve readers, two pages each, and the three agents that joined eight answers each
  it.each([
    ['the first site', 55, 590_000],
    ['the second site', 86, 809_000],
    ['the third site', 105, 877_000],
  ])('stays close to what the readers of %s took', (_site, pictures, took) => {
    const { strongest } = reviewEstimate(size({ pictures })).thorough;
    expect(Math.abs(strongest / took - 1)).toBeLessThan(0.05);
  });

  // measured on one review of 8 routes, 117 pictures in 4 jobs and 2 page jobs: 1,431,000 on the small model and 319,000 on the own one
  it('counts the economy level on a small model, with the joining alone on the own model, close to what one review took', () => {
    const { economy } = reviewEstimate(size({}, { pictures: [30, 29, 29, 29] }));
    expect(economy).toMatchObject({ pictures: 117, pictureJobs: 4, pageJobs: 2, strongest: 0 });
    expect(Math.abs(economy.small / 1_431_000 - 1)).toBeLessThan(0.05);
    expect(Math.abs(economy.own / 319_000 - 1)).toBeLessThan(0.05);
  });

  it('grows with every picture, page, reader and answer', () => {
    const base = reviewEstimate(EIGHT).thorough;
    const more = (over: Partial<ReviewSize['thorough']>) => reviewEstimate(size(over)).thorough;
    expect(more({ pictures: 121 }).strongest - base.strongest).toBe(5_600);
    expect(more({ pages: 9 }).strongest - base.strongest).toBe(15_000);
    expect(more({ readers: 5 }).strongest - base.strongest).toBe(45_000);
    expect(more({ answers: 9 }).own - base.own).toBe(13_000);
  });
});

describe('estimateLines', () => {
  it('names what is read, by how many, and the tokens of each level, and what is no estimate at all', () => {
    const [thorough, economy, none, note] = estimateLines(reviewEstimate(EIGHT), 'thorough');
    expect(thorough).toBe('estimate, thorough (this pack): 8 pages and 120 pictures for 4 readers; about 1.0 M tokens on your strongest model and 0.3 M on your own');
    expect(economy).toBe('estimate, economy (--level economy): 120 pictures in 4 jobs and the pages in 2; about 1.5 M tokens on a small model and 0.3 M on your own');
    expect(none).toBe('estimate, code checks only: no tokens; they ran already');
    expect(note).toContain('input tokens');
    expect(note).toContain('a cached one as a tenth, a written one as five');
  });

  it('marks the economy level when the pack is one', () => {
    const [thorough, economy] = estimateLines(reviewEstimate(EIGHT), 'economy');
    expect(thorough).toMatch(/^estimate, thorough \(--level thorough\): /);
    expect(economy).toMatch(/^estimate, economy \(this pack\): /);
  });

  it('says one of each in the singular, and that no picture job is left', () => {
    const [thorough, economy] = estimateLines(reviewEstimate({ thorough: { readers: 1, pages: 1, pictures: 1, answers: 2 }, economy: { pages: 1, pageJobs: 1, pictures: [] } }), 'thorough');
    expect(thorough).toBe('estimate, thorough (this pack): 1 page and 1 picture for 1 reader; about 0.1 M tokens on your strongest model and 0.2 M on your own');
    expect(economy).toMatch(/: no picture job and the pages in 1; /);
  });

  it('never names money', () => {
    expect(estimateLines(reviewEstimate(EIGHT), 'thorough').join('\n')).not.toMatch(/[$€]|\b(?:cost|price|dollar|credit)/i);
  });
});

async function packed(rep = TWO_ROUTES(), args: string[] = []) {
  const p = await project(rep);
  const f = fakeIo(p.cwd);
  const code = await runCli(['review', p.dir, ...args], f.io);
  return { ...p, code, stderr: f.stderr(), stdout: f.stdout() };
}

describe('review says what each level needs before anything is read', () => {
  it('on stderr, after what it packed, with the pictures the jobs really list', async () => {
    const { code, stderr, stdout, dir } = await packed();
    expect(code).toBe(0);
    const lines = stderr.trimEnd().split('\n');
    expect(lines[0]).toBe('packed 2 routes, 1 picture job, 1 page job, 1 reader');
    // two routes at two widths with a first screen each
    expect(lines[1]).toBe('estimate, thorough (this pack): 2 pages and 4 pictures for 1 reader; about 0.1 M tokens on your strongest model and 0.2 M on your own');
    expect(lines[2]).toMatch(/^estimate, economy \(--level economy\): 4 pictures in 1 job and the pages in 1; /);
    expect(lines[3]).toBe('estimate, code checks only: no tokens; they ran already');
    expect(stdout).toBe(`${join(dir, 'review', 'pack.md')}\n`);
  });

  it('in pack.json, so that a caller with --quiet has it too', async () => {
    const { dir, stderr } = await packed(TWO_ROUTES(), ['--quiet']);
    expect(stderr).toBe('');
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as { level: string; estimate: Record<string, unknown> };
    expect(pack.level).toBe('thorough');
    expect(pack.estimate.thorough).toEqual({ readers: 1, pages: 2, pictures: 4, strongest: 97_400, small: 0, own: 186_000 });
  });

  it('not in pack.md: who reads it has chosen a level already', async () => {
    const { dir } = await packed();
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).not.toMatch(/estimate|economy/i);
  });

  it('counts the pictures that the readers open for their pages with --no-visual', async () => {
    const { stderr } = await packed(TWO_ROUTES(), ['--no-visual']);
    expect(stderr).toContain('estimate, thorough (this pack): 2 pages and 4 pictures for 1 reader; ');
  });

  it('counts for each level only the picture jobs that level has to read', async () => {
    const p = await project(crawl(FIRST), FIRST);
    const packAt = async (dir: string, level: string) => {
      const f = fakeIo(p.cwd);
      expect(await runCli(['review', dir, '--level', level], f.io)).toBe(0);
      return f.stderr();
    };
    await packAt(p.dir, 'economy');
    expect(await attach(p.cwd, p.dir, answer('small-1'))).toMatchObject({ code: 0 });
    const second = await addRun(p.runsDir, crawl(SECOND));
    // the answer of a small model stands for the economy level and for no other
    for (const level of ['economy', 'thorough']) {
      const said = await packAt(second, level);
      expect(said, level).toMatch(/^estimate, economy \([^)]+\): no picture job and the pages in 1; /m);
      expect(said, level).toMatch(/^estimate, thorough \([^)]+\): 2 pages and 4 pictures for 1 reader; about 0\.1 M tokens on your strongest model and 0\.2 M /m);
    }
  });

  it('counts every address of a route', async () => {
    const twice = report([pg('/item', 1440), pg('/item', 1440, { url: 'http://localhost:3100/item?id=2', screenshot: 'screenshots/item-2@1440.png' })]);
    const read = async (args: string[]) => (JSON.parse(await readFile(join((await packed(twice, args)).dir, 'review', 'pack.json'), 'utf8')) as { estimate: { thorough: object } }).estimate.thorough;
    expect(await read([])).toMatchObject({ pages: 1, pictures: 1 });
    expect(await read(['--variants', '2'])).toMatchObject({ pages: 2, pictures: 2 });
  });

  it('counts the slices of a page beside its first screen', async () => {
    const sliced = report([pg('/', 375, { screenshotParts: ['screenshots/index@375-part1.png', 'screenshots/index@375-part2.png'] })]);
    const { stderr } = await packed(sliced);
    expect(stderr).toContain('estimate, thorough (this pack): 1 page and 3 pictures for 1 reader; ');
  });
});
