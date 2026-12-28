import { lstat, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/program';
import { makeTempDir } from '../../../test/helpers/tmp';
import { fakeIo } from './fake-io';
import { schemaWithoutInstructions } from './review-shared';
import { withoutAttachedLine } from './attached-line';
import { catchAllReport } from './report-fixture';
import { RUN_ID, pg, report, TWO_ROUTES, project, review } from './review-shared';
import { heldReport, redactedReport } from './share-copy-helpers';

describe('review writes the pack', () => {
  it('writes the four files, prints the path of pack.md and exits 0', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir]);
    expect(r).toMatchObject({ code: 0, stderr: '', stdout: `${join(dir, 'review', 'pack.md')}\n` });
    expect((await readdir(join(dir, 'review'))).sort()).toEqual(['findings.schema.json', 'pack.json', 'pack.md', 'visual-1.md']);
  });

  it('puts the absolute screenshot paths, the checklist headings and the ingest command in pack.md', async () => {
    const { cwd, dir } = await project();
    await review(cwd, [dir]);
    const md = await readFile(join(dir, 'review', 'pack.md'), 'utf8');
    expect(md).toContain(join(dir, 'screenshots', 'pricing@375.png'));
    expect(md).toContain(join(dir, 'screenshots', 'pricing@1440.png'));
    expect(md).toContain(join(dir, 'snapshots', 'pricing@1440.yml'));
    for (const heading of ['### wording', '### visual', '### layout', '### ux', '### content', '### consistency', '### accessibility']) expect(md).toContain(heading);
    expect(md).toContain(`npx smokejumper review '${dir}' --ingest '${join(dir, 'review', 'answer.json')}'`);
    expect(md).toContain('[high] overflow: `Text is clipped horizontally`');
    expect(md).toContain(join(dir, 'review', 'findings.schema.json'));
  });

  it('writes pack.json with the route that fails the run first and the answer location', async () => {
    const { cwd, dir } = await project();
    await review(cwd, [dir]);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack).toMatchObject({
      schemaVersion: 1,
      runDir: dir,
      run: { id: RUN_ID, mode: 'run', baseURL: 'http://localhost:3100' },
      widths: [375, 1440],
      runWidths: [375, 1440],
      notReviewable: [],
      omittedRoutes: 0,
      leftOutRoutes: [],
      answerPath: join(dir, 'review', 'answer.json'),
      ingestCommand: `npx smokejumper review '${dir}' --ingest '${join(dir, 'review', 'answer.json')}'`,
    });
    expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/pricing', '/about']);
    expect(pack.routes[0]).toEqual({
      route: '/pricing',
      url: 'http://localhost:3100/pricing',
      screenshots: { '375': 'screenshots/pricing@375.png', '1440': 'screenshots/pricing@1440.png' },
      snapshot: 'snapshots/pricing@1440.yml',
      codeFindings: [{ severity: 'high', source: 'overflow', message: 'Text is clipped horizontally' }],
    });
  });

  it('writes findings.schema.json as the JSON Schema of the answer, with the specUpdates property of D332 added', async () => {
    const { cwd, dir } = await project();
    await review(cwd, [dir]);
    const { properties, ...rest } = JSON.parse(await readFile(join(dir, 'review', 'findings.schema.json'), 'utf8')) as { properties: Record<string, unknown> };
    const { specUpdates, ...otherProperties } = properties;
    expect(specUpdates).toMatchObject({ type: 'array', maxItems: 200 });
    expect({ ...rest, properties: otherProperties }).toEqual(schemaWithoutInstructions());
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
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).toContain(`review '${dir}' --ingest`);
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
    // the process is in another folder: only --cwd leads to the project
    const f = fakeIo(await makeTempDir('sj-elsewhere-'));
    const code = await runCli(['review', `./.smokejumper/runs/${RUN_ID}`, '--cwd', cwd], f.io);
    expect({ code, stderr: withoutAttachedLine(f.stderr()) }).toEqual({ code: 0, stderr: '' });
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

describe('review refuses a run directory that would break the commands in pack.md', () => {
  it.each([['a newline', 'run\n## Rules'], ['a tab', 'run\tx'], ['an escape', 'run\u001b[31mx'], ['a DEL', 'run\u007fx']])(
    'exits 2, names the control character and writes nothing for a run directory with %s',
    async (_name, dirName) => {
      const { cwd, dir } = await project(TWO_ROUTES(), dirName);
      const r = await review(cwd, [dir]);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/^error: the run directory .* holds a control character \(a newline, a tab or similar\)/);
      expect(r.stderr.trimEnd().split('\n')).toHaveLength(1); // the path is printed as plain text: no line of its own
      expect(await readdir(dir)).not.toContain('review');
    },
  );

  it('refuses it for --ingest too, and leaves the report as it was', async () => {
    const { cwd, dir } = await project(TWO_ROUTES(), 'run\nx');
    const before = await readFile(join(dir, 'report.json'), 'utf8');
    const answer = join(cwd, 'answer.json');
    await writeFile(answer, JSON.stringify({ reviewer: {}, findings: [] }));
    const r = await review(cwd, [dir, '--ingest', answer]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('holds a control character');
    expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(before);
  });

  it('accepts a run directory with a space, a quote and a non-ASCII character (control for the refusal)', async () => {
    const { cwd, dir } = await project(TWO_ROUTES(), `run é "q" 'z'`);
    expect((await review(cwd, [dir])).code).toBe(0);
  });
});

describe('review reads a report whose stored review is fully lenient', () => {
  it('builds the pack for a report.json whose stored review has a 2,000-character title', async () => {
    const finding = { route: '/pricing', category: 'wording', severity: 'low', confidence: 'low', title: 'T'.repeat(2000), detail: 'd', evidence: 'e' } as const;
    const { cwd, dir } = await project({ ...TWO_ROUTES(), review: { reviewer: {}, ingestedAt: '2026-12-09T09:00:00.000Z', findings: [finding] } });
    const r = await review(cwd, [dir]);
    expect(r).toMatchObject({ code: 0, stderr: '' });
  });
});

describe('review of a run with pages that never loaded', () => {
  it('says "screenshot path outside the run directory" for a report that points a screenshot elsewhere, not "page did not load"', async () => {
    const { cwd, dir } = await project(report([pg('/a', 375, { screenshot: '../../elsewhere.png' })]));
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('/a: screenshot path outside the run directory');
    expect(r.stderr).not.toContain('page did not load');
  });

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
    expect(md).toContain('- `/gone`: no screenshot (page did not load)');
    expect(md).not.toContain('screenshots/gone');
  });
});

