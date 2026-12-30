import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addRun, answer, answered, attach, crawl, finding, FIRST, hasAnswer, pack, pages, read, reviewOf, SECOND, storedFiles, THIRD } from './review-reuse-shared';
import { gatingFinding, pg, project, review, TINY_PNG } from './review-shared';
import { packFiles } from './pack-files';

// A picture job that shows what an earlier job of the project showed gets the answer of that job (plan 0.8, part 9).

const TODAY = new Date().toISOString().slice(0, 10);

describe('a picture job that shows what an earlier one showed', () => {
  it('gets the earlier answer, which attaches to the new run', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    expect(JSON.parse(await read(dir, 'visual-answer-1.json'))).toEqual(answer('model-a'));
    expect(await review(p.cwd, [dir, '--ingest', join(dir, 'review', 'visual-answer-1.json')])).toMatchObject({ code: 0 });
    expect((await reviewOf(dir))?.findings.map((f) => f.title)).toEqual(['The notice covers the price']);
  });

  it('is said to be answered, by which model and from which run, in the pack, the job and the terminal', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    const { stderr } = await pack(p.cwd, dir);
    expect(stderr).toBe(`answered already: visual-1.md, by \`model-a\` in the run \`${FIRST}\` on ${TODAY}; its answer is used again (--fresh has it read anew)\n`);
    const md = await packFiles(dir);
    expect(md).toContain(`Answered already, so nobody reads them again: their answers are in place, and the line under "Attach the answer" takes them in.\n\n- \`visual-1.md\`: by \`model-a\` in the run \`${FIRST}\` on ${TODAY}`);
    expect(md).not.toContain('1 job of pictures');
    const job = await read(dir, 'visual-1.md');
    expect(job).toContain('# Visual pass, job 1 of 1: answered already');
    expect(job).toContain(`by \`model-a\` in the run \`${FIRST}\` on ${TODAY}`);
    expect(job).not.toContain('answer all ten questions');
  });

  it('says nothing on the terminal with --quiet', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    expect((await pack(p.cwd, dir, ['--quiet'])).stderr).toBe('');
    expect(await hasAnswer(dir)).toBe(true);
  });

  it('is found under another number, beside a job that is still to do', async () => {
    const p = await answered(crawl(FIRST, { pages: pages(['/pricing', '/terms']) }), answer('model-a'));
    const dir = await addRun(p.runsDir, crawl(SECOND, { pages: pages(['/a', '/b', '/pricing', '/terms']) }));
    await pack(p.cwd, dir);
    expect(await hasAnswer(dir, 1)).toBe(false);
    expect(JSON.parse(await read(dir, 'visual-answer-2.json'))).toEqual(answer('model-a'));
    expect(await read(dir, 'pack.md')).toContain('- `visual-2.md`: by `model-a`');
    // the reader of the first two pages is sent to its pictures, the one of the others only to their texts
    expect(await read(dir, 'read-1.md')).toContain(join(dir, 'review', 'visual-1.md'));
    expect(await read(dir, 'read-2.md')).not.toContain(join(dir, 'review', 'visual-2.md'));
    expect(await read(dir, 'visual-1.md')).toContain('answer all ten questions');
  });

  it('is not hidden by a slower page: a performance line is nothing a picture shows', async () => {
    const slow = (ms: number) => ({ ...gatingFinding(), source: 'perf' as const, message: `The page took ${ms} ms to show its largest part` });
    const p = await answered(crawl(FIRST, { findings: [slow(3100)] }));
    const dir = await addRun(p.runsDir, crawl(SECOND, { findings: [slow(3207)] }));
    await pack(p.cwd, dir);
    expect(await hasAnswer(dir)).toBe(true);
  });

  it('is used again by the same run when its pack is made anew', async () => {
    const p = await answered();
    const { stderr } = await pack(p.cwd, p.dir);
    expect(JSON.parse(await read(p.dir, 'visual-answer-1.json'))).toEqual(answer('model-a'));
    expect(stderr).toContain(`answered already: visual-1.md, by \`model-a\` in this run on ${TODAY}; its answer is used again (--fresh has it read anew)\n`);
    expect(await read(p.dir, 'pack.md')).toContain(`- \`visual-1.md\`: by \`model-a\` in this run on ${TODAY}`);
  });
});

