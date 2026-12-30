import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeIo } from './fake-io';
import { runCli } from '../src/program';
import { addRun, answered, crawl, SECOND } from './review-reuse-shared';
import { pg, project, report, review } from './review-shared';

// An attach that leaves answers out says which: a review that looks finished would hide that nobody read a page.

async function attached(names: string[], args: string[] = [], packArgs: string[] = []) {
  const p = await project(report(['/a', '/b', '/c'].map((route) => pg(route, 1440))));
  expect(await review(p.cwd, [p.dir, ...packArgs])).toMatchObject({ code: 0 });
  await mkdir(join(p.dir, 'review'), { recursive: true });
  for (const name of names) await writeFile(join(p.dir, 'review', name), JSON.stringify({ reviewer: {}, findings: [] }));
  // not `review` of review-shared: it takes these warnings out
  const f = fakeIo(p.cwd);
  const code = await runCli(['review', p.dir, ...names.flatMap((name) => ['--ingest', join(p.dir, 'review', name)]), ...args], f.io);
  return { code, warnings: f.stderr().split('\n').filter((line) => line.startsWith('warning: ')) };
}

const ALL = ['answer.json', 'pages-answer-1.json', 'pages-answer-2.json', 'visual-answer-1.json', 'visual-answer-2.json'];
const PAGES_2 = 'warning: no answer of page job 2 is attached: nobody read /c';
const PICTURES_1 = 'warning: no answer of picture job 1 is attached: nobody looked at the pictures of /a, /b';
const JOINED = 'warning: answer.json is not attached: nobody has joined what the helpers found';

describe('review --ingest names the answers that are missing', () => {
  it.each<[string, string[], string[]]>([
    ['nothing when every job has its answer', [], []],
    ['a page job', ['pages-answer-2.json'], [PAGES_2]],
    ['a picture job', ['visual-answer-1.json'], [PICTURES_1]],
    ['the answer of the one who joins', ['answer.json'], [JOINED]],
    ['each of them, in that order', ['answer.json', 'visual-answer-1.json', 'pages-answer-2.json'], [PAGES_2, PICTURES_1, JOINED]],
  ])('%s', async (_what, missing, warnings) => {
    expect(await attached(ALL.filter((name) => !missing.includes(name)))).toEqual({ code: 0, warnings });
  });

  it('with --check too, before anything is written', async () => {
    expect(await attached(['answer.json', 'pages-answer-1.json', 'visual-answer-1.json', 'visual-answer-2.json'], ['--check'])).toEqual({ code: 0, warnings: [PAGES_2] });
  });

  it('says of a stored answer that it is there, not that nobody looked', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    expect(await review(p.cwd, [dir])).toMatchObject({ code: 0 });
    const own = join(dir, 'review', 'answer.json');
    await writeFile(own, JSON.stringify({ reviewer: {}, findings: [] }));
    const f = fakeIo(p.cwd);
    expect(await runCli(['review', dir, '--ingest', own], f.io)).toBe(0);
    expect(f.stderr()).toContain('warning: no answer of picture job 1 is attached: the one of an earlier run is there, in visual-answer-1.json, for /about, /pricing\n');
  });

  it('takes an answer file of another name as the one of the whole review', async () => {
    expect((await attached(['mine.json', ...ALL.slice(1)])).warnings).toEqual([]);
  });

  it('asks for no picture job of a pack that has none', async () => {
    expect((await attached(ALL.slice(0, 3), [], ['--no-visual'])).warnings).toEqual([]);
  });
});
