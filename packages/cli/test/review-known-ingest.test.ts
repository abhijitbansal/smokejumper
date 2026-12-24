import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { pg, project, report, review, TINY_PNG } from './review-shared';

// The ingest of a spec run keeps in sight what an earlier review reported and this one did not check again: `review.known`.

const FIRST = '20261201-080000-aaaa';
const SECOND = '20261204-080000-bbbb';
const THIRD = '20261206-090000-abcd';

const runOf = (id: string, mode: 'crawl' | 'run' = 'run'): Report => {
  const base = report([pg('/pricing', 1440)]);
  return { ...base, run: { ...base.run, id, mode } };
};

const finding = (title: string, severity = 'low') => ({ route: '/pricing', category: 'wording', severity, confidence: 'high', title, detail: 'd', evidence: 'e' });

interface Said {
  findings?: ReturnType<typeof finding>[];
  gone?: Array<{ route: string; title: string }>;
  /** more keys for `answer.json` */
  extra?: Record<string, unknown>;
}

async function folder(runsDir: string, rep: Report): Promise<string> {
  const dir = join(runsDir, rep.run.id);
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(rep));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const page of rep.pages) await writeFile(join(dir, page.screenshot as string), TINY_PNG);
  return dir;
}

const stored = async (dir: string): Promise<Report> => JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report;

/** Packs a run and attaches an answer to it, with a picture answer beside it when `picture` is given. */
async function attach(cwd: string, dir: string, said: Said, picture?: unknown) {
  expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
  return ingest(cwd, dir, said, picture);
}

async function ingest(cwd: string, dir: string, { findings = [], gone, extra = {} }: Said, picture?: unknown) {
  const answer = join(dir, 'review', 'answer.json');
  await writeFile(answer, JSON.stringify({ reviewer: {}, findings, ...(gone === undefined ? {} : { gone }), ...extra }));
  const args = [dir, '--ingest', answer];
  if (picture !== undefined) {
    const file = join(dir, 'review', 'visual-answer-1.json');
    await writeFile(file, JSON.stringify(picture));
    args.push('--ingest', file);
  }
  // not the shared helper: it takes the line of what was attached out of stderr, and these tests read it
  const f = fakeIo(cwd);
  const code = await runCli(['review', ...args], f.io);
  return { code, stderr: f.stderr() };
}

/** A crawl whose review reported `titles`, and a spec run of the same page to review. */
async function afterReview(titles: string[] = ['Pricing is misspelled']) {
  const p = await project(runOf(THIRD), THIRD);
  const first = await folder(p.runsDir, runOf(FIRST, 'crawl'));
  expect(await attach(p.cwd, first, { findings: titles.map((t) => finding(t, 'medium')) })).toMatchObject({ code: 0 });
  return p;
}

const entry = (title: string, more: object = {}) => ({ route: '/pricing', url: 'http://localhost:3100/pricing', category: 'wording', severity: 'medium', title, run: FIRST, ...more });

