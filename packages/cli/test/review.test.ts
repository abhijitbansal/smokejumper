import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reviewAnswerJsonSchema, type Finding, type PageResult, type Report } from '@smokejumper/core';
import { runCli } from '../src/program';
import { makeTempDir } from '../../../test/helpers/tmp';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

const RUN_ID = '20261206-090000-abcd';
/** A 1x1 transparent PNG: the pack only names screenshot files, but a run directory holds real ones. */
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

function pg(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  const slug = route === '/' ? 'index' : route.slice(1).replace(/\//g, '_');
  return {
    route,
    url: `http://localhost:3100${route}`,
    viewport,
    kind: 'page',
    status: 200,
    durationMs: 100,
    metrics: {},
    screenshot: `screenshots/${slug}@${viewport}.png`,
    snapshot: `snapshots/${slug}@${viewport}.yml`,
    ...over,
  };
}

const gatingFinding = (): Finding => ({ ...(richReport().findings[1] as Finding), route: '/pricing', url: 'http://localhost:3100/pricing', message: 'Text is clipped horizontally' });

function report(pages: PageResult[], findings: Finding[] = []): Report {
  return { ...richReport(), run: { ...richReport().run, id: RUN_ID }, pages, findings };
}

const TWO_ROUTES = (): Report => report([pg('/pricing', 375), pg('/pricing', 1440), pg('/about', 375), pg('/about', 1440)], [gatingFinding()]);

/** A project folder with one run directory in `.smokejumper/runs`, built from a report and tiny PNG files; no browser. */
async function project(rep: Report = TWO_ROUTES(), dirName = RUN_ID) {
  const cwd = await makeTempDir('sj-review-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const dir = join(runsDir, dirName);
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(rep));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const p of rep.pages) {
    if (p.screenshot) await writeFile(join(dir, p.screenshot), TINY_PNG);
    if (p.snapshot) await writeFile(join(dir, p.snapshot), `- heading "${p.route}"\n`);
  }
  await writeFile(join(runsDir, 'latest.txt'), `${dirName}\n`);
  return { cwd, dir, runsDir };
}

async function review(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['review', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

describe('review writes the pack', () => {
  it('writes the three files, prints the path of pack.md and exits 0', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir]);
    expect(r).toMatchObject({ code: 0, stderr: '', stdout: `${join(dir, 'review', 'pack.md')}\n` });
    expect((await readdir(join(dir, 'review'))).sort()).toEqual(['findings.schema.json', 'pack.json', 'pack.md']);
  });

  it('puts the absolute screenshot paths, the checklist headings and the ingest command in pack.md', async () => {
    const { cwd, dir } = await project();
    await review(cwd, [dir]);
    const md = await readFile(join(dir, 'review', 'pack.md'), 'utf8');
    expect(md).toContain(join(dir, 'screenshots', 'pricing@375.png'));
    expect(md).toContain(join(dir, 'screenshots', 'pricing@1440.png'));
    expect(md).toContain(join(dir, 'snapshots', 'pricing@1440.yml'));
    for (const heading of ['### wording', '### visual', '### layout', '### ux', '### content', '### consistency', '### accessibility']) expect(md).toContain(heading);
    expect(md).toContain(`smokejumper review "${dir}" --ingest "${join(dir, 'review', 'answer.json')}"`);
    expect(md).toContain('[high] overflow: Text is clipped horizontally');
    expect(md).toContain(join(dir, 'review', 'findings.schema.json'));
  });

  it('writes pack.json with the routes in route order and the answer location', async () => {
    const { cwd, dir } = await project();
    await review(cwd, [dir]);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack).toMatchObject({
      schemaVersion: 1,
      runDir: dir,
      run: { id: RUN_ID, mode: 'run', baseURL: 'http://localhost:3100' },
      widths: [375, 1440],
      notReviewable: [],
      omittedRoutes: 0,
      answerPath: join(dir, 'review', 'answer.json'),
      ingestCommand: `smokejumper review "${dir}" --ingest "${join(dir, 'review', 'answer.json')}"`,
    });
    expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/about', '/pricing']);
    expect(pack.routes[1]).toEqual({
      route: '/pricing',
      url: 'http://localhost:3100/pricing',
      screenshots: { '375': 'screenshots/pricing@375.png', '1440': 'screenshots/pricing@1440.png' },
      snapshot: 'snapshots/pricing@1440.yml',
      codeFindings: [{ severity: 'high', source: 'overflow', message: 'Text is clipped horizontally' }],
    });
  });

  it('writes findings.schema.json as the JSON Schema of the answer', async () => {
    const { cwd, dir } = await project();
    await review(cwd, [dir]);
    expect(await readFile(join(dir, 'review', 'findings.schema.json'), 'utf8')).toBe(JSON.stringify(reviewAnswerJsonSchema(), null, 2));
  });

  it('is idempotent: a second run writes the same bytes', async () => {
    const { cwd, dir } = await project();
    await review(cwd, [dir]);
    const first = await Promise.all(['pack.md', 'pack.json', 'findings.schema.json'].map((f) => readFile(join(dir, 'review', f), 'utf8')));
    await review(cwd, [dir]);
    expect(await Promise.all(['pack.md', 'pack.json', 'findings.schema.json'].map((f) => readFile(join(dir, 'review', f), 'utf8')))).toEqual(first);
  });

  it('works in a folder whose name has spaces and non-ASCII characters', async () => {
    const { cwd, dir } = await project(TWO_ROUTES(), 'run é 1');
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).toContain(`review "${dir}" --ingest`);
  });
});

