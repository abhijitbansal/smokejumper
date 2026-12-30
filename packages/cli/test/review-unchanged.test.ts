import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { addRun, crawl, FIRST, pages, SECOND, THIRD } from './review-reuse-shared';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';
import { gatingFinding, project, review } from './review-shared';
import { packFiles } from './pack-files';

// A page whose pictures and text are those an earlier review read need not be read again: the pack says so and `--skip-unchanged` leaves it out.

const finding = (route: string, title: string) => ({ route, category: 'wording', severity: 'medium', confidence: 'high', title, detail: 'd', evidence: 'e' });

interface Reading {
  args?: string[];
  /** what `answer.json` holds beside the one finding */
  answer?: object;
  /** the answer files of jobs that nobody wrote */
  missing?: string[];
  /** what the answer file of a job holds beside no finding */
  helpers?: Record<string, object>;
  /** whether the answers of the jobs stand before `answer.json` in the command */
  isPagesFirst?: boolean;
}

/** Packs the run and attaches an answer to every job of the pack but those of `missing`. */
async function reviewed(cwd: string, dir: string, { args = [], answer = {}, missing = [], helpers = {}, isPagesFirst = false }: Reading = {}) {
  expect(await review(cwd, [dir, ...args])).toMatchObject({ code: 0 });
  const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as Record<'visualJobs' | 'pageJobs', Array<{ answer: string }> | undefined>;
  const jobs = [...(pack.pageJobs ?? []), ...(pack.visualJobs ?? [])].map((job) => job.answer).filter((name) => !missing.includes(name));
  const files = (isPagesFirst ? [...jobs, 'review/answer.json'] : ['review/answer.json', ...jobs]).filter((name) => !missing.includes(name)).map((name) => join(dir, name));
  for (const file of files) await writeFile(file, JSON.stringify(file.endsWith('/answer.json') ? { reviewer: {}, findings: [finding('/pricing', 'The price is misspelled')], ...answer } : { reviewer: {}, findings: [], ...helpers[file.slice(dir.length + 1)] }));
  expect(await review(cwd, [dir, ...files.flatMap((file) => ['--ingest', file])])).toMatchObject({ code: 0 });
}

/** A project whose first run was reviewed, and a second run that shows the same but for what `change` does to its folder. */
async function twoRuns({ change, first = crawl(FIRST), second = crawl(SECOND), ...reading }: { change?: (dir: string) => Promise<void>; first?: Report; second?: Report } & Reading = {}) {
  const p = await project(first, FIRST);
  await reviewed(p.cwd, p.dir, reading);
  const dir = await addRun(p.runsDir, second);
  await change?.(dir);
  return { ...p, dir };
}

const threePages = (id: string) => crawl(id, { pages: pages(['/a', '/b', '/c']) });

const packedRoutes = async (dir: string) => (JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as { routes: Array<{ route: string }> }).routes.map((r) => r.route);
const changeAbout = (dir: string) => writeFile(join(dir, 'snapshots', 'about@1440.yml'), '- heading "New words"\n');

