import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { runCli } from '../src/program';
import { makeTempDir } from '../../../test/helpers/tmp';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';
import { withoutAttachedLine } from './attached-line';
import { configYaml } from './helpers';

// The invariants of a run that no model judged (D236): the review pack section, `review --judge-only` and the ingest of
// verdicts. Split from review.test.ts, which covers the pack of routes, and review-ingest.test.ts, which covers the ingest of findings.

const RUN_ID = '20261206-090000-abcd';
/** A config that does not parse, and what the loader says of it: a key written twice is a YAML error. */
const NOT_YAML = 'baseURL: http://127.0.0.1:1\nbaseURL: http://127.0.0.1:2\n';
const NOT_YAML_PROBLEM = 'line 2, column 1: the same key is written twice; keep one';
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

function report(pages: PageResult[]): Report {
  return { ...richReport(), run: { ...richReport().run, id: RUN_ID }, pages, findings: [] };
}

const TWO_ROUTES = (): Report => report([pg('/pricing', 375), pg('/pricing', 1440), pg('/about', 375), pg('/about', 1440)]);

/** A project folder with one run directory in `.smokejumper/runs`, built from a report and tiny PNG files; no browser. */
async function project(rep: Report = TWO_ROUTES()) {
  const cwd = await makeTempDir('sj-review-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const dir = join(runsDir, RUN_ID);
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(rep));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const p of rep.pages) {
    if (p.screenshot) await writeFile(join(dir, p.screenshot), TINY_PNG);
    if (p.snapshot) await writeFile(join(dir, p.snapshot), `- heading "${p.route}"\n`);
  }
  await writeFile(join(runsDir, 'latest.txt'), `${RUN_ID}\n`);
  return { cwd, dir, runsDir };
}

async function review(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['review', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: withoutAttachedLine(f.stderr()), printed: f.stderr() };
}

