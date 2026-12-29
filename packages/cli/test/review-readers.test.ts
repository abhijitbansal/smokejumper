import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { runCli } from '../src/program';
import { withoutEstimate } from './attached-line';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';
import { addRun, answer as pictureAnswer, crawl, FIRST, pages, SECOND } from './review-reuse-shared';
import { pg, project, report, TINY_PNG } from './review-shared';

// SMOKEJUMPER_REVIEW_READERS=1: at the thorough level each reader gets the pictures and the texts of two pages, and the agent only joins (D665).

const ON = { SMOKEJUMPER_REVIEW_READERS: '1' };
const FIVE = ['/a', '/b', '/c', '/d', '/e'];
const both = (routes: readonly string[]): PageResult[] => routes.flatMap((route) => [pg(route, 375), pg(route, 1440)]);
/** A page with its first screen and `parts` slices at each size. */
const sliced = (route: string, parts: number): PageResult[] =>
  [375, 1440].map((width) => {
    const page = pg(route, width);
    return { ...page, screenshotParts: Array.from({ length: parts }, (_, i) => (page.screenshot as string).replace(/\.png$/, `-part${i + 1}.png`)) };
  });

async function review(cwd: string, args: string[], env: Record<string, string | undefined> = ON) {
  const f = fakeIo(cwd, env);
  const code = await runCli(['review', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: withoutEstimate(f.stderr()), all: f.stderr() };
}

const inReview = (dir: string) => ({
  read: (name: string) => readFile(join(dir, 'review', name), 'utf8'),
  files: async () => (await readdir(join(dir, 'review'))).sort(),
  put: async (name: string, answer: unknown) => {
    await writeFile(join(dir, 'review', name), JSON.stringify(answer));
    return ['--ingest', join(dir, 'review', name)];
  },
});

async function packed(rep: Report = report(both(FIVE)), args: string[] = [], env: Record<string, string | undefined> = ON) {
  const p = await project(rep);
  const r = await review(p.cwd, [p.dir, ...args], env);
  expect(r).toMatchObject({ code: 0 });
  return { ...p, ...r, ...inReview(p.dir) };
}

const PICTURE = /[\w-]+@\d+(?:-part\d+|-flows|-full|-judge(?:-narrow)?)?\.png/g;
const namesIn = (text: string, pattern: RegExp): string[] => [...new Set(text.match(pattern) ?? [])].sort();

/** What each reader is sent to: the pictures and the page texts that the files named by its `read-<n>.md` name. */
async function given({ read, files }: Pick<ReturnType<typeof inReview>, 'read' | 'files'>) {
  const own = (await files()).filter((name) => /^read-\d+\.md$/.test(name));
  return Promise.all(
    own.map(async (name) => {
      const jobs = namesIn(await read(name), /(?:visual|pages)-\d+\.md/g);
      const text = (await Promise.all(jobs.map(read))).join('\n');
      return { name, jobs, pictures: namesIn(text, PICTURE), routes: namesIn(text, /(?<=^## `)[^`]+/gm) };
    }),
  );
}
const lead = async (read: (name: string) => Promise<string>, name = 'pages-1.md'): Promise<string> => (await read(name)).split('## The job')[0] as string;

const finding = (route: string, title: string, over: object = {}) => ({ route, category: 'wording', severity: 'medium', confidence: 'high', title, detail: 'd', evidence: 'e', ...over });
const strong = { model: 'strong-1', harness: 'test' };

describe('the switch', () => {
  it.each([
    ['yes', [], 'error: SMOKEJUMPER_REVIEW_READERS must be 1 or empty (got "yes")\n'],
    ['0', [], 'error: SMOKEJUMPER_REVIEW_READERS must be 1 or empty (got "0")\n'],
    ['1', ['--level', 'economy'], 'error: SMOKEJUMPER_REVIEW_READERS cannot be used with --level economy: that level has readers of its own\n'],
  ])('refuses the value %j with %j', async (value, args, error) => {
    const p = await project();
    expect(await review(p.cwd, [p.dir, ...args], { SMOKEJUMPER_REVIEW_READERS: value })).toMatchObject({ code: 2, stderr: error });
  });

  it.each([[undefined], ['']])('writes the pack of today when it is %j', async (value) => {
    const { files, read } = await packed(undefined, [], { SMOKEJUMPER_REVIEW_READERS: value });
    expect(await files()).toEqual(['findings.schema.json', 'pack.json', 'pack.md', 'visual-1.md', 'visual-2.md', 'visual-3.md']);
    expect(await read('pack.md')).toContain('## Routes to review (5 of 5 routes)');
  });

  it('counts with --level thorough too', async () => {
    expect(await (await packed(undefined, ['--level', 'thorough'])).files()).toContain('read-1.md');
  });

  it('leaves a pack of the invariants alone as it is, and an ingest', async () => {
    const p = await project({ ...report([pg('/a', 1440)]), judgeInputs: [] } as Report);
    expect((await review(p.cwd, [p.dir, '--judge-only'])).stderr).toContain('nothing to judge');
    await mkdir(join(p.dir, 'review'), { recursive: true });
    expect(await review(p.cwd, [p.dir, ...(await inReview(p.dir).put('answer.json', { reviewer: {}, findings: [] }))])).toMatchObject({ code: 0 });
  });
});

describe('what each reader gets', () => {
  it('two pages, their pictures first and then their texts', async () => {
    const p = await packed();
    expect(await p.files()).toEqual(['findings.schema.json', 'pack.json', 'pack.md', 'pages-1.md', 'pages-2.md', 'pages-3.md', 'read-1.md', 'read-2.md', 'read-3.md', 'visual-1.md', 'visual-2.md', 'visual-3.md']);
    expect((await given(p)).map(({ name, jobs, routes }) => [name, jobs, routes])).toEqual([
      ['read-1.md', ['pages-1.md', 'visual-1.md'], ['/a', '/b']],
      ['read-2.md', ['pages-2.md', 'visual-2.md'], ['/c', '/d']],
      ['read-3.md', ['pages-3.md', 'visual-3.md'], ['/e']],
    ]);
    const first = await p.read('read-1.md');
    const at = (name: string): number => first.indexOf(join(p.dir, 'review', name));
    expect([at('visual-1.md'), at('visual-answer-1.json'), at('pages-1.md'), at('pages-answer-1.json')].every((place, i, all) => place > (all[i - 1] ?? 0))).toBe(true);
    expect(p.stderr).toBe('packed 5 routes, 3 picture jobs, 3 page jobs, 3 readers\n');
  });

  const journey = pg('/a', 1440, { kind: 'flows', specId: 'a', screenshot: 'screenshots/a@1440-flows.png', snapshot: undefined });
  const flow = { specId: 'a', route: '/a', flowId: 'order', viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 };
  it.each<[string, Report, string[], string[][]]>([
    ['pages of one size', report([pg('/a', 1440), pg('/b', 1440), pg('/c', 1440)]), [], [['a@1440.png', 'b@1440.png'], ['c@1440.png']]],
    ['a size in the middle', report([375, 768, 1440].map((width) => pg('/a', width))), ['--widths', '375,768,1440'], [['a@1440.png', 'a@375.png', 'a@768.png']]],
    ['the end of a journey', { ...report([pg('/a', 1440), journey, pg('/b', 1440), pg('/c', 1440)]), flows: [flow] } as Report, [], [['a@1440-flows.png', 'a@1440.png', 'b@1440.png'], ['c@1440.png']]],
    ['a page split by its sizes', report([...sliced('/a', 6), pg('/b', 375), pg('/b', 1440)]), ['--max-pictures', '12'], [
      ['a@375-part1.png', 'a@375-part2.png', 'a@375-part3.png', 'a@375-part4.png', 'a@375-part5.png', 'a@375-part6.png', 'a@375.png'],
      ['a@1440-part1.png', 'a@1440-part2.png', 'a@1440-part3.png', 'a@1440-part4.png', 'a@1440-part5.png', 'a@1440-part6.png', 'a@1440.png', 'b@1440.png', 'b@375.png'],
    ]],
    ['no picture jobs', report(both(['/a', '/b', '/c'])), ['--no-visual'], [['a@1440.png', 'a@375.png', 'b@1440.png', 'b@375.png'], ['c@1440.png', 'c@375.png']]],
  ])('each picture goes to one reader: %s', async (_what, rep, args, expected) => {
    expect((await given(await packed(rep, args))).map((reader) => reader.pictures)).toEqual(expected);
  });

  it('gives each address of a route to the reader of that route', async () => {
    const at = (n: number, width: number) => pg('/p/[id]', width, { url: `http://localhost:3100/p/${n}`, screenshot: `screenshots/p-id-${n}@${width}.png`, snapshot: `snapshots/p-id-${n}@${width}.yml` });
    const p = await packed(report([at(1, 1440), at(2, 1440), pg('/x', 1440), pg('/y', 1440)]), ['--variants', '2']);
    const readers = await given(p);
    const all = readers.flatMap((reader) => reader.pictures);
    expect(readers).toHaveLength(2);
    expect(all).toHaveLength(4);
    expect(new Set(all).size).toBe(4);
    expect(await lead(p.read)).toContain('It did not show these: open them now, and report how they look too: `p-id-2@1440.png`.');
  });

  it('leaves the picture jobs word for word as they are without the switch', async () => {
    const p = await packed();
    const jobs = await Promise.all([1, 2, 3].map((n) => p.read(`visual-${n}.md`)));
    expect(await review(p.cwd, [p.dir], {})).toMatchObject({ code: 0 });
    expect(await Promise.all([1, 2, 3].map((n) => p.read(`visual-${n}.md`)))).toEqual(jobs);
  });

  it('a split page: its text goes to one reader, who is told which size somebody else sees', async () => {
    const p = await packed(report(sliced('/a', 6)), ['--max-pictures', '12']);
    expect((await given(p)).map(({ jobs }) => jobs)).toEqual([['pages-1.md', 'visual-1.md'], ['visual-2.md']]);
    expect(await lead(p.read)).toContain('Another reader looks at `/a` at 1440 px and reports how it looks there.');
    expect(await p.read('read-2.md')).not.toContain('pages-');
  });

  it('a split page whose other half an earlier run answered: its reader opens those pictures too, and knows that answer', async () => {
    const rep = (id: string) => crawl(id, { pages: sliced('/a', 6) });
    const withParts = async (dir: string) => {
      for (const width of [375, 1440]) for (let i = 1; i <= 6; i++) await writeFile(join(dir, 'screenshots', `a@${width}-part${i}.png`), TINY_PNG);
    };
    const args = ['--max-pictures', '12'];
    const p = await project(rep(FIRST), FIRST);
    await withParts(p.dir);
    expect(await review(p.cwd, [p.dir, ...args])).toMatchObject({ code: 0 });
    const first = inReview(p.dir);
    const files = [await first.put('answer.json', { reviewer: strong, findings: [] }), await first.put('visual-answer-2.json', { reviewer: strong, answers: [], findings: [] })];
    expect(await review(p.cwd, [p.dir, ...files.flat()])).toMatchObject({ code: 0 });
    const dir = await addRun(p.runsDir, rep(SECOND));
    await withParts(dir);
    expect(await review(p.cwd, [dir, ...args])).toMatchObject({ code: 0 });
    const next = inReview(dir);
    expect((await given(next)).map(({ jobs }) => jobs)).toEqual([['pages-1.md', 'visual-1.md']]);
    const text = await lead(next.read);
    expect(text).toContain('It did not show these: open them now, and report how they look too: `a@1440.png`, `a@1440-part1.png`, `a@1440-part2.png`, `a@1440-part3.png`, `a@1440-part4.png`, `a@1440-part5.png`, `a@1440-part6.png`.');
    expect(text).toContain(`\`${join(dir, 'review', 'visual-answer-2.json')}\``);
    expect(text).not.toContain('Another reader');
  });
});

describe('the page part of a reader', () => {
  it('has the look of the pages reported again, and what the picture answer holds left out', async () => {
    const p = await packed();
    const text = await lead(p.read);
    expect(text).toContain('The pictures it showed are in this conversation: do not open those again');
    expect(text).toContain('also how a page looks');
    expect(text).toContain(`What \`${join(p.dir, 'review', 'visual-answer-1.json')}\` holds is reported: do not repeat it.`);
    expect(await p.read('pages-1.md')).not.toContain('Report nothing of the categories');
  });

  it('asks for the name of the model that reads, not for one of an example', async () => {
    const { read } = await packed();
    expect(await read('pages-1.md')).toContain('"reviewer": { "model": "the model you are", "harness": "the program you run in" }');
    expect(await read('pages-1.md')).not.toContain('haiku');
  });

  it('has the pictures opened when no picture job was written', async () => {
    const { read } = await packed(undefined, ['--no-visual']);
    expect(await lead(read)).not.toMatch(/do not open those again|visual-answer/);
    expect(await read('read-1.md')).not.toContain('visual-');
  });

  it('has the pictures opened when an earlier run answered the picture job: a page is never read from its text alone', async () => {
    const p = await project(crawl(FIRST), FIRST);
    expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
    const first = inReview(p.dir);
    const files = [await first.put('answer.json', { reviewer: strong, findings: [] }), await first.put('pages-answer-1.json', { reviewer: strong, findings: [] }), await first.put('visual-answer-1.json', pictureAnswer('model-a'))];
    expect(await review(p.cwd, [p.dir, ...files.flat()])).toMatchObject({ code: 0 });
    const dir = await addRun(p.runsDir, crawl(SECOND));
    expect(await review(p.cwd, [dir])).toMatchObject({ code: 0 });
    const next = inReview(dir);
    expect((await given(next)).map(({ jobs }) => jobs)).toEqual([['pages-1.md']]);
    const text = await lead(next.read);
    expect(text).toContain('An earlier run answered the picture job of these pages');
    expect(text).toContain('Open the pictures below all the same');
    expect(await next.read('pages-1.md')).toContain('about@375.png');
    expect(await next.read('pack.md')).toContain('- `visual-1.md`: by `model-a`');
  });
});

describe('pack.md of the agent that joins', () => {
  it('names each reader once, and no page text, picture or job to read', async () => {
    const { read, dir } = await packed();
    const md = await read('pack.md');
    for (const n of [1, 2, 3]) expect(md.split(join(dir, 'review', `read-${n}.md`))).toHaveLength(2);
    expect(md).not.toMatch(/\.png|\.yml|visual-\d+\.md|pages-\d+\.md/);
    const at = (name: string) => `--ingest '${join(dir, 'review', name)}'`;
    expect(md).toContain([at('answer.json'), ...[1, 2, 3].map((n) => at(`pages-answer-${n}.json`)), ...[1, 2, 3].map((n) => at(`visual-answer-${n}.json`))].join(' '));
  });

  it('says for each reader which pages it looks at and which answers it writes, also of a split page', async () => {
    const { read, dir } = await packed(report([...sliced('/a', 6), pg('/b', 375), pg('/b', 1440)]), ['--max-pictures', '12']);
    const md = await read('pack.md');
    const at = (n: number) => join(dir, 'review', `read-${n}.md`);
    expect(md).toContain(`- \`${at(1)}\`: \`/a\`; answers \`visual-answer-1.json\`, \`pages-answer-1.json\`\n- \`${at(2)}\`: \`/a, /b\`; answers \`visual-answer-2.json\`, \`pages-answer-2.json\`\n`);
    expect(md).toContain('leave its files out of the line at the end');
  });

  it('asks for the strongest model by name at the start, says what to do without the agent, and has the model checked before the attach', async () => {
    const md = await (await packed()).read('pack.md');
    expect(md).toContain('on your strongest model that reads images');
    expect(md).toContain('name that model when you start it');
    expect(md).toContain('use the agent `smokejumper-reader` when it is there');
    expect(md).toContain('Without that agent, a general helper');
    expect(md).toContain('do the files yourself, one after the other');
    expect(md).toContain('look at `reviewer.model` in each answer');
    expect(md).toContain('in place of steps 6 to 8 of the skill');
    expect(md).not.toMatch(/small model|economy/);
  });

  it('records the thorough level and the page jobs, and no estimate', async () => {
    const { read, all } = await packed();
    const pack = JSON.parse(await read('pack.json')) as Record<string, unknown>;
    expect(pack.level).toBe('thorough');
    expect(pack).not.toHaveProperty('estimate');
    expect(pack.pageJobs).toEqual([['/a', '/b'], ['/c', '/d'], ['/e']].map((routes, i) => ({ job: `review/pages-${i + 1}.md`, answer: `review/pages-answer-${i + 1}.json`, routes })));
    expect(all.match(/^estimate.*$/gm)).toEqual(['estimate: none, what SMOKEJUMPER_REVIEW_READERS costs is not measured yet']);
  });
});

describe('the answers of the readers', () => {
  const answers = async ({ put }: Pick<ReturnType<typeof inReview>, 'put'>, over: { own?: object; page?: object } = {}) => [
    ...(await put('answer.json', { reviewer: strong, findings: [], ...over.own })),
    ...(await put('pages-answer-1.json', { reviewer: strong, findings: [finding('/a', 'The headline is misspelled')], ...over.page })),
    ...(await put('visual-answer-1.json', { reviewer: strong, answers: [{ route: '/b', question: 2, found: true }], findings: [finding('/b', 'The menu wraps', { category: 'layout', loss: 'l' })] })),
  ];
  const stored = async (dir: string) => (JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report).review;

  it('become one thorough review, and every page counts as read', async () => {
    const p = await packed(report(both(['/a', '/b'])));
    expect(await review(p.cwd, [p.dir, ...(await answers(p))])).toMatchObject({ code: 0 });
    const kept = await stored(p.dir);
    expect(kept?.findings.map((f) => [f.route, f.title])).toEqual([['/a', 'The headline is misspelled'], ['/b', 'The menu wraps']]);
    expect(kept).not.toHaveProperty('level');
    expect(kept?.coverage?.read).toEqual(['/a', '/b']);
  });

  it('are named when one is missing, and its pages do not count as read', async () => {
    const p = await packed(report(both(['/a', '/b', '/c'])));
    const second = await p.put('visual-answer-2.json', { reviewer: strong, answers: [], findings: [] });
    const r = await review(p.cwd, [p.dir, ...(await answers(p)), ...second]);
    expect(r).toMatchObject({ code: 0 });
    expect(r.stderr).toContain('warning: no answer of page job 2 is attached: nobody read /c\n');
    expect((await stored(p.dir))?.coverage?.read).toEqual(['/a', '/b']);
  });

  it.each([
    ['the size it was given', [{ route: '/a', viewports: [375] }], ['/a']],
    ['only the size of the other reader', [{ route: '/a', viewports: [1440] }], []],
    ['no size', [{ route: '/a', viewports: [] }], []],
    ['no page', [], []],
  ])('count a split page as read by what its reader lists: %s', async (_what, reviewed, read) => {
    const p = await packed(report(sliced('/a', 6)), ['--max-pictures', '12']);
    const page = await p.put('pages-answer-1.json', { reviewer: strong, findings: [], reviewed });
    const rest = await Promise.all(['answer.json', 'visual-answer-1.json', 'visual-answer-2.json'].map((name) => p.put(name, { reviewer: strong, findings: [] })));
    expect(await review(p.cwd, [p.dir, ...page, ...rest.flat()])).toMatchObject({ code: 0 });
    expect((await stored(p.dir))?.coverage?.read ?? []).toEqual(read);
  });

  it('count no page as read when a pack lost the mark of the readers and a page answer is missing', async () => {
    const p = await packed(report(both(['/a'])));
    await p.put('pack.json', { ...(JSON.parse(await p.read('pack.json')) as object), readers: undefined });
    const files = [await p.put('answer.json', { reviewer: strong, findings: [] }), await p.put('visual-answer-1.json', { reviewer: strong, answers: [], findings: [] })];
    expect(await review(p.cwd, [p.dir, ...files.flat()])).toMatchObject({ code: 0 });
    expect((await stored(p.dir))?.coverage?.read ?? []).toEqual([]);
  });

  it.each([
    ['lists one size of two', { reviewed: [{ route: '/a', viewports: [375] }, { route: '/b', viewports: [375, 1440] }] }],
    ['saw no picture of either page', { reviewer: { model: 'strong-1 (text only)' } }],
  ])('do not count a whole page as read when its reader %s', async (_what, page) => {
    const p = await packed(report(both(['/a', '/b'])));
    expect(await review(p.cwd, [p.dir, ...(await answers(p, { page }))])).toMatchObject({ code: 0 });
    expect((await stored(p.dir))?.coverage?.read ?? []).not.toContain('/a');
  });

  it.each([['damaged', [{ job: 'review/other.md' }]], ['null', null], ['gone', undefined]])('count no page as read when the list of page jobs is %s', async (_what, pageJobs) => {
    const p = await packed(report(both(['/a'])));
    await p.put('pack.json', { ...(JSON.parse(await p.read('pack.json')) as object), pageJobs });
    const files = [await p.put('answer.json', { reviewer: strong, findings: [] }), await p.put('visual-answer-1.json', { reviewer: strong, answers: [], findings: [] })];
    expect(await review(p.cwd, [p.dir, ...files.flat()])).toMatchObject({ code: 0 });
    expect((await stored(p.dir))?.coverage?.read ?? []).toEqual([]);
  });

  it('may not decide about the findings of others', async () => {
    const p = await packed(report(both(['/a', '/b'])));
    const r = await review(p.cwd, [p.dir, ...(await answers(p, { page: { leaveOut: [{ finding: 'visual-answer-1.json#0', kind: 'wrong', checked: 'x' }] } }))]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('pages-answer-1.json: leaveOut: only the file of the whole review');
  });

  it('let the next run leave the pages out as read', async () => {
    const p = await project(crawl(FIRST, { pages: pages(['/a', '/b']) }), FIRST);
    expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
    expect(await review(p.cwd, [p.dir, ...(await answers(inReview(p.dir)))])).toMatchObject({ code: 0 });
    const dir = await addRun(p.runsDir, crawl(SECOND, { pages: pages(['/a', '/b', '/c']) }));
    expect((await review(p.cwd, [dir, '--skip-unchanged'])).stderr).toContain('left out 2 pages that are as an earlier review read them: /a, /b\n');
  });
});

describe('an economy pack whose list of page jobs is damaged', () => {
  it('still counts no page as read', async () => {
    const p = await packed(report(both(['/a'])), ['--level', 'economy'], {});
    const pack = JSON.parse(await p.read('pack.json')) as Record<string, unknown>;
    await p.put('pack.json', { ...pack, pageJobs: [{ job: 'review/other.md' }] });
    const files = [await p.put('answer.json', { reviewer: strong, findings: [] }), await p.put('visual-answer-1.json', { reviewer: strong, answers: [], findings: [] })];
    expect(await review(p.cwd, [p.dir, ...files.flat()], {})).toMatchObject({ code: 0 });
    const kept = (JSON.parse(await readFile(join(p.dir, 'report.json'), 'utf8')) as Report).review;
    expect(kept?.coverage?.read ?? []).toEqual([]);
  });
});

describe('a later pack', () => {
  it('removes the files of the readers', async () => {
    const p = await packed(report(both(['/a'])));
    await p.put('pages-answer-1.json', { reviewer: strong, findings: [] });
    const r = await review(p.cwd, [p.dir], {});
    expect(r.stderr).toContain('warning: removed 3 files of an earlier pack: ');
    expect(await p.files()).toEqual(['findings.schema.json', 'pack.json', 'pack.md', 'visual-1.md']);
  });
});

describe('the specs of the pages', () => {
  const spec = (route: string, invariant: string) => `---\nroute: ${route}\npurpose: It works\nstatus: draft\ninvariants:\n  - ${invariant}\n---\n`;
  const RULES = { a: 'The first rule', b: 'The second rule', c: 'The third rule' };

  async function withSpecs(args: string[] = []) {
    const judged = (id: string) => ({ specId: id, route: `/${id}`, url: `http://localhost:3100/${id}`, viewport: 1440, screenshot: `screenshots/${id}-judge.png`, snapshot: `snapshots/${id}-judge.yml`, reason: 'no model' as const });
    const ids = Object.keys(RULES);
    const rep = { ...report(ids.map((id) => pg(`/${id}`, 1440, { specId: id }))), judgeInputs: ids.map(judged) } as Report;
    const p = await project({ ...rep, run: { ...rep.run, mode: 'run' } });
    await mkdir(join(p.cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100' }));
    for (const [id, rule] of Object.entries(RULES)) {
      await writeFile(join(p.cwd, 'smokejumper', 'specs', `${id}.md`), spec(`/${id}`, rule));
      await writeFile(join(p.dir, 'screenshots', `${id}-judge.png`), 'x');
      await writeFile(join(p.dir, 'snapshots', `${id}-judge.yml`), '- text\n');
    }
    expect(await review(p.cwd, [p.dir, ...args])).toMatchObject({ code: 0 });
    return { ...p, ...inReview(p.dir) };
  }

  it('go to the reader of the page: its rules to judge and its spec to refresh', async () => {
    const { read } = await withSpecs();
    const texts = await Promise.all([read('pages-1.md'), read('pages-2.md')]);
    const offers = texts.map((text) => namesIn(text.slice(text.indexOf('## Specs you may refresh')), /(?<=^### `)[^`]+/gm));
    expect(offers).toEqual([['a', 'b'], ['c']]);
    const toJudge = texts.map((text) => text.slice(text.indexOf('## Invariants to judge')));
    expect(toJudge.map((text) => Object.values(RULES).filter((rule) => text.includes(rule)))).toEqual([['The first rule', 'The second rule'], ['The third rule']]);
    expect(await read('pack.md')).not.toContain('refreshes no spec');
  });

  it('have the pictures of a rule opened that the picture job did not show, for the rule alone, also of a page that is not in the pack', async () => {
    const { read } = await withSpecs(['--max-pages', '2']);
    expect(await lead(read)).toContain('It did not show these either: open them now, only to judge the rules below: `a-judge.png`, `b-judge.png`, `c-judge.png`.');
    expect(await lead(read)).not.toContain('report how they look too');
  });

  it('take the update that a reader proposes', async () => {
    const p = await withSpecs();
    const verdict = (specId: string) => ({ specId, index: 0, verdict: 'pass', reason: 'seen' });
    const files = [
      await p.put('answer.json', { reviewer: strong, findings: [] }),
      await p.put('pages-answer-1.json', { reviewer: strong, findings: [], judgments: [verdict('a'), verdict('b')], specUpdates: [{ specId: 'a', summary: 'Lists the prices.' }] }),
      await p.put('pages-answer-2.json', { reviewer: strong, findings: [], judgments: [verdict('c')] }),
    ];
    const r = await review(p.cwd, [p.dir, ...files.flat()]);
    expect(r).toMatchObject({ code: 0 });
    expect(await readFile(join(p.cwd, 'smokejumper', 'specs', 'a.md'), 'utf8')).toContain('Lists the prices.');
  });
});

it('a rule of a split page has its picture opened, although another reader looks at that size', async () => {
  const rep = { ...report(sliced('/a', 6)), judgeInputs: [{ specId: 'a', route: '/a', url: 'http://localhost:3100/a', viewport: 1440, screenshot: 'screenshots/a@1440.png', snapshot: 'snapshots/a@1440.yml', reason: 'no model' as const }] } as Report;
  const p = await project({ ...rep, run: { ...rep.run, mode: 'run' } });
  await mkdir(join(p.cwd, 'smokejumper', 'specs'), { recursive: true });
  await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100' }));
  await writeFile(join(p.cwd, 'smokejumper', 'specs', 'a.md'), '---\nroute: /a\npurpose: It works\nstatus: draft\ninvariants:\n  - The first rule\n---\n');
  expect(await review(p.cwd, [p.dir, '--max-pictures', '12'])).toMatchObject({ code: 0 });
  const { read } = inReview(p.dir);
  expect(await read('pages-1.md')).toContain('The first rule');
  expect(await lead(read)).toContain('It did not show these either: open them now, only to judge the rules below: `a@1440.png`.');
});

it('a read file names files by their full path, so that a reader finds them from any folder', async () => {
  const { read, dir } = await packed();
  const paths = (await read('read-1.md')).match(/`[^`]*\.(?:md|json)`/g) ?? [];
  expect([...new Set(paths)].map((path) => path.slice(1, -1))).toEqual(['visual-1.md', 'visual-answer-1.json', 'pages-1.md', 'pages-answer-1.json'].map((name) => join(dir, 'review', basename(name))));
});
