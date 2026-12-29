import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { knownOfPack, MAX_KNOWN_ENTRIES } from '../src/commands/review-known';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { pg, project, report, review, TINY_PNG } from './review-shared';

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

const flowsPass = (route: string): PageResult => pg(route, 1440, { kind: 'flows', specId: route.slice(1), screenshot: `screenshots/${route.slice(1)}@1440-flows.png`, snapshot: undefined, endedOn: DONE });

/** A spec run of `routes`, each with a journey that ends on `/done`, and of `more` pages with none. */
const specRun = (id: string, routes: string[] = ['/cart'], more: string[] = []): Report => {
  const base = report([...routes, ...more].map((route) => pg(route, 1440)).concat(routes.map(flowsPass)));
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
const packMd = (dir: string): Promise<string> => readFile(join(dir, 'review', 'pack.md'), 'utf8');
const knownOf = async (dir: string) => (JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report).review?.known;
const entry = (more: object = {}) => ({ route: '/done', url: DONE, category: 'wording', severity: 'medium', title: TITLE, run: FIRST, ...more });
/** The lines of `pack.md` under the picture of the journeys of `/cart`. */
const underPicture = (md: string): string[] => {
  const lines = md.split('\n');
  const from = lines.findIndex((line) => line.includes('cart@1440-flows.png'));
  return lines.slice(from + 1, lines.findIndex((line, i) => i > from && line.startsWith('- ')));
};

describe('a journey that ends on a page an earlier review reported on', () => {
  it('lists what was reported under the picture, with the route to name it by', async () => {
    const { cwd, dir } = await afterCrawl();
    const packed = fakeIo(cwd);
    expect(await runCli(['review', dir], packed.io)).toBe(0);
    expect(packed.stderr()).toBe('packed 1 route, 1 picture job, 1 known finding\n');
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
});