describe('a picture job that shows something else is read anew', () => {
  const changed: Array<[string, (dir: string) => Promise<void>]> = [
    ['one picture differs by a byte', (dir) => writeFile(join(dir, 'screenshots', 'pricing@1440.png'), Buffer.concat([TINY_PNG, Buffer.from([0])]))],
    ['a page text differs', (dir) => writeFile(join(dir, 'snapshots', 'about@375.yml'), '- heading "/about us"\n')],
  ];
  it.each(changed)('when %s', async (_name, change) => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await change(dir);
    await pack(p.cwd, dir);
    expect(await hasAnswer(dir)).toBe(false);
    expect(await read(dir, 'visual-1.md')).toContain('answer all ten questions');
  });

  it('when the code checks report something else on its page', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND, { findings: [gatingFinding()] }));
    await pack(p.cwd, dir);
    expect(await hasAnswer(dir)).toBe(false);
  });

  it('when the owner gives other instructions', async () => {
    const p = await project(crawl(FIRST), FIRST);
    const config = (text: string) => writeFile(join(p.cwd, 'smokejumper.config.yaml'), `baseURL: http://localhost:3100\nreview:\n  instructions:\n    - ${text}\n`);
    await config('Prices show the currency');
    await pack(p.cwd, p.dir);
    expect(await attach(p.cwd, p.dir, answer('model-a'))).toMatchObject({ code: 0 });
    const same = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, same);
    expect(await hasAnswer(same)).toBe(true);
    await config('Prices show no currency');
    const other = await addRun(p.runsDir, crawl(THIRD));
    await pack(p.cwd, other);
    expect(await hasAnswer(other)).toBe(false);
  });

  it('when a picture is not there to compare', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await rm(join(dir, 'screenshots', 'pricing@1440.png'));
    await pack(p.cwd, dir);
    expect(await hasAnswer(dir)).toBe(false);
  });
});

describe('which stored answer counts', () => {
  /** The same job, answered by model-a and then by model-b, and a later run that shows it again. */
  async function twoModels() {
    const p = await answered();
    await pack(p.cwd, p.dir, ['--fresh']);
    expect(await attach(p.cwd, p.dir, answer('model-b', { findings: [finding({ title: 'The price is cut off' })] }))).toMatchObject({ code: 0 });
    return { ...p, third: await addRun(p.runsDir, crawl(THIRD)) };
  }
  const titleIn = async (dir: string) => (JSON.parse(await read(dir, 'visual-answer-1.json')) as { findings: Array<{ title: string }> }).findings[0]?.title;

  it('none with --fresh, and the new reading is kept', async () => {
    const { cwd, third, runsDir } = await twoModels();
    await pack(cwd, third, ['--fresh']);
    expect(await hasAnswer(third)).toBe(false);
    expect(await storedFiles(runsDir)).toHaveLength(1);
  });

  it('the newest without --model', async () => {
    const { cwd, third } = await twoModels();
    await pack(cwd, third);
    expect(await titleIn(third)).toBe('The price is cut off');
  });

  it.each(['model-a', ' Model-A '])('the one of the model that --model %j names', async (name) => {
    const { cwd, third } = await twoModels();
    await pack(cwd, third, ['--model', name]);
    expect(await titleIn(third)).toBe('The notice covers the price');
  });

  it('none of another model than --model names', async () => {
    const { cwd, third } = await twoModels();
    await pack(cwd, third, ['--model', 'model-c']);
    expect(await hasAnswer(third)).toBe(false);
  });

  it('one that names no model only without --model', async () => {
    const p = await answered(crawl(FIRST), answer(undefined));
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir, ['--model', 'model-a']);
    expect(await hasAnswer(dir)).toBe(false);
    const { stderr } = await pack(p.cwd, dir);
    expect(stderr).toContain(`visual-1.md, by a model that was not named in the run \`${FIRST}\``);
  });
});

