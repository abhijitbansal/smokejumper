import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { knownOfPack, MAX_KNOWN_ENTRIES } from '../src/commands/review-known';
import { runCli } from '../src/program';
import { withoutEstimate } from './attached-line';
import { fakeIo } from './fake-io';
import { pg, project, report, review, TINY_PNG } from './review-shared';
import { packFiles } from './pack-files';

// What an earlier review reported on the page a journey ended on is listed under its picture, so it is not filed again.

const FIRST = '20261201-080000-aaaa';
const SECOND = '20261204-080000-bbbb';
const THIRD = '20261206-090000-abcd';
const DONE = 'http://localhost:3100/done';
const TITLE = 'The receipt has no total';

/** A crawl that visits `/cart` and `/done`. */
const crawl = (): Report => {
  const base = report([pg('/cart', 1440), pg('/done', 1440)]);
  return { ...base, run: { ...base.run, id: FIRST, mode: 'crawl' } };
};

const flowsPass = (route: string, endedOn = DONE): PageResult => pg(route, 1440, { kind: 'flows', specId: route.slice(1), screenshot: `screenshots/${route.slice(1)}@1440-flows.png`, snapshot: undefined, endedOn });

/** A spec run of `routes`, each with a journey that ends on `/done`, and of `more` pages with none. */
const specRun = (id: string, routes: string[] = ['/cart'], more: string[] = []): Report => {
  const base = report([...routes, ...more].map((route) => pg(route, 1440)).concat(routes.map((route) => flowsPass(route))));
  const flows = routes.map((route) => ({ specId: route.slice(1), route, flowId: 'order', viewport: 1440, status: 'passed' as const, attempts: 1, steps: [], modelCalls: 0, durationMs: 1 }));
  return { ...base, run: { ...base.run, id, mode: 'run' }, flows, judgments: [], judgeInputs: [], warnings: [] };
};

const finding = (route: string, title: string) => ({ route, category: 'wording', severity: 'medium', confidence: 'high', title, detail: 'd', evidence: 'e' });

async function folder(runsDir: string, rep: Report): Promise<string> {
  const dir = join(runsDir, rep.run.id);
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(rep));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const page of rep.pages) await writeFile(join(dir, page.screenshot as string), TINY_PNG);
  return dir;
}

async function ingest(cwd: string, dir: string, rest: Record<string, unknown> = {}) {
  const answer = join(dir, 'review', 'answer.json');
  await writeFile(answer, JSON.stringify({ reviewer: {}, findings: [], ...rest }));
  return review(cwd, [dir, '--ingest', answer]);
}

async function attach(cwd: string, dir: string, rest: Record<string, unknown> = {}) {
  expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
  return ingest(cwd, dir, rest);
}

/** A crawl whose review reported a fault on `/done`, and a later spec run `next` to review. */
async function afterCrawl(next: Report = specRun(THIRD)) {
  const p = await project(next, next.run.id);
  const first = await folder(p.runsDir, crawl());
  expect(await attach(p.cwd, first, { findings: [finding('/done', TITLE)] })).toMatchObject({ code: 0 });
  return p;
}

type Listed = { findings: Array<{ title: string; run: string }> };
type Packed = { routes: Array<{ route: string; known?: Listed; journeys?: Array<{ page?: { url: string; route: string; inPack?: true; listedUnder?: string; known?: Listed } }> }> };

const packJson = async (dir: string): Promise<Packed> => JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as Packed;
const packMd = (dir: string): Promise<string> => packFiles(dir);
const knownOf = async (dir: string) => (JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report).review?.known;
const entry = (more: object = {}) => ({ route: '/done', url: DONE, category: 'wording', severity: 'medium', title: TITLE, run: FIRST, ...more });
/** The lines of `pack.md` under the picture of the journeys of `/cart`. */
const underPicture = (md: string): string[] => {
  const lines = md.split('\n');
  const from = lines.findIndex((line) => line.startsWith('- ') && line.includes('cart@1440-flows.png'));
  return lines.slice(from + 1, lines.findIndex((line, i) => i > from && line.startsWith('- ')));
};

