import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/program';
import { estimateLines, reviewEstimate } from '../src/commands/review-cost';
import { fakeIo } from './fake-io';
import { answer, attach, crawl, FIRST, SECOND, addRun } from './review-reuse-shared';
import { pg, project, report, TWO_ROUTES } from './review-shared';

// What a review costs is said before anything is read: pictures, jobs and tokens, for each level.

const both = (pictures: number[]) => ({ thorough: pictures, economy: pictures });
const EIGHT = { pages: 8, pageJobs: 2, pictures: both([30, 30, 30, 30]) };

describe('reviewEstimate', () => {
  // measured on 85 picture jobs and 15 main agents of 0.8: 90,000 and 5,000 a picture; 250,000 and 110,000 a route
  it('counts the thorough level as picture jobs on the strongest model and pages on the own model', () => {
    expect(reviewEstimate(EIGHT).thorough).toEqual({ pictures: 120, pictureJobs: 4, pageJobs: 0, strongest: 960_000, small: 0, own: 1_130_000 });
  });

  // measured on one review of 8 routes, 117 pictures in 4 jobs and 2 page jobs: 1,431,000 on the small model and 319,000 on the own one
  it('counts the economy level on a small model, with the joining alone on the own model, close to what one review took', () => {
    const { economy } = reviewEstimate({ pages: 8, pageJobs: 2, pictures: both([30, 29, 29, 29]) });
    expect(economy).toMatchObject({ pictures: 117, pictureJobs: 4, pageJobs: 2, strongest: 0 });
    expect(Math.abs(economy.small / 1_431_000 - 1)).toBeLessThan(0.05);
    expect(Math.abs(economy.own / 319_000 - 1)).toBeLessThan(0.05);
  });

  it('grows with every picture and every route', () => {
    const one = reviewEstimate({ pages: 1, pageJobs: 1, pictures: both([10]) });
    const more = reviewEstimate({ pages: 2, pageJobs: 1, pictures: both([11]) });
    expect(more.thorough.strongest - one.thorough.strongest).toBe(5_000);
    expect(more.thorough.own - one.thorough.own).toBe(110_000);
    expect(more.economy.small).toBeGreaterThan(one.economy.small);
  });

  it('counts no picture job when every one of them is answered already', () => {
    expect(reviewEstimate({ pages: 3, pageJobs: 1, pictures: both([]) }).thorough).toMatchObject({ pictures: 0, pictureJobs: 0, strongest: 0, own: 580_000 });
  });
});

describe('estimateLines', () => {
  it('names the pictures, the jobs and the tokens of each level, and what is no estimate at all', () => {
    const [thorough, economy, none, note] = estimateLines(reviewEstimate(EIGHT), 'thorough');
    expect(thorough).toBe('estimate, thorough (this pack): 120 pictures in 4 jobs; about 1.0 M tokens on your strongest model and 1.1 M on your own');
    expect(economy).toMatch(/^estimate, economy \(--level economy\): 120 pictures in 4 jobs and the pages in 2; about \d\.\d M tokens on a small model and \d\.\d M on your own$/);
    expect(none).toBe('estimate, code checks only: no tokens; they ran already');
    expect(note).toContain('input tokens');
    expect(note).toContain('a cached one as a tenth, a written one as five');
  });

  it('marks the economy level when the pack is one', () => {
    const [thorough, economy] = estimateLines(reviewEstimate(EIGHT), 'economy');
    expect(thorough).toMatch(/^estimate, thorough \(--level thorough\): /);
    expect(economy).toMatch(/^estimate, economy \(this pack\): /);
  });

  it('says one picture and one job in the singular, and leaves out a model that has nothing to do', () => {
    expect(estimateLines(reviewEstimate({ pages: 1, pageJobs: 1, pictures: both([1]) }), 'thorough')[0]).toBe(
      'estimate, thorough (this pack): 1 picture in 1 job; about 0.1 M tokens on your strongest model and 0.4 M on your own',
    );
    expect(estimateLines(reviewEstimate({ pages: 1, pageJobs: 1, pictures: both([]) }), 'thorough')[0]).toBe('estimate, thorough (this pack): no picture job; about 0.4 M tokens on your own model');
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
    expect(lines[0]).toBe('packed 2 routes, 1 picture job');
    // two routes at two widths with a first screen each
    expect(lines[1]).toBe('estimate, thorough (this pack): 4 pictures in 1 job; about 0.1 M tokens on your strongest model and 0.5 M on your own');
    expect(lines[2]).toMatch(/^estimate, economy \(--level economy\): 4 pictures in 1 job and the pages in 1; /);
    expect(lines[3]).toBe('estimate, code checks only: no tokens; they ran already');
    expect(stdout).toBe(`${join(dir, 'review', 'pack.md')}\n`);
  });

  it('in pack.json, so that a caller with --quiet has it too', async () => {
    const { dir, stderr } = await packed(TWO_ROUTES(), ['--quiet']);
    expect(stderr).toBe('');
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as { level: string; estimate: Record<string, unknown> };
    expect(pack.level).toBe('thorough');
    expect(pack.estimate.thorough).toEqual({ pictures: 4, pictureJobs: 1, pageJobs: 0, strongest: 110_000, small: 0, own: 470_000 });
  });

  it('not in pack.md: the text of the scored level stays as it was', async () => {
    const { dir } = await packed();
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).not.toMatch(/estimate|economy/i);
  });

  it('counts no picture with --no-visual', async () => {
    const { stderr } = await packed(TWO_ROUTES(), ['--no-visual']);
    expect(stderr).toContain('estimate, thorough (this pack): no picture job; about 0.5 M tokens on your own model\n');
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
      expect(said, level).toMatch(/^estimate, thorough \([^)]+\): 4 pictures in 1 job; /m);
    }
  });

  it('counts every address of a route', async () => {
    const twice = report([pg('/item', 1440), pg('/item', 1440, { url: 'http://localhost:3100/item?id=2' })]);
    const own = async (args: string[]) => (JSON.parse(await readFile(join((await packed(twice, args)).dir, 'review', 'pack.json'), 'utf8')) as { estimate: { thorough: { own: number } } }).estimate.thorough.own;
    expect(await own(['--variants', '2'])).toBe((await own([])) + 110_000);
  });

  it('counts the slices of a page beside its first screen', async () => {
    const sliced = report([pg('/', 375, { screenshotParts: ['screenshots/index@375-part1.png', 'screenshots/index@375-part2.png'] })]);
    const { stderr } = await packed(sliced);
    expect(stderr).toContain('estimate, thorough (this pack): 3 pictures in 1 job; ');
  });
});
