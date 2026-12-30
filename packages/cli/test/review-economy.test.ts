import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { runCli } from '../src/program';
import { withoutEstimate } from './attached-line';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';
import { pg, project, report } from './review-shared';

// `review --level economy`: helpers on a small model read the pages and the pictures, and the agent only joins their answers.

const ROUTES = ['/a', '/b', '/c', '/d', '/e', '/f', '/g'];
const sevenRoutes = (): Report => report(ROUTES.flatMap((route) => [pg(route, 375), pg(route, 1440)]));

async function review(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['review', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: withoutEstimate(f.stderr()), estimate: f.stderr() };
}

async function packed(rep: Report = sevenRoutes(), args: string[] = ['--level', 'economy']) {
  const p = await project(rep);
  const r = await review(p.cwd, [p.dir, ...args]);
  expect(r).toMatchObject({ code: 0 });
  const read = (name: string) => readFile(join(p.dir, 'review', name), 'utf8');
  const files = async () => (await readdir(join(p.dir, 'review'))).sort();
  const put = async (name: string, answer: unknown) => {
    const file = join(p.dir, 'review', name);
    await writeFile(file, JSON.stringify(answer));
    return file;
  };
  return { ...p, ...r, read, files, put };
}

const sections = (md: string): string[] => md.split('\n').filter((line) => /^## `/.test(line));
const finding = (route: string, title: string, over: object = {}) => ({ route, category: 'wording', severity: 'medium', confidence: 'high', title, detail: 'd', evidence: 'e', ...over });
const helper = { model: 'small-1', harness: 'test' };

describe('review --level economy writes the reading as jobs', () => {
  it('six routes to a page job, beside the picture jobs', async () => {
    const { files, stderr, read } = await packed();
    expect(await files()).toEqual(['findings.schema.json', 'pack.json', 'pack.md', 'pages-1.md', 'pages-2.md', 'visual-1.md', 'visual-2.md', 'visual-3.md', 'visual-4.md']);
    expect(stderr).toBe('packed 7 routes, 4 picture jobs, 2 page jobs\n');
    expect(sections(await read('pages-1.md'))).toEqual(ROUTES.slice(0, 6).map((route) => `## \`${route}\``));
    expect(sections(await read('pages-2.md'))).toEqual(['## `/g`']);
  });

  it('gives a page job its own answer file, and tells it neither to attach nor to judge the look', async () => {
    const { read, dir } = await packed();
    const md = await read('pages-2.md');
    expect(md).toMatch(/^# Page job 2 of 2: run /);
    expect(md).toContain(`Write one JSON file to \`${join(dir, 'review', 'pages-answer-2.json')}\``);
    expect(md).toContain('Do not attach it');
    expect(md).toContain('Other helpers look at the pictures of these pages');
    expect(md).not.toContain('--ingest');
    expect(md).not.toContain('visual-1.md');
  });

  it('has the pictures judged that no picture job shows: another address, a size in the middle, the end of a journey', async () => {
    const three = report([375, 768, 1440].flatMap((width) => [pg('/a', width)]));
    const { read } = await packed(three, ['--level', 'economy', '--widths', '375,768,1440']);
    expect(await read('pages-1.md')).toContain('No picture job shows the pictures at 768 px: open those too, and for them alone report how they look, under `visual` or `layout` as well.');
    expect(await (await packed()).read('pages-1.md')).not.toContain('No picture job shows');
  });

  it('gives a helper with no picture jobs beside it the pictures to judge', async () => {
    const { read, files } = await packed(sevenRoutes(), ['--level', 'economy', '--no-visual']);
    expect(await files()).toEqual(['findings.schema.json', 'pack.json', 'pack.md', 'pages-1.md', 'pages-2.md']);
    expect(await read('pages-1.md')).not.toContain('Other helpers look at the pictures');
  });

  it('leaves the picture jobs word for word as the thorough level writes them', async () => {
    const { read, cwd, dir } = await packed();
    const jobs = await Promise.all([1, 2, 3, 4].map((n) => read(`visual-${n}.md`)));
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    expect(await Promise.all([1, 2, 3, 4].map((n) => read(`visual-${n}.md`)))).toEqual(jobs);
  });

  it('writes a pack.md that names each job once and no page to read', async () => {
    const { read, dir } = await packed();
    const md = await read('pack.md');
    for (const name of ['pages-1.md', 'pages-2.md', 'visual-1.md', 'visual-4.md']) expect(md.split(join(dir, 'review', name)), name).toHaveLength(2);
    expect(md.match(/\.png/g)).toHaveLength(1);
    expect(md).not.toContain('.yml');
    expect(sections(md)).toEqual([]);
    const at = (name: string) => `--ingest '${join(dir, 'review', name)}'`;
    expect(md).toContain([at('answer.json'), at('pages-answer-1.json'), at('pages-answer-2.json'), at('visual-answer-1.json'), at('visual-answer-2.json'), at('visual-answer-3.json'), at('visual-answer-4.json')].join(' '));
  });

  it('says which pages nobody looks at, as the thorough pack does', async () => {
    const { read } = await packed(report([pg('/a', 1440), pg('/shut', 1440, { screenshot: undefined })]));
    expect(await read('pack.md')).toMatch(/\nNot reviewable:\n\n- `\/shut`: \w/);
  });

  it('has the model tried before the work is given away, and never replaced in silence', async () => {
    const md = await (await packed()).read('pack.md');
    expect(md).toContain('First give the small model one tiny job');
    expect(md).toContain('screenshots/a@375.png');
    expect(md).toContain('stop and ask the user');
    expect(md).toContain('write the pack again without `--level economy`');
    expect(md).toContain('use the agent `smokejumper-reader` when it is there');
  });

  it('records the level and the page jobs in pack.json', async () => {
    const { read } = await packed();
    const pack = JSON.parse(await read('pack.json')) as Record<string, unknown>;
    expect(pack.level).toBe('economy');
    expect(pack.pageJobs).toEqual([
      { job: 'review/pages-1.md', answer: 'review/pages-answer-1.json', routes: ROUTES.slice(0, 6) },
      { job: 'review/pages-2.md', answer: 'review/pages-answer-2.json', routes: ['/g'] },
    ]);
  });

  it('marks its own line of the estimate', async () => {
    const { estimate } = await packed();
    expect(estimate).toMatch(/^estimate, economy \(this pack\): 14 pictures in 4 jobs and the pages in 2; /m);
  });
});

describe('the answers of an economy review', () => {
  it('are joined by the one line of pack.md, with the decisions of answer.json', async () => {
    const { cwd, dir, put } = await packed(report([pg('/a', 1440), pg('/b', 1440)]));
    const pages = await put('pages-answer-1.json', { reviewer: helper, findings: [finding('/a', 'The headline is misspelled'), finding('/b', 'A date is in the past')] });
    const looks = await put('visual-answer-1.json', { reviewer: helper, answers: [{ route: '/a', question: 9, found: true }], findings: [finding('/a', 'A typo stands in the headline', { loss: 'It looks careless.' })] });
    const own = await put('answer.json', { reviewer: helper, findings: [], same: [['pages-answer-1.json#0', 'visual-answer-1.json#0']] });
    expect(await review(cwd, [dir, '--ingest', own, '--ingest', pages, '--ingest', looks])).toMatchObject({ code: 0 });
    const stored = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report;
    expect(stored.review?.findings.map((f) => [f.route, f.title])).toEqual([['/a', 'The headline is misspelled'], ['/b', 'A date is in the past']]);
  });

  // a helper reads pages, whose words are not to be trusted with the findings of others (D540)
  it.each([
    ['same', { same: [['pages-answer-1.json#0', 'pages-answer-1.json#1']] }, 'pages-answer-1.json: same: only the file of the whole review may decide about findings; put it into answer.json'],
    ['leaveOut', { leaveOut: [{ finding: 'pages-answer-1.json#0', kind: 'wrong', checked: 'I looked again' }] }, 'pages-answer-1.json: leaveOut: only the file of the whole review'],
    ['summary', { summary: [{ text: 'All is well.', findings: ['pages-answer-1.json#0'] }] }, 'pages-answer-1.json: summary: only the file of the whole review'],
  ])('refuse %s in the file of a page job', async (_key, decision, error) => {
    const { cwd, dir, put } = await packed(report([pg('/a', 1440)]));
    const own = await put('answer.json', { reviewer: helper, findings: [] });
    const pages = await put('pages-answer-1.json', { reviewer: helper, findings: [finding('/a', 'One thing'), finding('/a', 'Another thing')], ...decision });
    const r = await review(cwd, [dir, '--ingest', own, '--ingest', pages]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(error);
  });
});

describe('a pack of another level', () => {
  it('removes the page jobs that it does not write again and the answers of the economy one, and says so', async () => {
    const { cwd, dir, files, put } = await packed(report([pg('/a', 1440)]));
    await put('pages-answer-1.json', { reviewer: helper, findings: [] });
    await put('pages-2.md', {});
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`warning: removed 2 files of an earlier pack: ${join(dir, 'review', 'pages-answer-1.json')}, ${join(dir, 'review', 'pages-2.md')}\n`);
    expect(await files()).toEqual(['findings.schema.json', 'pack.json', 'pack.md', 'pages-1.md', 'read-1.md', 'visual-1.md']);
  });
});

describe('the specs of an economy pack', () => {
  const spec = (route: string, invariant: string) => `---\nroute: ${route}\npurpose: It works\nstatus: draft\ninvariants:\n  - ${invariant}\n---\n`;
  const judgeInput = (specId: string, route: string) => ({ specId, route, url: `http://localhost:3100${route}`, viewport: 1440, screenshot: `screenshots/${specId}-judge.png`, snapshot: `snapshots/${specId}-judge.yml`, reason: 'no model' as const });

  async function withSpecs() {
    const p = await project({ ...report(ROUTES.map((route) => pg(route, 1440))), judgeInputs: [judgeInput('a', '/a'), judgeInput('g', '/g'), judgeInput('z', '/z'), judgeInput('gone', '/a')] } as Report);
    await mkdir(join(p.cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100' }));
    for (const [id, text] of [['a', 'The first rule'], ['g', 'The second rule'], ['z', 'The rule of a page with no job']] as const) {
      await writeFile(join(p.cwd, 'smokejumper', 'specs', `${id}.md`), spec(`/${id}`, text));
      await writeFile(join(p.dir, 'screenshots', `${id}-judge.png`), 'x');
      await writeFile(join(p.dir, 'snapshots', `${id}-judge.yml`), '- text\n');
    }
    expect(await review(p.cwd, [p.dir, '--level', 'economy'])).toMatchObject({ code: 0 });
    return Object.assign((name: string) => readFile(join(p.dir, 'review', name), 'utf8'), { cwd: p.cwd, dir: p.dir });
  }

  // the attach wants a verdict for every rule: a helper that failed must not leave the agent with a refused answer
  it('says which verdicts to write for a page job that gave no answer, and takes them', async () => {
    const read = await withSpecs();
    const md = await read('pack.md');
    expect(md).toContain('- `pages-answer-1.json`: `a`, index 0\n');
    expect(md).toContain('- `pages-answer-2.json`: `g`, index 0; `z`, index 0\n');
    const unsure = (specId: string) => ({ specId, index: 0, verdict: 'unsure', reason: 'not read: the helper gave no answer' });
    const file = async (name: string, answer: object) => {
      await writeFile(join(read.dir, 'review', name), JSON.stringify(answer));
      return ['--ingest', join(read.dir, 'review', name)];
    };
    const own = await file('answer.json', { reviewer: helper, findings: [], judgments: [unsure('a')] });
    const second = await file('pages-answer-2.json', { reviewer: helper, findings: [], judgments: [unsure('g'), { ...unsure('z'), verdict: 'pass' }] });
    const r = await review(read.cwd, [read.dir, ...own, ...second]);
    expect(r).toMatchObject({ code: 0 });
    expect(r.stderr).toContain('warning: no answer of page job 1 is attached: nobody read /a, /b, /c, /d, /e, /f\n');
  });

  it('gives each rule to the job that has its page, and one of no page of the pack to the last job', async () => {
    const read = await withSpecs();
    const [one, two] = [await read('pages-1.md'), await read('pages-2.md')];
    expect(one).toContain('The first rule');
    expect(one).not.toMatch(/The second rule|no job/);
    expect(two).toContain('The second rule');
    expect(two).toContain('The rule of a page with no job');
    expect(two).not.toContain('The first rule');
  });

  it('says which rule nobody can judge', async () => {
    const read = await withSpecs();
    expect(await read('pack.md')).toMatch(/\nNot judgeable:\n\n- `gone` \(`\/a`\): \w/);
  });

  it('offers no spec to refresh: a small model rewrites none', async () => {
    const read = await withSpecs();
    expect(JSON.parse(await read('pack.json'))).toMatchObject({ refreshable: [] });
    expect(await read('pages-1.md')).not.toContain('Specs you may refresh');
  });
});

describe('the flag --level', () => {
  it.each([
    [['--level', 'cheap'], 'error: --level must be thorough or economy (got "cheap")\n'],
    [['--level', 'economy', '--judge-only'], 'error: --level cannot be used with --judge-only\n'],
    [['--level', 'economy', '--not-run', 'declined'], 'error: --level cannot be used with --not-run\n'],
    [['--level', 'economy', '--ingest', 'answer.json'], 'error: --level cannot be used with --ingest\n'],
  ])('refuses %j', async (args, error) => {
    const p = await project();
    expect(await review(p.cwd, [p.dir, ...args])).toMatchObject({ code: 2, stderr: error });
  });

  it('takes thorough, which is the pack without the flag', async () => {
    const { read, cwd, dir } = await packed(sevenRoutes(), []);
    const names = ['pack.md', 'pack.json', 'visual-1.md'];
    const before = await Promise.all(names.map(read));
    expect(await review(cwd, [dir, '--level', 'thorough'])).toMatchObject({ code: 0 });
    expect(await Promise.all(names.map(read))).toEqual(before);
  });
});