describe('a journey that ends on a page an earlier review reported on', () => {
  it('lists what was reported under the picture, with the route to name it by', async () => {
    const { cwd, dir } = await afterCrawl();
    const packed = fakeIo(cwd);
    expect(await runCli(['review', dir], packed.io)).toBe(0);
    expect(withoutEstimate(packed.stderr())).toBe('packed 1 route, 1 picture job, 1 page job, 1 reader, 1 known finding\n');
    const md = await packMd(dir);
    expect(underPicture(md)).toEqual([
      `  - It shows another page than this one, \`${DONE}\`: file what you see there under this route, and name that page in the \`detail\`.`,
      '  - What is listed here as already reported on that page has the route `/done`: name it so in `gone` and in `leaveOut`.',
      `  - Already reported by the review of an earlier run, \`${FIRST}\` (do not report these again; the report of this run lists them as not checked again):`,
      `    - wording: \`${TITLE}\``,
    ]);
    // the pack says how to answer about them, as for those of its routes
    expect(md).toContain('- `gone` (optional)');
  });

  it('keeps them in the report, apart from the findings', async () => {
    const { cwd, dir } = await afterCrawl();
    expect(await attach(cwd, dir)).toMatchObject({ code: 0 });
    expect(await knownOf(dir)).toEqual([entry()]);
  });

  it('accepts a finding left out as a repeat of one of them', async () => {
    const { cwd, dir } = await afterCrawl();
    const r = await attach(cwd, dir, { findings: [finding('/cart', 'No total after the order')], leaveOut: [{ finding: 'answer.json#0', kind: 'repeat', of: { route: '/done', title: TITLE } }] });
    expect(r.code).toBe(0);
    expect(await knownOf(dir)).toEqual([entry()]);
    expect((JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report).review?.findings).toEqual([]);
  });

  it('accepts one of them in `gone`, and no later run brings it back', async () => {
    const { cwd, dir, runsDir } = await afterCrawl();
    const second = await folder(runsDir, specRun(SECOND));
    expect(await attach(cwd, second, { gone: [{ route: '/done', title: TITLE }] })).toMatchObject({ code: 0 });
    expect(await knownOf(second)).toEqual([entry({ gone: true })]);
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    expect(await packMd(dir)).not.toContain(TITLE);
  });

  it('lists them again in the next run, whose earlier review saw the page only in a picture', async () => {
    const { cwd, dir, runsDir } = await afterCrawl();
    const second = await folder(runsDir, specRun(SECOND));
    expect(await attach(cwd, second)).toMatchObject({ code: 0 });
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    expect((await packJson(dir)).routes[0]?.journeys?.[0]?.page?.known?.findings).toEqual([{ category: 'wording', severity: 'medium', title: TITLE, run: FIRST }]);
  });

  it('lists them once when the page is a route of the pack, and says which', async () => {
    const { cwd, dir } = await afterCrawl(specRun(THIRD, ['/cart'], ['/done']));
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    const md = await packMd(dir);
    expect(underPicture(md)).toEqual([expect.stringContaining(`It shows \`${DONE}\`, the page of the route \`/done\` of this pack`)]);
    expect(md.split(`\`${TITLE}\``)).toHaveLength(2);
    expect((await packJson(dir)).routes.map((r) => [r.route, r.known?.findings.length])).toEqual([['/cart', undefined], ['/done', 1]]);
  });

  it('reads them from a pack.json behind those of the route, and no more than a pack holds', () => {
    const found = (n: number, title: string) => ({ findings: Array.from({ length: n }, (_, i) => ({ category: 'wording', severity: 'low', title: `${title} ${i}`, run: FIRST })) });
    const route = { route: '/cart', url: 'http://localhost:3100/cart', known: found(MAX_KNOWN_ENTRIES - 1, 'route'), journeys: [{ page: { route: '/done', url: DONE, known: found(3, 'ended') } }] };
    const { known, tooLong } = knownOfPack([route, { journeys: 'none' }, { journeys: [null, { page: null }] }]);
    expect([known.length, known.at(-1)?.route, known.at(-1)?.title, tooLong]).toEqual([MAX_KNOWN_ENTRIES, '/done', 'ended 0', 0]);
  });

  it('lists them under the first picture of that page, and names it under the others', async () => {
    const { cwd, dir } = await afterCrawl(specRun(THIRD, ['/basket', '/cart']));
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    expect((await packMd(dir)).split(`\`${TITLE}\``)).toHaveLength(2);
    expect(underPicture(await packMd(dir))).toEqual([
      expect.stringContaining('It shows another page than this one'),
      '  - What an earlier review reported on that page is listed under `/basket`, by the route `/done`: do not report it again here.',
    ]);
  });

  it('lists only what the route that is sent on to that page does not list already', async () => {
    const sentOn = (rep: Report): Report => ({ ...rep, pages: rep.pages.map((p) => (p.route === '/old' ? { ...p, redirect: { to: '/done', expected: false } } : p)) });
    const p = await project(sentOn(specRun(THIRD, ['/cart'], ['/old'])), THIRD);
    const seen = (id: string, route: string, titles: string[]) => folder(p.runsDir, { ...crawl(), run: { ...crawl().run, id }, pages: [pg(route, 1440)] }).then((dir) => attach(p.cwd, dir, { findings: titles.map((title) => finding(route, title)) }));
    expect(await seen(FIRST, '/done', [TITLE, 'The date is wrong'])).toMatchObject({ code: 0 });
    expect(await seen(SECOND, '/old', [TITLE])).toMatchObject({ code: 0 });
    expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
    const { routes } = await packJson(p.dir);
    expect(routes.map((r) => [r.route, r.known?.findings.map((f) => f.title), r.journeys?.[0]?.page?.known?.findings.map((f) => f.title)])).toEqual([
      ['/cart', undefined, ['The date is wrong']],
      ['/old', [TITLE], undefined],
    ]);
  });

  it('names a page by one route, however its address is written', async () => {
    const next = specRun(THIRD, ['/basket', '/cart']);
    const { cwd, dir } = await afterCrawl({ ...next, pages: next.pages.map((p) => (p.kind === 'flows' && p.route === '/cart' ? { ...p, endedOn: `${DONE}/` } : p)) });
    expect(await attach(cwd, dir, { gone: [{ route: '/done', title: TITLE }] })).toMatchObject({ code: 0 });
    expect(underPicture(await packMd(dir)).at(-1)).toContain('is listed under `/basket`, by the route `/done`');
  });

  it('lists nothing for a second page of a route of the pack: `gone` could not tell the two apart', async () => {
    const item = (id: number, more: Partial<PageResult> = {}): PageResult => pg('/item', 1440, { url: `http://localhost:3100/item?id=${id}`, ...more });
    const seen = (id: string, page: PageResult): Report => ({ ...crawl(), run: { ...crawl().run, id }, pages: [page] });
    const next = specRun(THIRD, []);
    const ends = { ...flowsPass('/item', 'http://localhost:3100/item?id=2'), url: 'http://localhost:3100/item?id=1' };
    const flows = [{ specId: 'item', route: '/item', flowId: 'order', viewport: 1440, status: 'passed' as const, attempts: 1, steps: [], modelCalls: 0, durationMs: 1 }];
    const p = await project({ ...next, pages: [item(1), ends], flows }, THIRD);
    for (const [id, page] of [[FIRST, item(1)], [SECOND, item(2)]] as const) {
      expect(await attach(p.cwd, await folder(p.runsDir, seen(id, page)), { findings: [finding('/item', TITLE)] })).toMatchObject({ code: 0 });
    }
    expect(await attach(p.cwd, p.dir, { gone: [{ route: '/item', title: TITLE }] })).toMatchObject({ code: 0 });
    expect((await knownOf(p.dir))?.map((k) => [k.route, k.url, k.gone])).toEqual([['/item', 'http://localhost:3100/item?id=1', true]]);
    // the fault of the other page is not lost: a later run that opens it lists it again
    const later = await folder(p.runsDir, { ...next, run: { ...next.run, id: '20261208-080000-cccc' }, pages: [item(2)], flows: [] });
    expect(await review(p.cwd, [later])).toMatchObject({ code: 0 });
    expect((await packJson(later)).routes[0]?.known?.findings).toEqual([{ category: 'wording', severity: 'medium', title: TITLE, run: SECOND }]);
  });

  it('lists again what the review before filed anew on a page that was not in its pack', async () => {
    const p = await project(specRun(THIRD), THIRD);
    const first = await folder(p.runsDir, crawl());
    expect(await attach(p.cwd, first, { findings: [finding('/done', TITLE), finding('/done', 'The date is wrong')] })).toMatchObject({ code: 0 });
    const cut = await folder(p.runsDir, specRun(SECOND, ['/cart'], ['/done']));
    expect(await review(p.cwd, [cut, '--max-pages', '1'])).toMatchObject({ code: 0 });
    expect((await packJson(cut)).routes.map((r) => r.route)).toEqual(['/cart']);
    expect(await ingest(p.cwd, cut, { findings: [finding('/done', TITLE)] })).toMatchObject({ code: 0 });
    expect((await knownOf(cut))?.map((k) => k.title)).toEqual(['The date is wrong']);
    expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
    expect((await packJson(p.dir)).routes[0]?.journeys?.[0]?.page?.known?.findings.map((f) => [f.title, f.run])).toEqual([[TITLE, SECOND], ['The date is wrong', FIRST]]);
  });

  it('tells a picture job of another page what is known there', async () => {
    const { cwd, dir } = await afterCrawl();
    expect(await review(cwd, [dir])).toMatchObject({ code: 0 });
    expect(await readFile(join(dir, 'review', 'visual-1.md'), 'utf8')).toContain(`An earlier review also reported these on other pages. Leave one out when your page has it in its header, footer, menu, a notice or another part that the pages share:\n- \`${TITLE}\``);
  });
});