describe('the flags --fresh and --model', () => {
  it.each([
    [['--fresh', '--ingest', 'a.json'], 'error: --fresh cannot be used with --ingest\n'],
    [['--model', 'x', '--ingest', 'a.json'], 'error: --model cannot be used with --ingest\n'],
    [['--fresh', '--judge-only'], 'error: --fresh cannot be used with --judge-only\n'],
    [['--fresh', '--not-run', 'declined'], 'error: --fresh cannot be used with --not-run\n'],
    [['--model', 'x', '--no-visual'], 'error: --model cannot be used with --no-visual\n'],
    [['--fresh', '--model', 'x'], 'error: --model cannot be used with --fresh: it names whose stored answer is used, and --fresh uses none\n'],
    [['--model', ' '], 'error: --model needs the name of a model, as reviewer.model of an answer says it\n'],
  ])('%j is refused', async (args, message) => {
    const p = await project(crawl(FIRST), FIRST);
    expect(await review(p.cwd, [p.dir, ...args])).toMatchObject({ code: 2, stderr: message });
  });
});

describe('what the report says of a stored answer', () => {
  it('names the job, its pages, the model, the run and the time of the reading', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    await review(p.cwd, [dir, '--ingest', join(dir, 'review', 'visual-answer-1.json')]);
    expect((await reviewOf(dir))?.storedAnswers).toEqual([{ job: 'review/visual-1.md', routes: ['/about', '/pricing'], model: 'model-a', run: FIRST, readAt: expect.stringMatching(new RegExp(`^${TODAY}T`)) }]);
  });

  it('is nothing for an answer that was read for this run', async () => {
    const p = await answered();
    expect(await reviewOf(p.dir)).not.toHaveProperty('storedAnswers');
  });

  it('is nothing for a stored answer that was not attached', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    await writeFile(join(dir, 'review', 'answer.json'), JSON.stringify({ reviewer: {}, findings: [] }));
    expect(await review(p.cwd, [dir, '--ingest', join(dir, 'review', 'answer.json')])).toMatchObject({ code: 0 });
    expect(await reviewOf(dir)).not.toHaveProperty('storedAnswers');
  });

  it('stays when only verdicts are attached later', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    await review(p.cwd, [dir, '--ingest', join(dir, 'review', 'visual-answer-1.json')]);
    const packJson = JSON.parse(await read(dir, 'pack.json')) as Record<string, unknown>;
    await writeFile(join(dir, 'review', 'pack.json'), JSON.stringify({ ...packJson, judgeOnly: true, visualJobs: undefined }));
    await writeFile(join(dir, 'review', 'answer.json'), JSON.stringify({ reviewer: {}, findings: [] }));
    expect(await review(p.cwd, [dir, '--ingest', join(dir, 'review', 'answer.json')])).toMatchObject({ code: 0 });
    expect((await reviewOf(dir))?.storedAnswers).toHaveLength(1);
  });
});

it.each(['crawl', 'run'] as const)('a %s whose earlier review found something shows that list to a new reader', async (mode) => {
  const p = await answered(crawl(FIRST, {}, { mode }));
  const dir = await addRun(p.runsDir, crawl(SECOND, {}, { mode }));
  await pack(p.cwd, dir, ['--fresh']);
  expect(await read(dir, 'visual-1.md')).toContain('Already reported by the review of an earlier run');
  expect(await hasAnswer(dir)).toBe(false);
});

it('a list of known findings is the same one whichever run reported them last', async () => {
  const spec = (id: string) => crawl(id, {}, { mode: 'run' });
  const p = await answered(spec(FIRST));
  const second = await addRun(p.runsDir, spec(SECOND));
  await pack(p.cwd, second);
  expect(await attach(p.cwd, second, answer('model-a'))).toMatchObject({ code: 0 });
  const third = await addRun(p.runsDir, spec(THIRD));
  await pack(p.cwd, third);
  expect(await hasAnswer(third)).toBe(true);
});