describe('review finds the run', () => {
  it('reads latest when no run is given', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, []);
    expect(r).toMatchObject({ code: 0, stdout: `${join(dir, 'review', 'pack.md')}\n` });
  });

  it('reads a run by its id', async () => {
    const { cwd, dir } = await project();
    expect((await review(cwd, [RUN_ID])).stdout).toBe(`${join(dir, 'review', 'pack.md')}\n`);
  });

  it('reads a run directory given relative to --cwd', async () => {
    const { cwd, dir } = await project();
    const f = fakeIo(cwd);
    const code = await runCli(['review', `./.smokejumper/runs/${RUN_ID}`], f.io);
    expect(code).toBe(0);
    expect(f.stdout()).toBe(`${join(dir, 'review', 'pack.md')}\n`);
  });

  it('exits 2 and names the runs folder when there are no runs', async () => {
    const cwd = await makeTempDir('sj-review-');
    const r = await review(cwd, []);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(`no runs found in ${join(cwd, '.smokejumper', 'runs')}`);
  });

  it('exits 2 and lists the recent runs for an id that is not one', async () => {
    const { cwd } = await project();
    const r = await review(cwd, ['20250101-000000-zzzz']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('unknown run "20250101-000000-zzzz"');
    expect(r.stderr).toContain(RUN_ID);
  });

  it('exits 2 for a directory that holds no report.json', async () => {
    const cwd = await makeTempDir('sj-review-');
    await mkdir(join(cwd, 'empty'));
    const r = await review(cwd, [join(cwd, 'empty')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`no report.json in ${join(cwd, 'empty')}`);
  });

  it('exits 2 for a report.json that is not a report', async () => {
    const { cwd, dir } = await project();
    await writeFile(join(dir, 'report.json'), '{"schemaVersion":1}');
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/^error: .*report\.json does not match the report schema/);
  });

  it('exits 2 for a report.json that is not JSON', async () => {
    const { cwd, dir } = await project();
    await writeFile(join(dir, 'report.json'), '{ nope');
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('is not valid JSON');
  });
});

describe('review of a run with pages that never loaded', () => {
  it('exits 2 and writes nothing when no page has a screenshot', async () => {
    const { cwd, dir } = await project(report([pg('/a', 375, { screenshot: undefined, snapshot: undefined, status: null })]));
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('no page with a screenshot to review');
    expect(r.stderr).toContain('/a: no screenshot (page did not load)');
    expect((await readdir(dir)).sort()).toEqual(['report.html', 'report.json', 'screenshots', 'snapshots']);
  });

  it('lists a page that never loaded as not reviewable and reviews the rest, exit 0', async () => {
    const { cwd, dir } = await project(report([pg('/ok', 375), pg('/gone', 375, { screenshot: undefined, snapshot: undefined, status: null })]));
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack.routes.map((x: { route: string }) => x.route)).toEqual(['/ok']);
    expect(pack.notReviewable).toEqual([{ route: '/gone', reason: 'no screenshot (page did not load)' }]);
    const md = await readFile(join(dir, 'review', 'pack.md'), 'utf8');
    expect(md).toContain('/gone: no screenshot (page did not load)');
    expect(md).not.toContain('screenshots/gone');
  });
});

describe('review flags', () => {
  it('--max-pages 1 keeps one route and says how many were left out', async () => {
    const { cwd, dir } = await project();
    expect((await review(cwd, [dir, '--max-pages', '1'])).code).toBe(0);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack.routes.map((x: { route: string }) => x.route)).toEqual(['/about']);
    expect(pack.omittedRoutes).toBe(1);
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).toContain('1 more route was left out');
  });

  it.each([['0'], ['-1'], ['abc'], ['2.5'], ['1001'], ['']])('--max-pages %j exits 2 and names the accepted range', async (value) => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--max-pages', value]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--max-pages must be a whole number from 1 to 1000');
    expect(await readdir(dir)).not.toContain('review');
  });

  it('--widths 1440 reviews that width only', async () => {
    const { cwd, dir } = await project();
    expect((await review(cwd, [dir, '--widths', '1440'])).code).toBe(0);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack.widths).toEqual([1440]);
    expect(pack.routes[0].screenshots).toEqual({ '1440': 'screenshots/about@1440.png' });
  });

  it.each([['abc'], ['100'], ['5000'], ['375,'], ['']])('--widths %j exits 2 and names the accepted values', async (value) => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--widths', value]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--widths must be comma-separated integers from 200 to 4000');
  });

  it('--widths with a width the run does not have exits 2 and lists the widths it has', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--widths', '768']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('the run has no page at 768');
    expect(r.stderr).toContain('375, 1440');
  });

  it('an unknown flag exits 2 and lists the accepted ones', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--max-page', '3']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("unknown option '--max-page'");
    expect(r.stderr).toMatch(/accepted options for review: .*--max-pages <n>.*--widths <w,w>.*--cwd <dir>/);
    expect(await readdir(dir)).not.toContain('review');
  });

  it('--quiet still prints the path of pack.md', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--quiet']);
    expect(r).toMatchObject({ code: 0, stdout: `${join(dir, 'review', 'pack.md')}\n` });
  });
});