describe('a page that --skip-unchanged leaves out', () => {
  const texts = async (dir: string, rep: Report) => {
    for (const page of rep.pages) if (page.snapshot !== undefined) await writeFile(join(dir, page.snapshot), `- heading "${page.route}"\n`);
  };

  /** The third run, with `/other` changed and `/cart` left out, after the reviews of `before`. */
  const leftOut = async (before: Array<{ rep: Report; title?: string; level?: string }>, next: Report) => {
    const p = await project(next, THIRD);
    for (const { rep, title, level = 'thorough' } of before) {
      const dir = await folder(p.runsDir, rep);
      await texts(dir, rep);
      expect(await review(p.cwd, [dir, '--level', level])).toMatchObject({ code: 0 });
      const packed = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as Record<'visualJobs' | 'pageJobs', Array<{ answer: string }> | undefined>;
      const jobs = [...(packed.pageJobs ?? []), ...(packed.visualJobs ?? [])].map((job) => join(dir, job.answer));
      for (const file of jobs) await writeFile(file, JSON.stringify({ reviewer: {}, findings: [] }));
      await writeFile(join(dir, 'review', 'answer.json'), JSON.stringify({ reviewer: {}, findings: title === undefined ? [] : [finding(rep.pages[0]?.route as string, title)] }));
      expect(await review(p.cwd, [dir, ...[...jobs, join(dir, 'review', 'answer.json')].flatMap((file) => ['--ingest', file])])).toMatchObject({ code: 0 });
    }
    await texts(p.dir, next);
    await writeFile(join(p.dir, 'snapshots', 'other@1440.yml'), '- heading "New"\n');
    expect(await review(p.cwd, [p.dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect((await packJson(p.dir)).routes.map((r) => r.route)).toEqual(['/other']);
    return p;
  };
  const visit = (id: string, url: string): Report => ({ ...crawl(), run: { ...crawl().run, id }, pages: [pg(new URL(url).pathname, 1440, { url })] });

  it('loses nothing known of a page on which its journey and one of the pack both ended', async () => {
    const next = specRun(THIRD, ['/cart', '/other']);
    const { cwd, dir } = await leftOut([
      { rep: visit(FIRST, DONE), title: 'A thorough finding' },
      { rep: { ...next, run: { ...next.run, id: '20261203-080000-aaaa' } } },
      { rep: visit(SECOND, DONE), title: 'An economy finding', level: 'economy' },
    ], next);
    expect(await ingest(cwd, dir)).toMatchObject({ code: 0 });
    expect((await knownOf(dir))?.map((k) => k.title)).toEqual(['An economy finding', 'A thorough finding']);
  });

  it('is not said to be mended by an answer that means another page of the same route', async () => {
    const [one, two] = ['http://localhost:3100/item?id=1', 'http://localhost:3100/item?id=2'];
    const base = specRun(THIRD, ['/cart', '/other']);
    const next = { ...base, pages: base.pages.map((page) => (page.kind === 'flows' ? { ...page, endedOn: page.route === '/cart' ? one : two } : page)) } as Report;
    const { cwd, dir } = await leftOut([
      { rep: visit(FIRST, one as string), title: TITLE },
      { rep: visit('20261202-080000-aaaa', two as string), title: TITLE },
      { rep: { ...next, run: { ...next.run, id: SECOND } } },
    ], next);
    expect(await ingest(cwd, dir, { gone: [{ route: '/item', title: TITLE }] })).toMatchObject({ code: 0 });
    expect((await knownOf(dir))?.map((k) => [k.url, k.gone])).toEqual([[two, true]]);
  });

  it('keeps in the report what is known of the page its journey ended on', async () => {
    const [before, now] = [specRun(SECOND, ['/cart'], ['/other']), specRun(THIRD, ['/cart'], ['/other'])];
    const p = await afterCrawl(now);
    const second = await folder(p.runsDir, before);
    await texts(second, before);
    expect(await review(p.cwd, [second])).toMatchObject({ code: 0 });
    const looked = join(second, 'review', 'visual-answer-1.json');
    await writeFile(looked, JSON.stringify({ reviewer: {}, findings: [] }));
    const [read, own] = [join(second, 'review', 'pages-answer-1.json'), join(second, 'review', 'answer.json')];
    for (const file of [read, own]) await writeFile(file, JSON.stringify({ reviewer: {}, findings: [] }));
    expect(await review(p.cwd, [second, '--ingest', own, '--ingest', read, '--ingest', looked])).toMatchObject({ code: 0 });

    await texts(p.dir, now);
    await writeFile(join(p.dir, 'snapshots', 'other@1440.yml'), '- heading "New"\n');
    expect(await review(p.cwd, [p.dir, '--skip-unchanged'])).toMatchObject({ code: 0 });
    expect((await packJson(p.dir)).routes.map((r) => r.route)).toEqual(['/other']);
    expect(await ingest(p.cwd, p.dir)).toMatchObject({ code: 0 });
    expect(await knownOf(p.dir)).toEqual([entry()]);
  });
});