describe('review --skip-unchanged', () => {
  it('leaves out the page that an earlier review read just so, and keeps the one that changed', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout });
    const r = await review(cwd, [dir, '--skip-unchanged']);
    expect(r.code).toBe(0);
    expect(await packedRoutes(dir)).toEqual(['/about']);
    expect(await packFiles(dir)).toContain(`\nNot read again, because an earlier review read just these pictures and this text:\n\n- \`/pricing\`: the review of ${FIRST}\n`);
    expect(r.stderr).toContain('left out 1 page that is as an earlier review read it: /pricing\n');
  });

  it('keeps what was reported on a page it left out, in the report of this run', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout });
    expect(await review(cwd, [dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    const file = join(dir, 'review', 'answer.json');
    await writeFile(file, JSON.stringify({ reviewer: {}, findings: [] }));
    expect(await review(cwd, [dir, '--ingest', file])).toMatchObject({ code: 0 });
    const stored = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report;
    expect(stored.review?.known?.map((k) => [k.route, k.title, k.run])).toEqual([['/pricing', 'The price is misspelled', FIRST]]);
    expect(stored.review?.coverage).toMatchObject({ unchanged: ['/pricing'], notReviewable: [], leftOut: [] });
  });

  it.each<[string, (dir: string) => Promise<void>]>([
    ['another first screen', (dir) => writeFile(join(dir, 'screenshots', 'pricing@375.png'), 'other bytes')],
    ['another text on the phone only', (dir) => writeFile(join(dir, 'snapshots', 'pricing@375.yml'), '- heading "Other"\n')],
    ['another text', (dir) => writeFile(join(dir, 'snapshots', 'pricing@1440.yml'), '- heading "Other"\n')],
  ])('keeps a page with %s', async (_what, change) => {
    const { cwd, dir } = await twoRuns({ change: async (at) => { await changeAbout(at); await change(at); } });
    expect(await review(cwd, [dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
  });

  it('keeps a page that the earlier review was not given', async () => {
    const { cwd, dir } = await twoRuns({ first: crawl(FIRST, { pages: pages(['/pricing']) }) });
    expect(await review(cwd, [dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about']);
  });

  // offered is not read: nobody looked at the page, so nobody may look away from it
  it.each<[string, Reading]>([
    ['at one of the two sizes', { args: ['--widths', '375'] }],
    ['without its pictures', { args: ['--no-visual'] }],
    ['in a picture job that nobody answered', { missing: ['review/visual-answer-1.json'] }],
    ['with no answer of the one who reads the texts', { missing: ['review/pages-answer-1.json'] }],
    ['by a model that reads text only', { answer: { reviewer: { model: 'text only' } } }],
    ['and left out of the list of what it looked at', { helpers: { 'review/pages-answer-1.json': { reviewed: [{ route: '/about' }] } } }],
    ['and looked at it at one size, as its list says', { answer: { reviewed: [{ route: '/about' }, { route: '/pricing', viewports: [375] }] } }],
  ])('keeps a page that the earlier review was given %s', async (_how, reading) => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, ...reading });
    expect(await review(cwd, [dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
  });

  it('leaves a page out that the list of the earlier review names at both sizes', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, answer: { reviewed: [{ route: '/pricing', viewports: [375, 1440] }] } });
    expect(await review(cwd, [dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about']);
  });

  it('keeps the pages of an economy page job that nobody answered', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, args: ['--level', 'economy'], missing: ['review/pages-answer-1.json'] });
    expect(await review(cwd, [dir, '--skip-unchanged', '--level', 'economy'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
  });

  it('keeps every page when the owner has asked for something new since', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout });
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100', review: { instructions: ['Every page shows the phone number'] } }));
    expect(await review(cwd, [dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
  });

  // offered in between with other bytes: what is known of the page is of that state, so the older reading says nothing of now
  it('keeps a page that went back to what an older review read', async () => {
    const { cwd, dir, runsDir } = await twoRuns({ change: async (at) => { await changeAbout(at); await writeFile(join(at, 'screenshots', 'pricing@375.png'), 'other'); } });
    await reviewed(cwd, dir, { args: ['--no-visual'] });
    const third = await addRun(runsDir, crawl(THIRD));
    expect(await review(cwd, [third, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(third)).toEqual(['/about', '/pricing']);
  });

  it('keeps a route that is read at more than one address: a finding need not say which one it means', async () => {
    const second = { url: 'http://localhost:3100/pricing?plan=2' };
    const both = (id: string) => crawl(id, { pages: [...pages(), ...pages(['/pricing'], second)] });
    const { cwd, dir } = await twoRuns({ change: changeAbout, first: both(FIRST), second: both(SECOND), args: ['--variants', '2'] });
    expect(await review(cwd, [dir, '--skip-unchanged', '--variants', '2'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
  });

  describe('with an instruction of the owner', () => {
    const ASKED = 'Every page shows the phone number';
    const asked = async (result: string, findings: object[] = []) => {
      const p = await project(crawl(FIRST), FIRST);
      await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100', review: { instructions: [ASKED] } }));
      await reviewed(p.cwd, p.dir, { answer: { findings, instructions: [{ id: 'c1', result }] } });
      const dir = await addRun(p.runsDir, crawl(SECOND));
      await changeAbout(dir);
      expect(await review(p.cwd, [dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
      return packedRoutes(dir);
    };

    it('leaves out a page on which it held', async () => expect(await asked('holds')).toEqual(['/about']));
    it('leaves out a page when another one broke it', async () => expect(await asked('broken', [{ ...finding('/about', 'No phone number'), instruction: 'c1' }])).toEqual(['/about']));
    // else the pages that are read would make it "holds" in the new report
    it('keeps the page that broke it', async () => expect(await asked('broken', [{ ...finding('/pricing', 'No phone number'), instruction: 'c1' }])).toEqual(['/about', '/pricing']));
    it('keeps the page that broke it when its finding was left out as a repeat of a known one', async () => {
      const p = await project(crawl(FIRST), FIRST);
      await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100', review: { instructions: [ASKED] } }));
      const broken = (route: string, title: string) => ({ ...finding(route, title), instruction: 'c1' });
      const instructions = [{ id: 'c1', result: 'broken' }];
      await reviewed(p.cwd, p.dir, { answer: { findings: [broken('/pricing', 'No phone number here'), broken('/about', 'No phone number there')], instructions } });
      const second = await addRun(p.runsDir, crawl(SECOND));
      const repeat = { finding: 'answer.json#0', kind: 'repeat', of: { route: '/pricing', title: 'No phone number here' } };
      await reviewed(p.cwd, second, { answer: { findings: [broken('/pricing', 'Phone is not shown'), broken('/about', 'Still no phone number')], leaveOut: [repeat], instructions } });
      const third = await addRun(p.runsDir, crawl(THIRD));
      await changeAbout(third);
      expect(await review(p.cwd, [third, '--skip-unchanged'])).toMatchObject({ code: 0 });
      expect(await packedRoutes(third)).toEqual(['/about', '/pricing']);
    });
    it('keeps every page when nobody could tell', async () => expect(await asked('unsure')).toEqual(['/about', '/pricing']));
  });

  it('counts each helper of the economy level by its own list', async () => {
    const seven = ['/a', '/b', '/c', '/d', '/e', '/f', '/pricing'];
    const many = (id: string) => crawl(id, { pages: pages(seven) });
    const p = await project(many(FIRST), FIRST);
    await reviewed(p.cwd, p.dir, { args: ['--level', 'economy'], helpers: { 'review/pages-answer-2.json': { reviewed: [{ route: '/pricing' }] } } });
    const dir = await addRun(p.runsDir, many(SECOND));
    await writeFile(join(dir, 'snapshots', 'a@1440.yml'), '- heading "New"\n');
    expect(await review(p.cwd, [dir, '--level', 'economy', '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/a']);
  });

  // the pack holds 25 pages at most: those behind the cut are what a second review is for
  it('takes pages behind --max-pages in the place of those it leaves out', async () => {
    const { cwd, dir, runsDir } = await twoRuns({ args: ['--max-pages', '1'], first: threePages(FIRST), second: threePages(SECOND), answer: { findings: [] } });
    const [read] = await packedRoutes(join(runsDir, FIRST));
    const others = ['/a', '/b', '/c'].filter((route) => route !== read);
    expect(await review(cwd, [dir, '--skip-unchanged', '--max-pages', '1'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual([others[0]]);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as { leftOutRoutes: string[]; unchangedRoutes: Array<{ route: string }> };
    expect([pack.leftOutRoutes, pack.unchangedRoutes.map((r) => r.route)]).toEqual([[others[1]], [read]]);
  });

  it('does not count a page as read that the list of its own helper leaves out', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, args: ['--level', 'economy'], answer: { findings: [] }, helpers: { 'review/pages-answer-1.json': { reviewed: [{ route: '/about' }] } } });
    expect(await review(cwd, [dir, '--skip-unchanged', '--level', 'economy'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
  });

  it.each([[['--level', 'economy']], [[]]])('does not count a page as read that the list of its picture helper leaves out, with %j', async (args) => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, args, answer: { findings: [] }, helpers: { 'review/visual-answer-1.json': { reviewed: [{ route: '/about' }] } } });
    expect(await review(cwd, [dir, '--skip-unchanged', ...args])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
  });

  it('keeps no picture answer of a model that sees none for the next run', async () => {
    const { cwd, dir } = await twoRuns({ helpers: { 'review/visual-answer-1.json': { reviewer: { model: 'text only' } } } });
    expect((await review(cwd, [dir])).stderr).not.toContain('answered already');
    // the control: the same runs with a reader that saw them
    const seen = await twoRuns();
    expect((await review(seen.cwd, [seen.dir])).stderr).toContain('answered already');
  });

  it('does not count a page as read whose pictures a model read that sees none', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, helpers: { 'review/visual-answer-1.json': { reviewer: { model: 'text only' } } } });
    const r = await review(cwd, [dir, '--skip-unchanged']);
    expect(r).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
  });

  // at the economy level the pages are read from their texts: only a reader of pictures has to have seen them
  it('takes the pages of an economy review as read, whichever answer file came first', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, args: ['--level', 'economy'], first: crawl(FIRST), isPagesFirst: true, helpers: { 'review/pages-answer-1.json': { reviewer: { model: 'text only' } } } });
    expect(await review(cwd, [dir, '--skip-unchanged', '--level', 'economy'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about']);
  });

  it('cannot be used with --fresh, which has every picture read again', async () => {
    const p = await project();
    expect(await review(p.cwd, [p.dir, '--skip-unchanged', '--fresh'])).toMatchObject({ code: 2, stderr: 'error: --skip-unchanged cannot be used with --fresh: it leaves out pages that --fresh has read again\n' });
  });

  // what a small model did not see is no reason for the thorough level to look away
  it('counts an economy review for an economy pack only', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, args: ['--level', 'economy'] });
    expect(await review(cwd, [dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
    expect(await review(cwd, [dir, '--skip-unchanged', '--level', 'economy'])).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/about']);
  });

  it('keeps every page of a pack that would be empty, and says why there is nothing to do', async () => {
    const { cwd, dir } = await twoRuns();
    const r = await review(cwd, [dir, '--skip-unchanged']);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: nothing to review: all 2 pages are as an earlier review read them; leave --skip-unchanged out to have them read again\n');
  });

  it.each([['--ingest', 'a.json'], ['--judge-only'], ['--not-run', 'declined']])('cannot be used with %s', async (...beside) => {
    const p = await project();
    expect(await review(p.cwd, [p.dir, '--skip-unchanged', ...beside])).toMatchObject({ code: 2, stderr: `error: --skip-unchanged cannot be used with ${beside[0]}\n` });
  });
});

describe('review without the flag', () => {
  it('reads every page, and offers to leave out those that did not change', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout });
    const r = await review(cwd, [dir]);
    expect(await packedRoutes(dir)).toEqual(['/about', '/pricing']);
    expect(r.stderr).toContain('1 of these pages is as an earlier review read it: /pricing; --skip-unchanged leaves it out and keeps what was reported on it\n');
  });

  it('offers nothing with --fresh, which has every page read again', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout });
    expect((await review(cwd, [dir, '--fresh'])).stderr).not.toContain('--skip-unchanged');
  });

  it('speaks only of the pages that --tag chose', async () => {
    const { cwd, dir } = await twoRuns({ first: crawl(FIRST, {}, { mode: 'run' }), second: crawl(SECOND, {}, { mode: 'run' }) });
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100' }));
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(cwd, 'smokejumper', 'specs', 'specs.yaml'), 'pricing:\n  route: /pricing\n  purpose: Shows the prices\n  tags: [shop]\nabout:\n  route: /about\n  purpose: Says who we are\n');
    const r = await review(cwd, [dir, '--tag', 'shop']);
    expect(r).toMatchObject({ code: 0 });
    expect(await packedRoutes(dir)).toEqual(['/pricing']);
    expect(r.stderr).toContain('the one page of this pack is as an earlier review read it: there is nothing new to read\n');
  });

  it('counts what it left out among the routes it says it packed', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout });
    const f = fakeIo(cwd);
    expect(await runCli(['review', dir, '--skip-unchanged'], f.io)).toBe(0);
    expect(f.stderr()).toContain('packed 1 of 2 routes, ');
  });

  it('says that there is nothing new to read when no page changed', async () => {
    const { cwd, dir } = await twoRuns();
    expect((await review(cwd, [dir])).stderr).toContain('all 2 pages of this pack are as an earlier review read them: there is nothing new to read\n');
  });

  it('does not say so when --max-pages left out pages, and says how to read them', async () => {
    const { cwd, dir } = await twoRuns({ args: ['--max-pages', '2'], first: threePages(FIRST), second: threePages(SECOND), answer: { findings: [] } });
    const { stderr } = await review(cwd, [dir, '--max-pages', '2']);
    expect(stderr).not.toContain('nothing new to read');
    expect(stderr).toContain('all 2 pages of this pack are as an earlier review read them, and 1 more page, left out by --max-pages, was not read yet; --skip-unchanged packs such pages in their place\n');
  });

  it('speaks of one page as one', async () => {
    const { cwd, dir } = await twoRuns({ args: ['--max-pages', '1'], first: threePages(FIRST), second: threePages(SECOND), answer: { findings: [] } });
    expect((await review(cwd, [dir, '--max-pages', '1'])).stderr).toContain('the one page of this pack is as an earlier review read it, and 2 more pages, left out by --max-pages, were not read yet; --skip-unchanged packs such pages in their place\n');
  });

  it('promises no page to read when those behind --max-pages were read too', async () => {
    const { cwd, dir } = await twoRuns({ first: threePages(FIRST), second: threePages(SECOND), answer: { findings: [] } });
    expect((await review(cwd, [dir, '--max-pages', '2'])).stderr).toContain('all 2 pages of this pack are as an earlier review read them: there is nothing new to read\n');
  });

  it('offers nothing when all changed, and nothing with a page of a run that signed in for one that did not', async () => {
    const both = await twoRuns({ change: async (dir) => { await changeAbout(dir); await writeFile(join(dir, 'screenshots', 'pricing@375.png'), 'x'); } });
    expect((await review(both.cwd, [both.dir])).stderr).not.toContain('--skip-unchanged');
    const signed = await twoRuns({ first: crawl(FIRST, {}, { signedIn: true }) });
    expect((await review(signed.cwd, [signed.dir])).stderr).not.toContain('--skip-unchanged');
  });

  // a page with a new fault of the code checks looks the same and has to be fixed all the same: the gate does not hang on the review
  it('offers a page also when a code check found something new on it', async () => {
    const { cwd, dir } = await twoRuns({ change: changeAbout, second: crawl(SECOND, { findings: [gatingFinding()] }) });
    expect((await review(cwd, [dir])).stderr).toContain('1 of these pages is as an earlier review read it: /pricing;');
  });
});