describe('review --ingest keeps what the pack listed as known', () => {
  it('in review.known, apart from the findings, and counts it', async () => {
    const { cwd, dir } = await afterReview(['Pricing is misspelled', 'The total is cut off']);
    const r = await attach(cwd, dir, { findings: [finding('A new fault')] });
    expect(r).toMatchObject({ code: 0 });
    expect(r.stderr).toContain('attached 1 finding (1 low); 2 reported by an earlier review, not checked again\n');
    const { review: saved } = await stored(dir);
    expect(saved?.findings.map((f) => f.title)).toEqual(['A new fault']);
    expect(saved?.known).toEqual([entry('Pricing is misspelled'), entry('The total is cut off')]);
  });

  it('shows them in report.html and counts them in summary.md of the run', async () => {
    const { cwd, dir } = await afterReview(['Pricing is misspelled', 'The total is cut off']);
    await writeFile(join(dir, 'summary.md'), '## smokejumper: PASS\n\n1 page.\n');
    expect(await attach(cwd, dir, { gone: [{ route: '/pricing', title: 'The total is cut off' }] })).toMatchObject({ code: 0 });
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    expect(html).toContain('<summary>Reported by an earlier review, not checked again here (1)</summary>');
    expect(html).toContain('<summary>No longer there, says the reviewer (1)</summary>');
    expect(await readFile(join(dir, 'summary.md'), 'utf8')).toContain('AI review (advisory): 1 route in the pack, 0 suggestions; 1 reported by an earlier review, not checked again; 1 no longer there, says the reviewer\n');
  });

  it('carries every one into the new report, also the ones pack.md only counts', async () => {
    const titles = Array.from({ length: 23 }, (_, i) => `Fault number ${i + 1}`);
    const { cwd, dir } = await afterReview(titles);
    expect(await attach(cwd, dir, {})).toMatchObject({ code: 0 });
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).not.toContain('Fault number 23');
    expect((await stored(dir)).review?.known?.map((k) => k.title)).toEqual(titles);
  });

  it('has no key when the pack listed nothing', async () => {
    const { cwd, dir } = await project(runOf(THIRD), THIRD);
    const r = await attach(cwd, dir, {});
    expect(r).toMatchObject({ code: 0 });
    expect(r.stderr).toContain('attached 0 findings\n');
    expect((await stored(dir)).review).not.toHaveProperty('known');
  });

  it('refuses an answer that writes the list itself', async () => {
    const { cwd, dir } = await afterReview();
    const r = await attach(cwd, dir, { extra: { known: [entry('Made up')] } });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('known');
    expect((await stored(dir)).review).toBeUndefined();
  });

  it('leaves out one that the answer reports again', async () => {
    const { cwd, dir } = await afterReview(['Pricing is misspelled', 'The total is cut off']);
    expect(await attach(cwd, dir, { findings: [finding('pricing is  misspelled')] })).toMatchObject({ code: 0 });
    expect((await stored(dir)).review?.known).toEqual([entry('The total is cut off')]);
  });

  it('leaves one of another category, though the title is the same', async () => {
    const { cwd, dir } = await afterReview();
    expect(await attach(cwd, dir, { findings: [{ ...finding('Pricing is misspelled', 'medium'), category: 'content' }] })).toMatchObject({ code: 0 });
    expect((await stored(dir)).review?.known).toEqual([entry('Pricing is misspelled')]);
  });

  it('keeps the higher severity on the one reported again, and says so', async () => {
    const { cwd, dir } = await afterReview();
    const r = await attach(cwd, dir, { findings: [finding('Pricing is misspelled', 'low')] });
    expect(r).toMatchObject({ code: 0 });
    expect(r.stderr).toContain(`raised "Pricing is misspelled" (/pricing) to severity medium: the review of \`${FIRST}\` reported it so\n`);
    const { review: saved } = await stored(dir);
    expect(saved?.findings.map((f) => f.severity)).toEqual(['medium']);
    expect(saved).not.toHaveProperty('known');
  });

  it('names one that another page had, and leaves the finding and the list as they are', async () => {
    const two = (id: string, mode: 'crawl' | 'run'): Report => ({ ...runOf(id, mode), pages: [...runOf(id, mode).pages, pg('/about', 1440)] });
    const p = await project(two(THIRD, 'run'), THIRD);
    const first = await folder(p.runsDir, two(FIRST, 'crawl'));
    const said = { ...finding('The footer logo has no text', 'medium'), category: 'ux' };
    expect(await attach(p.cwd, first, { findings: [said] })).toMatchObject({ code: 0 });

    const r = await attach(p.cwd, p.dir, { findings: [{ ...said, route: '/about', severity: 'low' }] });

    expect(r.stderr).toContain(`"The footer logo has no text" (/about): the review of \`${FIRST}\` reported this title on /pricing\n`);
    expect(r.stderr).toContain('attached 1 finding (1 low); 1 reported by an earlier review, not checked again\n');
    const { review: saved } = await stored(p.dir);
    expect(saved?.findings.map((f) => f.severity)).toEqual(['low']);
    expect(saved?.known?.map((k) => k.route)).toEqual(['/pricing']);
  });

  it('warns how many known findings are too long to keep', async () => {
    const { cwd, dir } = await afterReview();
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    const file = join(dir, 'review', 'pack.json');
    const pack = JSON.parse(await readFile(file, 'utf8')) as { routes: Array<{ route: string; known: { findings: object[] } }> };
    const first = pack.routes[0]!;
    pack.routes.push({ ...first, route: `/${'r'.repeat(600)}` });
    first.known.findings.push({ ...first.known.findings[0], title: 'x'.repeat(121) });
    await writeFile(file, JSON.stringify(pack));
    const r = await ingest(cwd, dir, {});
    expect(r).toMatchObject({ code: 0 });
    // the pushed route shares the findings of the first: the long title of each, and the good one of the long route
    expect(r.stderr).toContain('warning: 3 known findings of the pack are too long to keep and are not in this report (a title over 120 characters, a run over 200, a route over 500 or an address over 2000)\n');
    expect((await stored(dir)).review?.known?.map((k) => k.title)).toEqual(['Pricing is misspelled']);
  });

  it('takes no entry of a pack.json that is not in the shape a pack writes', async () => {
    const { cwd, dir } = await afterReview();
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    const file = join(dir, 'review', 'pack.json');
    const pack = JSON.parse(await readFile(file, 'utf8')) as { routes: Array<{ known: { findings: unknown[] } }> };
    const good = pack.routes[0]?.known.findings[0] as object;
    (pack.routes[0]?.known.findings as unknown[]).push({ ...good, title: 'x'.repeat(5000) }, { ...good, severity: 'fatal', title: 'bad level' }, 'a string', { ...good, title: 'Kept too', gone: true });
    await writeFile(file, JSON.stringify(pack));
    expect(await ingest(cwd, dir, {})).toMatchObject({ code: 0 });
    expect((await stored(dir)).review?.known).toEqual([entry('Pricing is misspelled'), entry('Kept too')]);
  });

  it('keeps it when a judge-only answer is attached later', async () => {
    const { cwd, dir } = await afterReview();
    expect(await attach(cwd, dir, {})).toMatchObject({ code: 0 });
    const file = join(dir, 'review', 'pack.json');
    await writeFile(file, JSON.stringify({ ...(JSON.parse(await readFile(file, 'utf8')) as object), judgeOnly: true, routes: [] }));
    expect(await ingest(cwd, dir, {})).toMatchObject({ code: 0 });
    expect((await stored(dir)).review?.known).toEqual([entry('Pricing is misspelled')]);
  });

  it('lists it again in the pack of the next run, with the run that reported it', async () => {
    const p = await project(runOf(THIRD), THIRD);
    const first = await folder(p.runsDir, runOf(FIRST, 'crawl'));
    expect(await attach(p.cwd, first, { findings: [finding('Stays', 'medium'), finding('Fixed since', 'medium')] })).toMatchObject({ code: 0 });
    const second = await folder(p.runsDir, runOf(SECOND));
    expect(await attach(p.cwd, second, { gone: [{ route: '/pricing', title: 'Fixed since' }] })).toMatchObject({ code: 0 });
    expect(await attach(p.cwd, p.dir, {})).toMatchObject({ code: 0 });
    expect((await stored(p.dir)).review?.known).toEqual([entry('Stays')]);
    const md = await readFile(join(p.dir, 'review', 'pack.md'), 'utf8');
    expect(md).toContain(`\`${FIRST}\``);
    expect(md).not.toContain('Fixed since');
  });
});