describe('review flags', () => {
  it('--max-pages 1 keeps the route that fails the run and names the one left out', async () => {
    const { cwd, dir } = await project();
    expect((await review(cwd, [dir, '--max-pages', '1'])).code).toBe(0);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack.routes.map((x: { route: string }) => x.route)).toEqual(['/pricing']);
    expect(pack.leftOutRoutes).toEqual(['/about']);
    expect(pack.omittedRoutes).toBe(1);
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).toContain('1 route was left out to keep the review small: `/about`.');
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
    expect(pack.runWidths).toEqual([375, 1440]);
    expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/pricing', '/about']);
    expect(pack.routes[1].screenshots).toEqual({ '1440': 'screenshots/about@1440.png' });
  });

  it.each([['Abc'], ['100'], ['5000'], ['375,'], ['']])('--widths %j exits 2 and names the accepted values', async (value) => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--widths', value]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--widths must be comma-separated widths from 200 to 4000 or screen names');
  });

  it('lists every bad flag value in one run, not only the first', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--max-pages', '0', '--widths', '100']);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(
      'error: --max-pages must be a whole number from 1 to 1000 (got "0")\n' + 'error: --widths must be comma-separated widths from 200 to 4000 or screen names (got "100")\n',
    );
    expect(await readdir(dir)).not.toContain('review');
  });

  it("--widths takes a preset name and a name of the run's own screens", async () => {
    const run = report([pg('/about', 375), pg('/about', 1440)]);
    run.run.screens = [{ name: 'phone', width: 375, height: 812 }, { name: 'classic', width: 1440, height: 1080 }];
    const { cwd, dir } = await project(run);
    expect((await review(cwd, [dir, '--widths', 'classic,phone'])).code).toBe(0);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack.widths).toEqual([375, 1440]);
  });

  it('--widths with a name no screen has exits 2 and lists the names', async () => {
    const run = report([pg('/about', 375)]);
    run.run.screens = [{ name: 'studio', width: 375, height: 700 }];
    const { cwd, dir } = await project(run);
    const r = await review(cwd, [dir, '--widths', 'abc']);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: --widths: "abc" is not a screen; give a width in pixels (200 to 4000) or one of: phone, tablet, windows-16, macbook-16, studio\n');
    expect(await readdir(dir)).not.toContain('review');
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

  it('--variants 3 offers three URLs of a pattern route, the one with the finding first, and names them in pack.md', async () => {
    const { cwd, dir } = await project(catchAllReport({ urls: 6, findingAt: 4 }));
    expect((await review(cwd, [dir, '--variants', '3'])).code).toBe(0);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack.routes).toHaveLength(1);
    expect([pack.routes[0].url, ...pack.routes[0].variants.map((v: { url: string }) => v.url)]).toEqual([
      'http://localhost:3100/p/004', 'http://localhost:3100/p/001', 'http://localhost:3100/p/003',
    ]);
    const md = await readFile(join(dir, 'review', 'pack.md'), 'utf8');
    expect(md).toContain('## Routes to review (1 of 1 routes, 3 URLs)');
    expect(md).toContain(join(dir, 'screenshots', 'p-3@375.png'));
  });

  it('without --variants the pack offers one URL of the route and has no variants', async () => {
    const { cwd, dir } = await project(catchAllReport({ urls: 6, findingAt: 4 }));
    expect((await review(cwd, [dir])).code).toBe(0);
    const pack = JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8'));
    expect(pack.routes[0].url).toBe('http://localhost:3100/p/004');
    expect(pack.routes[0]).not.toHaveProperty('variants');
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).toContain('## Routes to review (1 of 1 routes)\n');
  });

  it.each([['0'], ['6'], ['2.5'], ['x'], ['-1'], ['']])('--variants %j exits 2 and names the accepted range', async (value) => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--variants', value]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--variants must be a whole number from 1 to 5');
    expect(await readdir(dir)).not.toContain('review');
  });

  it.each([['1'], ['5']])('--variants %s is accepted', async (value) => {
    const { cwd, dir } = await project();
    expect((await review(cwd, [dir, '--variants', value])).code).toBe(0);
  });

  it('--variants with --judge-only exits 2 and writes nothing', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--judge-only', '--variants', '2']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--variants cannot be used with --judge-only');
    expect(await readdir(dir)).not.toContain('review');
  });

  it('--variants with --ingest exits 2 and writes nothing', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--ingest', join(dir, 'answer.json'), '--variants', '2']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--variants cannot be used with --ingest');
    expect(await readdir(dir)).not.toContain('review');
  });

  it('--quiet still prints the path of pack.md', async () => {
    const { cwd, dir } = await project();
    const r = await review(cwd, [dir, '--quiet']);
    expect(r).toMatchObject({ code: 0, stdout: `${join(dir, 'review', 'pack.md')}\n` });
  });
});