it('a journey run with nothing known is answered again', async () => {
  const spec = (id: string) => crawl(id, {}, { mode: 'run' });
  const p = await answered(spec(FIRST), answer('model-a', { findings: [], answers: [] }));
  const dir = await addRun(p.runsDir, spec(SECOND));
  await pack(p.cwd, dir);
  expect(await hasAnswer(dir)).toBe(true);
});

it('two routes with other files get the file names of the new run', async () => {
  const p = await answered(crawl(FIRST), answer('model-a', { findings: [finding({ evidence: 'screenshots/pricing@375.png and pricing@1440.png, not my-pricing@375.png', detail: 'See pricing@375 and pricing@375-part1.' })] }));
  const renamed = (route: string, slug: string) => [375, 1440].map((width) => pg(route, width, { screenshot: `screenshots/${slug}@${width}.png`, snapshot: `snapshots/${slug}@${width}.yml` }));
  const dir = await addRun(p.runsDir, crawl(SECOND, { pages: [...renamed('/pricing', 'pricing-1a2b'), ...renamed('/about', 'about')] }));
  await pack(p.cwd, dir);
  const [got] = (JSON.parse(await read(dir, 'visual-answer-1.json')) as { findings: Array<{ evidence: string; detail: string }> }).findings;
  expect(got?.evidence).toBe('screenshots/pricing-1a2b@375.png and pricing-1a2b@1440.png, not my-pricing@375.png');
  expect(got?.detail).toBe('See pricing-1a2b@375 and pricing@375-part1.');
});

// what a small model saw is no answer for the level whose score is stated for the strongest one
describe('the level an answer was read for', () => {
  const ECONOMY = ['--level', 'economy'];

  it('keeps the answer of an economy review out of a thorough one', async () => {
    const p = await project(crawl(FIRST), FIRST);
    await pack(p.cwd, p.dir, ECONOMY);
    expect(await attach(p.cwd, p.dir, answer('small-1'))).toMatchObject({ code: 0 });
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    expect(await hasAnswer(dir)).toBe(false);
  });

  it('uses the answer of an economy review for the next economy one', async () => {
    const p = await project(crawl(FIRST), FIRST);
    await pack(p.cwd, p.dir, ECONOMY);
    expect(await attach(p.cwd, p.dir, answer('small-1'))).toMatchObject({ code: 0 });
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir, ECONOMY);
    expect(JSON.parse(await read(dir, 'visual-answer-1.json'))).toMatchObject({ reviewer: { model: 'small-1' } });
  });

  it('uses the answer of a thorough review for an economy one: it is the better one', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir, ECONOMY);
    expect(JSON.parse(await read(dir, 'visual-answer-1.json'))).toMatchObject({ reviewer: { model: 'model-a' } });
  });
});

// the reader of the first run was told of nothing, so its answer is whole: what is known since then takes nothing from it
describe('an answer to a job that listed nothing as known', () => {
  it('is used for the same pictures when their findings are known by now', async () => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    const packed = JSON.parse(await read(dir, 'pack.json')) as { routes: Array<{ known?: { findings: Array<{ title: string }> } }> };
    expect(packed.routes.flatMap((r) => r.known?.findings.map((f) => f.title) ?? [])).toEqual(['The notice covers the price']);
    expect(await hasAnswer(dir)).toBe(true);
  });

  it('is not taken from a reader who was told what to leave out', async () => {
    const p = await answered();
    const second = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, second, ['--fresh']);
    expect(await attach(p.cwd, second, answer('model-b', { answers: [], findings: [] }))).toMatchObject({ code: 0 });
    // the first run is gone, so nothing is known, and what the second reader left out must not be lost
    await rm(p.dir, { recursive: true });
    await rm(second, { recursive: true });
    const third = await addRun(p.runsDir, crawl(THIRD));
    await pack(p.cwd, third);
    expect(JSON.parse(await read(third, 'visual-answer-1.json'))).toMatchObject({ reviewer: { model: 'model-a' } });
  });
});