describe('a fault an earlier review reported on several pages', () => {
  const twoPages = (id: string, mode: 'crawl' | 'run' = 'run'): Report => {
    const base = report([pg('/pricing', 1440), pg('/about', 1440)]);
    return { ...base, run: { ...base.run, id, mode } };
  };

  it('is listed as known under every page it named', async () => {
    const { cwd, runsDir } = await project(twoPages(THIRD), THIRD);
    const first = await folder(runsDir, twoPages(FIRST, 'crawl'));
    const shared = { ...finding('The footer logo has no name', 'medium'), route: '/about', alsoOn: ['/pricing'] };
    expect(await attach(cwd, first, { findings: [shared] })).toMatchObject({ code: 0 });

    const dir = join(runsDir, THIRD);
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as { routes: Array<{ route: string; known?: { findings: Array<{ title: string }> } }> };
    expect(pack.routes.map((r) => [r.route, r.known?.findings.map((f) => f.title)])).toEqual(
      expect.arrayContaining([
        ['/pricing', ['The footer logo has no name']],
        ['/about', ['The footer logo has no name']],
      ]),
    );
  });
});

describe('an answer says that a known one is gone', () => {
  it('marks that one and counts it apart', async () => {
    const { cwd, dir } = await afterReview(['A `tick` in it', 'The total is cut off']);
    // the title as the pack printed it, without the code quotes
    const r = await attach(cwd, dir, { gone: [{ route: '/pricing', title: "A 'tick' in it" }] });
    expect(r).toMatchObject({ code: 0 });
    expect(r.stderr).toContain('attached 0 findings; 1 reported by an earlier review, not checked again; 1 no longer there, says the reviewer\n');
    expect((await stored(dir)).review?.known).toEqual([entry('A `tick` in it', { gone: true }), entry('The total is cut off')]);
  });

  it('also when a picture answer is attached with it', async () => {
    const { cwd, dir } = await afterReview();
    const r = await attach(cwd, dir, { gone: [{ route: '/pricing', title: 'Pricing is misspelled' }] }, { reviewer: {}, findings: [], answers: [] });
    expect(r).toMatchObject({ code: 0 });
    expect((await stored(dir)).review?.known).toEqual([entry('Pricing is misspelled', { gone: true })]);
  });

  it.each([
    ['another title', { route: '/pricing', title: 'No such fault' }],
    ['another route', { route: '/about', title: 'Pricing is misspelled' }],
  ])('is refused for %s', async (_what, gone) => {
    const { cwd, dir } = await afterReview();
    const r = await attach(cwd, dir, { gone: [gone] });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`gone[0]: the pack lists no known finding "${gone.title}" on ${gone.route}`);
    expect((await stored(dir)).review).toBeUndefined();
  });
});