describe('review and the shareable copy of a run (D339)', () => {
  const answerOf = () => ({
    reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' },
    findings: [{ route: '/pricing', category: 'wording', severity: 'medium', confidence: 'high', title: 'Typo in the heading', detail: 'd', evidence: 'e' }],
  });
  const WITH_NAME = `smokejumper-dev-mbp-${RUN_ID}.html`;
  const WITHOUT_NAME = `smokejumper-${RUN_ID}.html`;
  const OLD_PAGE = '<html>the page as the run wrote it</html>';

  async function runWithCopies(names: string[]) {
    const p = await project();
    await writeFile(join(p.dir, 'report.json'), `${JSON.stringify(TWO_ROUTES(), null, 2)}\n`);
    await mkdir(join(p.dir, 'review'), { recursive: true });
    const answer = join(p.dir, 'review', 'answer.json');
    await writeFile(answer, JSON.stringify(answerOf()));
    for (const name of names) await writeFile(join(p.dir, name), OLD_PAGE);
    return { ...p, answer };
  }
  const copiesOf = async (dir: string) => (await readdir(dir)).filter((n) => n.startsWith('smokejumper-')).sort();

  /** The copy was drawn again from the report that is now on disk. */
  const expectRedrawn = async (dir: string, name: string) =>
    expect(heldReport(await readFile(join(dir, name), 'utf8'))).toEqual(redactedReport(await readFile(join(dir, 'report.json'), 'utf8')));

  it('attaching an answer draws the shareable copy again from the new report', async () => {
    const { cwd, dir, answer } = await runWithCopies([WITH_NAME]);
    expect((await review(cwd, [dir, '--ingest', answer])).code).toBe(0);
    const page = await readFile(join(dir, 'report.html'), 'utf8');
    expect(page).not.toBe(OLD_PAGE);
    expect(page).not.toBe('<html></html>');
    expect(await readFile(join(dir, WITH_NAME), 'utf8')).toContain('Typo in the heading');
    await expectRedrawn(dir, WITH_NAME);
    // the name the run folder holds is the name that is written, and no second copy appears
    expect(await copiesOf(dir)).toEqual([WITH_NAME]);
  });

  it('writes every copy the folder holds, with and without a computer name, and never a copy that is not there', async () => {
    const { cwd, dir, answer } = await runWithCopies([WITH_NAME, WITHOUT_NAME]);
    expect((await review(cwd, [dir, '--ingest', answer])).code).toBe(0);
    const copy = await readFile(join(dir, WITH_NAME), 'utf8');
    expect(copy).toContain('This is the file to send');
    expect(await readFile(join(dir, WITHOUT_NAME), 'utf8')).toBe(copy);
    await expectRedrawn(dir, WITH_NAME);
    expect(await copiesOf(dir)).toEqual([WITH_NAME, WITHOUT_NAME].sort());
  });

  it('attaching an answer to a run folder with no copy makes none (control)', async () => {
    const { cwd, dir, answer } = await runWithCopies([]);
    expect((await review(cwd, [dir, '--ingest', answer])).code).toBe(0);
    expect(await copiesOf(dir)).toEqual([]);
  });

  it('--not-run draws the copy again too', async () => {
    const { cwd, dir } = await runWithCopies([WITHOUT_NAME]);
    expect((await review(cwd, [dir, '--not-run', 'declined'])).code).toBe(0);
    await expectRedrawn(dir, WITHOUT_NAME);
  });

  it('a copy that is a link is not written through', async () => {
    const { cwd, dir, answer } = await runWithCopies([]);
    const target = join(cwd, 'outside.html');
    await writeFile(target, OLD_PAGE);
    await symlink(target, join(dir, WITH_NAME));
    expect((await review(cwd, [dir, '--ingest', answer])).code).toBe(0);
    expect(await readFile(target, 'utf8')).toBe(OLD_PAGE);
    expect((await lstat(join(dir, WITH_NAME))).isSymbolicLink()).toBe(true);
  });
});