describe('review with invariants to judge (D236)', () => {
  const INVARIANTS = ['The price is shown in dollars', 'The plan cards line up'];
  const specText = (invariants: string[]) => `---\nroute: /pricing\npurpose: The pricing page works\nstatus: approved\ninvariants:\n${invariants.map((i) => `  - ${JSON.stringify(i)}`).join('\n')}\n---\nNotes for the judge.\n`;
  const judgeInput = (): NonNullable<Report['judgeInputs']>[number] => ({
    specId: 'pricing',
    route: '/pricing',
    url: 'http://localhost:3100/pricing',
    viewport: 1440,
    screenshot: 'screenshots/pricing-judge.png',
    snapshot: 'snapshots/pricing-judge.yml',
    reason: 'no model',
  });
  const GOOD_FINDING = { route: '/pricing', category: 'wording', severity: 'low', confidence: 'low', title: 'A typo', detail: 'd', evidence: 'e' };
  const verdicts = (n: number, over: Record<string, unknown> = {}) =>
    Array.from({ length: n }, (_v, index) => ({ specId: 'pricing', index, verdict: index === 0 ? 'pass' : 'fail', reason: `Reason ${index}`, ...over }));
  const answerWith = (judgments: unknown[], findings: unknown[] = []) => ({ reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, findings, judgments });

  /** A project with a run whose report lists one spec to judge, the spec file and a config; the run directory as `run` writes it. */
  async function judgeProject(rep: Report = { ...TWO_ROUTES(), judgeInputs: [judgeInput()] }) {
    const p = await project(rep);
    await writeFile(join(p.dir, 'screenshots', 'pricing-judge.png'), TINY_PNG);
    await writeFile(join(p.dir, 'snapshots', 'pricing-judge.yml'), '- heading "Pricing"\n');
    const original = `${JSON.stringify(rep, null, 2)}\n`;
    await writeFile(join(p.dir, 'report.json'), original);
    await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' }));
    await mkdir(join(p.cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(p.cwd, 'smokejumper', 'specs', 'pricing.md'), specText(INVARIANTS));
    return { ...p, original };
  }
  const writeAnswer = async (dir: string, answer: unknown, name = 'answer.json') => {
    await mkdir(join(dir, 'review'), { recursive: true });
    const file = join(dir, 'review', name);
    await writeFile(file, JSON.stringify(answer));
    return file;
  };
  const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));

  it('a judge screenshot that is a link to a file outside the run is not named: the spec is not judgeable, with a warning', async () => {
    const { cwd, dir } = await judgeProject();
    const outside = join(await makeTempDir('sj-review-outside-'), 'precious.png');
    await writeFile(outside, TINY_PNG);
    await rm(join(dir, 'screenshots', 'pricing-judge.png'));
    await symlink(outside, join(dir, 'screenshots', 'pricing-judge.png'));
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('warning: spec pricing: screenshots/pricing-judge.png: resolves outside the run folder and is left out of the pack\n');
    const pack = await readJson(join(dir, 'review', 'pack.json'));
    expect(pack.invariants).toEqual([]);
    expect(pack.notJudgeable).toEqual([{ specId: 'pricing', route: '/pricing', reason: 'screenshot path outside the run directory' }]);
    expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).not.toContain('pricing-judge.png');
  });

  describe('the full pack', () => {
    it('adds the invariants section and the pack.json keys when the run has judgeInputs', async () => {
      const { cwd, dir } = await judgeProject();
      expect((await review(cwd, [dir])).code).toBe(0);
      const pack = await readJson(join(dir, 'review', 'pack.json'));
      expect(pack.judgeOnly).toBe(false);
      expect(pack.configPath).toBe(join(cwd, 'smokejumper.config.yaml'));
      expect(pack.notJudgeable).toEqual([]);
      expect(pack.invariants).toEqual([
        {
          specId: 'pricing',
          route: '/pricing',
          url: 'http://localhost:3100/pricing',
          purpose: 'The pricing page works',
          invariants: INVARIANTS,
          notes: 'Notes for the judge.',
          screenshot: join(dir, 'screenshots', 'pricing-judge.png'),
          snapshot: join(dir, 'snapshots', 'pricing-judge.yml'),
        },
      ]);
      expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/about', '/pricing']);
      const md = await readFile(join(dir, 'review', 'pack.md'), 'utf8');
      expect(md).toContain('## Invariants to judge');
      expect(md).toContain('0. `The price is shown in dollars`');
      expect(md).toContain('1. `The plan cards line up`');
    });

    it('builds the pack and warns on stderr when there is no config, with no invariants section', async () => {
      const { cwd, dir } = await judgeProject();
      await rm(join(cwd, 'smokejumper.config.yaml'));
      const r = await review(cwd, [dir]);
      expect(r.code).toBe(0);
      expect(r.stderr).toBe(`warning: invariants not judged: no smokejumper.config.yaml found in ${cwd}\n`);
      const pack = await readJson(join(dir, 'review', 'pack.json'));
      expect(pack.invariants).toEqual([]);
      expect(pack.notJudgeable).toEqual([]);
      expect(pack.configPath).toBeNull();
      expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).toContain('no invariants to judge: the config could not be loaded');
    });

    it('builds the pack and warns on stderr when the config is not valid YAML', async () => {
      const { cwd, dir } = await judgeProject();
      await writeFile(join(cwd, 'smokejumper.config.yaml'), NOT_YAML);
      const r = await review(cwd, [dir]);
      expect(r.code).toBe(0);
      expect(r.stderr).toBe(`warning: invariants not judged: ${join(cwd, 'smokejumper.config.yaml')}: ${NOT_YAML_PROBLEM}\n`);
      expect((await readJson(join(dir, 'review', 'pack.json'))).invariants).toEqual([]);
    });

    it('redacts user info in a config error before it prints the warning', async () => {
      const { cwd, dir } = await judgeProject();
      // a refused value of a setting that holds no secret is quoted by the config error
      await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'https://ci:hunter2@internal.example/x' }));
      const r = await review(cwd, [dir]);
      expect(r.code).toBe(0);
      expect(r.stderr).toMatch(/^warning: invariants not judged: .*https:\/\/REDACTED@internal\.example\/x/);
      expect(r.stderr).not.toContain('hunter2');
    });

    it('does not put the note in pack.json', async () => {
      const { cwd, dir } = await judgeProject(TWO_ROUTES());
      await review(cwd, [dir]);
      expect(Object.keys(await readJson(join(dir, 'review', 'pack.json'))).sort()).toEqual([
        'answerPath', 'configPath', 'ingestCommand', 'invariants', 'judgeOnly', 'leftOutRoutes', 'notJudgeable', 'notReviewable', 'omittedRoutes', 'project', 'refreshable', 'routes', 'run', 'runDir', 'runWidths', 'schemaVersion', 'visualJobs', 'widths',
      ]);
      expect(await readFile(join(dir, 'review', 'pack.md'), 'utf8')).toContain(
        'no invariants to judge: report.json lists no judgeInputs (a model judged them, judging was off, no spec had invariants to judge, a page was not captured, or the run was a crawl)',
      );
    });

    // the control for the two tests above: with judgeInputs there, a loadable config is read and its specs are used
    // (moved by D332: the pack loads the config to offer specs for refresh, so only --no-spec-refresh reads none)
    it('stays quiet and loads no config for a run without judgeInputs with --no-spec-refresh, even when the config is broken', async () => {
      const { cwd, dir } = await judgeProject(TWO_ROUTES());
      await writeFile(join(cwd, 'smokejumper.config.yaml'), NOT_YAML);
      const r = await review(cwd, [dir, '--no-spec-refresh']);
      expect(r).toMatchObject({ code: 0, stderr: '' });
    });

    it('builds the pack and warns that no spec is offered when the config of a run without judgeInputs is not valid YAML', async () => {
      const { cwd, dir } = await judgeProject(TWO_ROUTES());
      await writeFile(join(cwd, 'smokejumper.config.yaml'), NOT_YAML);
      const r = await review(cwd, [dir]);
      expect(r.code).toBe(0);
      expect(r.stderr).toBe(`warning: no spec offered for refresh: ${join(cwd, 'smokejumper.config.yaml')}: ${NOT_YAML_PROBLEM}\n`);
      expect((await readJson(join(dir, 'review', 'pack.json'))).refreshable).toEqual([]);
    });

    it('redacts a token that a spec holds, in pack.json and pack.md', async () => {
      const { cwd, dir } = await judgeProject();
      await writeFile(join(cwd, 'smokejumper', 'specs', 'pricing.md'), specText(['The link goes to /buy?token=sk9x']));
      expect((await review(cwd, [dir])).code).toBe(0);
      const pack = await readJson(join(dir, 'review', 'pack.json'));
      expect(pack.invariants[0].invariants).toEqual(['The link goes to /buy?token=REDACTED']);
      const md = await readFile(join(dir, 'review', 'pack.md'), 'utf8');
      expect(md).toContain('0. `The link goes to /buy?token=REDACTED`');
      expect(md).not.toContain('sk9x');
    });
  });

  describe('review --judge-only', () => {
    it('writes a pack with only the invariants section and prints pack.md', async () => {
      const { cwd, dir } = await judgeProject();
      const r = await review(cwd, [dir, '--judge-only']);
      expect(r).toMatchObject({ code: 0, stderr: '', stdout: `${join(dir, 'review', 'pack.md')}\n` });
      const pack = await readJson(join(dir, 'review', 'pack.json'));
      expect(pack.judgeOnly).toBe(true);
      expect(pack.routes).toEqual([]);
      expect(pack.invariants.map((e: { specId: string }) => e.specId)).toEqual(['pricing']);
      const md = await readFile(join(dir, 'review', 'pack.md'), 'utf8');
      expect(md).not.toMatch(/^## Routes/m);
      expect(md).not.toContain('## Checklist');
      expect(md).toContain('## Invariants to judge');
      expect(md).toContain(`smokejumper review '${dir}' --ingest '${join(dir, 'review', 'answer.json')}'`);
      expect((await readdir(join(dir, 'review'))).sort()).toEqual(['findings.schema.json', 'pack.json', 'pack.md']);
    });

    it('works for a run whose pages have no screenshot to review at all', async () => {
      const rep = { ...report([pg('/pricing', 375, { screenshot: undefined, snapshot: undefined, status: null })]), judgeInputs: [judgeInput()] };
      const { cwd, dir } = await judgeProject(rep);
      expect((await review(cwd, [dir, '--judge-only'])).code).toBe(0);
    });

    it('exits 2 with nothing to judge on a run without judgeInputs, and writes nothing', async () => {
      const { cwd, dir } = await judgeProject(TWO_ROUTES());
      const r = await review(cwd, [dir, '--judge-only']);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toBe(
        'error: nothing to judge: no invariants to judge: report.json lists no judgeInputs (a model judged them, judging was off, no spec had invariants to judge, a page was not captured, or the run was a crawl)\n',
      );
      expect(await readdir(dir)).not.toContain('review');
    });

    it('exits 2 with nothing to judge and the reason of every entry when none is judgeable', async () => {
      const { cwd, dir } = await judgeProject();
      await rm(join(cwd, 'smokejumper', 'specs', 'pricing.md'));
      const r = await review(cwd, [dir, '--judge-only']);
      expect(r.code).toBe(2);
      expect(r.stderr).toBe('error: nothing to judge:\n  pricing (/pricing): the spec file was not found\n');
      expect(await readdir(dir)).not.toContain('review');
    });

    it.each([['--max-pages', '3'], ['--widths', '375']])('%s exits 2 naming the combination, and writes nothing', async (flag, value) => {
      const { cwd, dir } = await judgeProject();
      const r = await review(cwd, [dir, '--judge-only', flag, value]);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(new RegExp(`^error: --judge-only cannot be combined with ${flag}: .*\\n$`));
      expect(await readdir(dir)).not.toContain('review');
    });

    it('--ingest exits 2 naming the combination, and changes nothing', async () => {
      const { cwd, dir, original } = await judgeProject();
      const r = await review(cwd, [dir, '--judge-only', '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))]);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/^error: --judge-only cannot be combined with --ingest: .*\n$/);
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(original);
    });

    it('names every refused flag, one line each', async () => {
      const { cwd, dir } = await judgeProject();
      const r = await review(cwd, [dir, '--judge-only', '--max-pages', '3', '--widths', '375']);
      expect(r.code).toBe(2);
      const lines = r.stderr.trimEnd().split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(/^error: --judge-only cannot be combined with --max-pages: /);
      expect(lines[1]).toMatch(/^error: --judge-only cannot be combined with --widths: /);
    });
  });

  describe('review --ingest with judgments', () => {
    const judged = async () => {
      const p = await judgeProject();
      await review(p.cwd, [p.dir]);
      return p;
    };

    it('writes review.judgments with route and invariant text, counts them in the summary, and leaves everything else of report.json as it was', async () => {
      const { cwd, dir, original } = await judged();
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2, { evidence: 'heading "Pricing"' }), [GOOD_FINDING]))]);
      expect(r).toMatchObject({ code: 0, stderr: '', stdout: `${join(dir, 'report.html')}\n` });
      const text = await readFile(join(dir, 'report.json'), 'utf8');
      const { review: attached, ...rest } = JSON.parse(text);
      const { review: _none, ...originalRest } = JSON.parse(original);
      // the run itself judged two invariants of another spec (a fail and an unsure); the two new verdicts add to them
      expect(originalRest.summary.judgments).toEqual({ pass: 0, fail: 1, unsure: 1, skipped: 0 });
      expect(rest).toEqual({ ...originalRest, summary: { ...originalRest.summary, judgments: { pass: 1, fail: 2, unsure: 1, skipped: 0 } } });
      expect(rest.summary.exitCode).toBe(1);
      expect(Object.keys(attached)).toEqual(['reviewer', 'ingestedAt', 'kind', 'findings', 'coverage', 'judgments']);
      expect(attached.judgments).toEqual([
        { specId: 'pricing', route: '/pricing', invariant: INVARIANTS[0], verdict: 'pass', reason: 'Reason 0', evidence: 'heading "Pricing"' },
        { specId: 'pricing', route: '/pricing', invariant: INVARIANTS[1], verdict: 'fail', reason: 'Reason 1', evidence: 'heading "Pricing"' },
      ]);
      expect(await readFile(join(dir, 'report.html'), 'utf8')).toContain(INVARIANTS[0]);
    });

    it('says how many findings and verdicts it attached, and after a judge-only pack the verdicts alone (D441)', async () => {
      const { cwd, dir } = await judged();
      const full = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2), [GOOD_FINDING]))]);
      expect(full.printed).toBe('attached 1 finding, 2 verdicts\n');
      await review(cwd, [dir, '--judge-only']);
      const again = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)), 'second.json')]);
      expect(again.printed).toBe('attached 2 verdicts\n');
    });

    it('says in the judge pack that the picture is of the page loaded again after its flows (D441)', async () => {
      const { dir } = await judged();
      const md = await readFile(join(dir, 'review', 'pack.md'), 'utf8');
      expect(md).toContain("They show the spec's page loaded again after its flows (a spec with no flows: as the run loaded it)");
      expect(md).not.toContain('at the end of the spec');
    });

    it('validates against pack.json after the spec file changed (it now has 3 invariants)', async () => {
      const { cwd, dir } = await judged();
      await writeFile(join(cwd, 'smokejumper', 'specs', 'pricing.md'), specText([...INVARIANTS, 'A third invariant, written after the pack']));
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))]);
      expect(r).toMatchObject({ code: 0, stderr: '' });
      expect((await readJson(join(dir, 'report.json'))).review.judgments).toHaveLength(2);
      // control: an answer for the 3 invariants of the changed spec names an index the pack does not have
      const wrong = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(3)), 'three.json')]);
      expect(wrong.code).toBe(2);
      expect(wrong.stderr).toContain('judgments[2].index: 2 is out of range (spec pricing has 2 invariants)');
    });

    it('exits 2 telling the agent to run review first when there are judgments and no pack.json', async () => {
      const { cwd, dir, original } = await judgeProject();
      const answer = await writeAnswer(dir, answerWith(verdicts(2)));
      const r = await review(cwd, [dir, '--ingest', answer]);
      expect(r.code).toBe(2);
      expect(r.stderr).toBe(`error: run "smokejumper review" for this run first: ${join(dir, 'review')} has no pack.json with the invariants to judge\n`);
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(original);
    });

    it('treats a pack.json that is not JSON like a missing one', async () => {
      const { cwd, dir } = await judgeProject();
      await mkdir(join(dir, 'review'), { recursive: true });
      await writeFile(join(dir, 'review', 'pack.json'), '{ nope');
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('run "smokejumper review" for this run first');
    });

    it('reports a judgments value that is not an array as the schema error, not as a missing pack.json', async () => {
      const { cwd, dir, original } = await judgeProject();
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { reviewer: {}, findings: [], judgments: 'x' })]);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/^error: .*answer\.json is not a valid review answer:\n {2}judgments: /);
      expect(r.stderr).not.toContain('run "smokejumper review" for this run first');
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(original);
    });

    it('exits 2 with the cause when pack.json cannot be read for a reason other than being missing', async () => {
      const { cwd, dir, original } = await judgeProject();
      // a directory where the file should be: the read is refused (it is not a regular file), which "run review first" does not cure
      await mkdir(join(dir, 'review', 'pack.json'), { recursive: true });
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))]);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/^error: cannot read .*pack\.json: it is not a regular file\n$/);
      expect(r.stderr).not.toContain('run "smokejumper review" for this run first');
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(original);
    });

    it('exits 2 with the cause for an unreadable pack.json also when the answer has no judgments', async () => {
      const { cwd, dir } = await judgeProject();
      await mkdir(join(dir, 'review', 'pack.json'), { recursive: true });
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { reviewer: {}, findings: [GOOD_FINDING] })]);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/^error: cannot read .*pack\.json: it is not a regular file\n$/);
    });

    it('accepts an answer with no judgments and no pack.json, as before D236', async () => {
      const { cwd, dir } = await judgeProject();
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { reviewer: {}, findings: [GOOD_FINDING] })]);
      expect(r).toMatchObject({ code: 0, stderr: '' });
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(Object.keys(stored)).toEqual(['reviewer', 'ingestedAt', 'kind', 'findings']);
    });

    it('lists the invariants with no verdict and writes nothing', async () => {
      const { cwd, dir } = await judged();
      const before = await readFile(join(dir, 'report.json'), 'utf8');
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(1)))]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('judgments: no verdict for spec pricing invariant 1');
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(before);
    });

    it('requires the verdicts when the answer has no judgments key at all but the pack has invariants', async () => {
      const { cwd, dir } = await judged();
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { reviewer: {}, findings: [] })]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('judgments: no verdict for spec pricing invariant 0');
    });

    it('stores a token in a verdict redacted', async () => {
      const { cwd, dir } = await judged();
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2, { reason: 'The link keeps ?token=sk9x', evidence: 'href /buy?token=sk9x' })))]);
      expect(r.code).toBe(0);
      const text = await readFile(join(dir, 'report.json'), 'utf8');
      expect(text).not.toContain('sk9x');
      expect((await readJson(join(dir, 'report.json'))).review.judgments[0].reason).toBe('The link keeps ?token=REDACTED');
    });

    it('asks a verdict for every invariant over all the answer files, and refuses a second one (D443)', async () => {
      const { cwd, dir } = await judged();
      const both = verdicts(2);
      const first = await writeAnswer(dir, answerWith([both[0]], [GOOD_FINDING]));
      const second = await writeAnswer(dir, { reviewer: {}, findings: [] }, 'visual-answer.json');
      const missing = await review(cwd, [dir, '--ingest', first, '--ingest', second]);
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain('judgments: no verdict for spec pricing invariant 1');
      const twice = await review(cwd, [dir, '--ingest', first, '--ingest', await writeAnswer(dir, answerWith(both), 'more.json')]);
      expect(twice.code).toBe(2);
      expect(twice.stderr).toContain('a second verdict for spec pricing invariant 0');
      const merged = await review(cwd, [dir, '--ingest', first, '--ingest', await writeAnswer(dir, answerWith([both[1]]), 'rest.json')]);
      expect(merged.printed).toBe('attached 1 finding, 2 verdicts\n');
    });

    it('a full-pack ingest replaces the whole review, judgments included', async () => {
      const { cwd, dir } = await judged();
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2), [GOOD_FINDING]))]);
      // a pack built without invariants (the spec is gone and the run listed no judgeInputs after all) replaces the review whole
      const rep = await readJson(join(dir, 'report.json'));
      await writeFile(join(dir, 'report.json'), JSON.stringify({ ...rep, judgeInputs: undefined }));
      await review(cwd, [dir]);
      const second = { ...GOOD_FINDING, title: 'Another typo' };
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, { reviewer: { model: 'other' }, findings: [second] }, 'two.json')])).code).toBe(0);
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(stored.findings.map((f: { title: string }) => f.title)).toEqual(['Another typo']);
      expect(stored.judgments).toBeUndefined();
      expect(stored.reviewer).toEqual({ model: 'other' });
      // the two verdicts of the replaced review are no longer counted: these are the run's own two
      expect((await readJson(join(dir, 'report.json'))).summary.judgments).toEqual({ pass: 0, fail: 1, unsure: 1, skipped: 0 });
    });
  });

  describe('a judge-only ingest', () => {
    it('keeps the review findings of an earlier full ingest and replaces the judgments', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir]);
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2), [GOOD_FINDING]))]);
      await review(cwd, [dir, '--judge-only']);
      const second = verdicts(2).map((v) => ({ ...v, verdict: 'unsure', reason: 'Second pass' }));
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(second), 'second.json')]);
      expect(r).toMatchObject({ code: 0, stderr: '' });
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(stored.findings).toEqual([GOOD_FINDING]);
      expect(stored.judgments.map((j: { verdict: string; reason: string }) => [j.verdict, j.reason])).toEqual([['unsure', 'Second pass'], ['unsure', 'Second pass']]);
    });

    it('writes findings: [] for a first judge-only ingest', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir, '--judge-only']);
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))])).code).toBe(0);
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(stored.findings).toEqual([]);
      expect(stored.judgments).toHaveLength(2);
    });

    // D314: the coverage and the kind are those of the review that looked at the pages; a judge-only pack looked at none
    it('keeps the findings, the coverage and the kind of an earlier full review (D314)', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir]);
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2), [GOOD_FINDING]))]);
      const before = (await readJson(join(dir, 'report.json'))).review;
      expect(before.coverage.offered.map((o: { route: string }) => o.route)).toEqual(['/about', '/pricing']);
      await review(cwd, [dir, '--judge-only']);
      const second = verdicts(2).map((v) => ({ ...v, verdict: 'unsure', reason: 'Second pass' }));
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(second), 'second.json')])).code).toBe(0);
      const after = (await readJson(join(dir, 'report.json'))).review;
      expect(after.findings).toEqual(before.findings);
      expect(after.coverage).toEqual(before.coverage);
      expect(after.kind).toBe('pages');
      expect(after.judgments.map((j: { reason: string }) => j.reason)).toEqual(['Second pass', 'Second pass']);
    });

    // D314 (4): `reviewer` and `ingestedAt` name the latest ingest, the agent that wrote the judgments; the kept findings and
    // coverage carry the earlier reviewer's own `reviewed` list and the kind says they came from pages, so the pair is documented, not hidden
    it('names the agent of the latest ingest as the reviewer, and keeps the earlier reviewed list under it (D314)', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir]);
      const full = { ...answerWith(verdicts(2), [GOOD_FINDING]), reviewed: [{ route: '/about' }] };
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, full)]);
      await review(cwd, [dir, '--judge-only']);
      const judge = { reviewer: { model: 'judge-model' }, findings: [], judgments: verdicts(2) };
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, judge, 'judge.json')])).code).toBe(0);
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(stored.reviewer).toEqual({ model: 'judge-model' });
      expect(stored.coverage.reviewed).toEqual([{ route: '/about' }]);
      expect(stored.kind).toBe('pages');
    });

    it('is kind judge-only with no coverage when there was no earlier review (D314)', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir, '--judge-only']);
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))])).code).toBe(0);
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(stored).toMatchObject({ kind: 'judge-only', findings: [] });
      expect(stored).not.toHaveProperty('coverage');
    });

    it('keeps a review stored before 0.3.0 as it was: its findings, no kind and no coverage (D314)', async () => {
      const { cwd, dir } = await judgeProject();
      const legacy = { reviewer: { model: 'old' }, ingestedAt: '2026-12-01T09:00:00.000Z', findings: [GOOD_FINDING] };
      await writeFile(join(dir, 'report.json'), JSON.stringify({ ...(await readJson(join(dir, 'report.json'))), review: legacy }));
      await review(cwd, [dir, '--judge-only']);
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))])).code).toBe(0);
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(stored.findings).toEqual([GOOD_FINDING]);
      expect(stored).not.toHaveProperty('kind');
      expect(stored).not.toHaveProperty('coverage');
    });

    it('a second judge-only ingest stays kind judge-only (D314)', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir, '--judge-only']);
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))]);
      await review(cwd, [dir, '--judge-only']);
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2, { reason: 'Again' })), 'again.json')]);
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(stored).toMatchObject({ kind: 'judge-only', findings: [] });
      expect(stored).not.toHaveProperty('coverage');
    });

    // D315: a judge-only review looked at no page, so a recorded "no page review" status still holds; a full ingest drops it
    it('keeps the reviewStatus a --not-run recorded, and a full ingest after it removes it (D315)', async () => {
      const { cwd, dir } = await judgeProject();
      expect((await review(cwd, [dir, '--not-run', 'declined'])).code).toBe(0);
      await review(cwd, [dir, '--judge-only']);
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))])).code).toBe(0);
      const kept = await readJson(join(dir, 'report.json'));
      expect(kept.reviewStatus).toMatchObject({ state: 'not-run', reason: 'declined' });
      expect(kept.review.kind).toBe('judge-only');
      await review(cwd, [dir]);
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2), [GOOD_FINDING]), 'full.json')])).code).toBe(0);
      const full = await readJson(join(dir, 'report.json'));
      expect(full).not.toHaveProperty('reviewStatus');
      expect(full.review.kind).toBe('pages');
    });

    it('rejects findings in the answer, since the pack has no routes, and writes nothing', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir, '--judge-only']);
      const before = await readFile(join(dir, 'report.json'), 'utf8');
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2), [GOOD_FINDING]))]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('findings: a judge-only pack has no routes to review; write "findings": []');
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(before);
    });

    // D348: a judge-only pack looked at no page, so it has no version to report and never touches run.app
    it('refuses an answer that names appVersion, exits 2 and leaves report.json byte for byte', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir, '--judge-only']);
      const before = await readFile(join(dir, 'report.json'), 'utf8');
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { ...answerWith(verdicts(2)), appVersion: '2.14.0' })]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('\n  appVersion: not accepted with a judge-only pack');
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(before);
    });

    it('does not print a secret-shaped appVersion that it refuses, and writes nothing', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir, '--judge-only']);
      const before = await readFile(join(dir, 'report.json'), 'utf8');
      const secret = 'AKIA' + 'IOSFODNN7EXAMPLE'; // built from parts (D283)
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { ...answerWith(verdicts(2)), appVersion: secret })]);
      // positive control: it is refused for the key, by the same line as any other version
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('\n  appVersion: not accepted with a judge-only pack');
      expect(`${r.stdout}${r.stderr}`).not.toContain(secret);
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(before);
    });

    it('keeps an ai run.app as it was when the answer has none', async () => {
      const base = { ...TWO_ROUTES(), judgeInputs: [judgeInput()] };
      const { cwd, dir } = await judgeProject({ ...base, run: { ...base.run, app: { version: '2.14.0', source: 'ai' } } } as Report);
      await review(cwd, [dir, '--judge-only']);
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))])).code).toBe(0);
      expect((await readJson(join(dir, 'report.json'))).run.app).toEqual({ version: '2.14.0', source: 'ai' });
    });

    it('a full-pack ingest after a judge-only one replaces the whole review', async () => {
      const { cwd, dir } = await judgeProject();
      await review(cwd, [dir, '--judge-only']);
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2)))]);
      await review(cwd, [dir]);
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerWith(verdicts(2, { reason: 'Full pack' }), [GOOD_FINDING]), 'full.json')]);
      expect(r.code).toBe(0);
      const stored = (await readJson(join(dir, 'report.json'))).review;
      expect(stored.findings).toEqual([GOOD_FINDING]);
      expect(stored.judgments.map((j: { reason: string }) => j.reason)).toEqual(['Full pack', 'Full pack']);
    });
  });
});
