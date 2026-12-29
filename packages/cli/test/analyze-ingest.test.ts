import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding, Report } from '@smokejumper/core';
import { ANOMALIES_START, renderMarkdown } from '@smokejumper/report';
import { textOf } from '../../report/test/helpers';
import { runCli } from '../src/program';
import { twoRuns } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';
import { richReport } from './report-fixture';
import { heldReport, redactedReport } from './share-copy-helpers';
import { withoutAttachedLine } from './attached-line';
import { gatingFinding } from './review-shared';

/** An anomaly the pack of `twoRuns` can back: /a at 1440, citing flag F1 and the request log of that page. */
const GOOD = {
  route: '/a',
  viewport: 1440,
  kind: 'n-plus-one',
  severity: 'medium',
  confidence: 'high',
  title: 'One request per plan',
  evidence: 'GET /api/extra is called once for each plan card.',
  cause: 'Each card asks for its own plan.',
  suggestion: 'Fetch the plans in one call.',
  cites: ['F1', 'requests/a@1440.json'],
};
/** `GOOD` as report.json holds it: why it happens stands behind what happens. */
const { cause: _cause, ...ASKED } = GOOD;
const STORED = { ...ASKED, evidence: 'GET /api/extra is called once for each plan card. Why: Each card asks for its own plan.' };
const answerOf = (...anomalies: Array<Record<string, unknown>>) => ({ reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, anomalies });
const GOOD_FINDING = {
  route: '/a',
  viewport: 1440,
  category: 'wording',
  severity: 'medium',
  confidence: 'high',
  title: 'Typo in the heading',
  detail: 'The h1 reads "Pricng".',
  evidence: 'heading "Pricng"',
  suggestion: 'Change "Pricng" to "Pricing".',
};
const DRAFT_TEXTS = { 'drafts/pricing.md': 'purpose: Show the prices.' };

async function cli(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(args, f.io);
  return { code, stdout: f.stdout(), stderr: withoutAttachedLine(f.stderr()), printed: f.stderr() };
}
const analyze = (cwd: string, args: string[]) => cli(cwd, ['analyze', ...args]);

/** `twoRuns()`, `analyze` on the newer run (its pack cites flag F1), and the text of its report.json and summary.md as they were. */
async function ingestProject() {
  const p = await twoRuns();
  const dir = p.newer;
  // the fixture report carries an analysis of its own: a run that was never ingested has none
  const { analysis: _fixtureAnalysis, ...report } = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report;
  await writeFile(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  // the summary of a run with a draft: the draft text sits in it, and the exit code of the run is 1
  await writeFile(join(dir, 'summary.md'), renderMarkdown(report, { draftTexts: DRAFT_TEXTS }));
  expect((await analyze(p.cwd, [])).code).toBe(0);
  return { ...p, dir, original: await readFile(join(dir, 'report.json'), 'utf8'), originalSummary: await readFile(join(dir, 'summary.md'), 'utf8') };
}
const writeAnswer = async (dir: string, answer: unknown, name = 'answer.json') => {
  await mkdir(join(dir, 'analysis'), { recursive: true });
  const file = join(dir, 'analysis', name);
  await writeFile(file, typeof answer === 'string' ? answer : JSON.stringify(answer));
  return file;
};
const read = (dir: string, name: string) => readFile(join(dir, name), 'utf8');
const reportOf = async (dir: string) => JSON.parse(await read(dir, 'report.json')) as Record<string, any>;

async function ingest(p: { cwd: string; dir: string }, ...anomalies: Array<Record<string, unknown>>) {
  return analyze(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, answerOf(...anomalies))]);
}

describe('analyze --ingest attaches an answer', () => {
  it('adds analysis to report.json and leaves every other key, the exit code and junit.xml as they were', async () => {
    const { cwd, dir, original } = await ingestProject();
    const junit = await read(dir, 'junit.xml');
    const f = fakeIo(cwd);
    expect(await runCli(['analyze', dir, '--ingest', await writeAnswer(dir, answerOf(GOOD))], f.io)).toBe(0);
    expect(f.stdout()).toBe(`${join(dir, 'report.html')}\n`);
    const { analysis, ...rest } = await reportOf(dir);
    expect(rest).toEqual(JSON.parse(original));
    expect(rest.summary.exitCode).toBe(1);
    expect(Object.keys(analysis)).toEqual(['reviewer', 'ingestedAt', 'compare', 'anomalies']);
    expect(analysis.compare).toBe('pr-42/20261213-100000-a1b1');
    expect(analysis.anomalies).toEqual([STORED]);
    expect(await read(dir, 'junit.xml')).toBe(junit);
  });

  it('refuses an anomaly without a cause, says what is missing and writes nothing', async () => {
    const p = await ingestProject();
    const r = await ingest(p, ASKED);
    expect(r.code).toBe(2);
    expect(r.printed).toContain('anomalies[0].cause: missing: say why it happens');
    expect(await read(p.dir, 'report.json')).toBe(p.original);
  });

  // an answer written for an earlier pack must still attach: that pack never asked for the field
  it('takes an anomaly without a cause when the pack of the run was written before answers named one, and says so', async () => {
    const p = await ingestProject();
    const schemaFile = join(p.dir, 'analysis', 'anomalies.schema.json');
    const schema = JSON.parse(await readFile(schemaFile, 'utf8')) as { properties: { anomalies: { items: { properties: Record<string, unknown>; required: string[] } } } };
    delete schema.properties.anomalies.items.properties.cause;
    schema.properties.anomalies.items.required = schema.properties.anomalies.items.required.filter((key) => key !== 'cause');
    await writeFile(schemaFile, JSON.stringify(schema));

    const r = await ingest(p, ASKED, { ...GOOD, title: 'One with a cause' });

    expect(r.printed).toBe('attached 2 anomalies (1 without a cause: the pack of this run was written before answers named one)\n');
    expect((await reportOf(p.dir)).analysis.anomalies).toEqual([ASKED, { ...STORED, title: 'One with a cause' }]);
    // the rest of an anomaly is checked as before
    expect((await ingest(p, { ...ASKED, extra: 1 })).printed).toContain('anomalies[0].extra: unknown key');
    expect((await ingest(p, { ...ASKED, cause: ' ' })).printed).toContain('anomalies[0].cause: missing: say why it happens');
  });

  it('asks for a cause when the pack of the run has no answer schema to say it did not', async () => {
    const p = await ingestProject();
    await rm(join(p.dir, 'analysis', 'anomalies.schema.json'));
    expect((await ingest(p, ASKED)).printed).toContain('anomalies[0].cause: missing: say why it happens');
  });

  // the words of an anomaly never prove that it says no more than the check: it is kept, and the check is named
  it('keeps an anomaly that a code check also reports, and says which check', async () => {
    const p = await ingestProject();
    const report = JSON.parse(p.original) as Report;
    const check = { ...gatingFinding(), source: 'duplicate-requests', route: '/a', url: 'http://localhost:3100/a', viewports: [1440], gating: false, status: 'new', message: 'GET /api/extra was requested 2 times within 90 ms', request: { method: 'GET', url: 'http://localhost:3100/api/extra' } };
    await writeFile(join(p.dir, 'report.json'), JSON.stringify({ ...report, findings: [...report.findings, check] }));
    const repeat = { ...GOOD, kind: 'cache-miss', title: 'The extra call is made twice', evidence: 'GET /api/extra is sent twice.' };

    const r = await ingest(p, GOOD, repeat);

    expect(r.code).toBe(0);
    expect(r.printed).toBe(
      'anomalies[1] "The extra call is made twice" (/a): also reported by check duplicate-requests: `GET /api/extra was requested 2 times within 90 ms`\n' +
        'attached 2 anomalies\n',
    );
    expect((await reportOf(p.dir)).analysis.anomalies.map((a: { title: string }) => a.title)).toEqual(['One request per plan', 'The extra call is made twice']);
    const quiet = await analyze(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, answerOf(GOOD, repeat)), '--quiet']);
    expect(quiet.printed).toBe('');
  });

  it('says on stderr how many anomalies it attached (D441)', async () => {
    const p = await ingestProject();
    expect((await ingest(p, GOOD)).printed).toBe('attached 1 anomaly\n');
    expect((await ingest(p, GOOD, { ...GOOD, title: 'Another one' })).printed).toBe('attached 2 anomalies\n');
    expect((await analyze(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, answerOf(GOOD)), '--quiet'])).printed).toBe('');
  });

  it('renders the section into report.html', async () => {
    const p = await ingestProject();
    await ingest(p, GOOD);
    const html = await read(p.dir, 'report.html');
    expect(html).toContain('>Anomalies (advisory)</h2>');
    expect(html).toContain('One request per plan');
  });

  describe('and the shareable copy of the run (D339)', () => {
    const id = (dir: string): string => dir.split('/').at(-1) as string;
    const copiesOf = async (dir: string) => (await readdir(dir)).filter((n) => n.startsWith('smokejumper-')).sort();

    it('attaching an answer draws the shareable copy again from the new report', async () => {
      const p = await ingestProject();
      const copy = `smokejumper-dev-mbp-${id(p.dir)}.html`;
      await writeFile(join(p.dir, copy), 'the page as the run wrote it');
      expect((await ingest(p, GOOD)).code).toBe(0);
      const page = await read(p.dir, 'report.html');
      expect(page).toContain('One request per plan');
      expect(await read(p.dir, copy)).toContain('One request per plan');
      expect(heldReport(await read(p.dir, copy))).toEqual(redactedReport(await read(p.dir, 'report.json')));
      expect(await copiesOf(p.dir)).toEqual([copy]);
    });

    it('attaching an answer to a run folder with no copy makes none (control)', async () => {
      const p = await ingestProject();
      expect((await ingest(p, GOOD)).code).toBe(0);
      expect(await copiesOf(p.dir)).toEqual([]);
    });

    it('analyze --print rewrites the copy too, and no other run folder gets one', async () => {
      const p = await ingestProject();
      const copy = `smokejumper-${id(p.dir)}.html`;
      await writeFile(join(p.dir, copy), 'the page as the run wrote it');
      expect((await analyze(p.cwd, [p.dir, '--print'])).code).toBe(0);
      expect(await read(p.dir, copy)).toContain('This is the file to send');
      expect(heldReport(await read(p.dir, copy))).toEqual(redactedReport(await read(p.dir, 'report.json')));
      expect(await copiesOf(p.dir)).toEqual([copy]);
    });
  });

  /** The Network tab of a page: from its opening tag to the next section. */
  const networkTab = (html: string): string => {
    const start = html.indexOf('<section id="network" class="tab"');
    expect(start).toBeGreaterThan(-1);
    const next = html.indexOf('<section id="', start + 1);
    return html.slice(start, next === -1 ? undefined : next);
  };

  it('--ingest writes the page again with the network summary of the run', async () => {
    const p = await ingestProject();
    const r = await ingest(p, GOOD);
    expect(r).toMatchObject({ code: 0, stderr: '', stdout: `${join(p.dir, 'report.html')}\n` });
    const network = networkTab(await read(p.dir, 'report.html'));
    // /a calls twice in the newer run (its fixture), /b once: the total is the logs'
    expect(textOf(network)).toContain('2 checks made 3 requests');
  });

  // D271 part 15: the page is written again from the project as it is now, so an --ingest reads the config. The specs folder it
  // names is where the purpose of a route on the page comes from.
  it('--ingest reads the project config: the specs of its specsDir give the page the purpose of a route', async () => {
    const p = await ingestProject();
    await mkdir(join(p.cwd, 'qa', 'specs'), { recursive: true });
    await writeFile(join(p.cwd, 'qa', 'specs', 'a.md'), '---\nroute: /a\npurpose: Sell the SJ plan cards.\n---\n');
    // control: with no config, qa/specs is not the specs folder
    expect((await ingest(p, GOOD)).code).toBe(0);
    expect(await read(p.dir, 'report.html')).not.toContain('Sell the SJ plan cards.');
    await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3000', framework: 'generic', specsDir: 'qa/specs' }));
    const r = await ingest(p, GOOD);
    expect(r).toMatchObject({ code: 0, stderr: '', stdout: `${join(p.dir, 'report.html')}\n` });
    expect(await read(p.dir, 'report.html')).toContain('Sell the SJ plan cards.');
  });

  it('a config that cannot be loaded does not stop or change the ingest', async () => {
    const p = await ingestProject();
    await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ notASetting: true }));
    const withConfig = await ingest(p, GOOD);
    expect(withConfig.code).toBe(0);
    // the page still has the network summary: only the spec and perf facts are left out
    expect(textOf(networkTab(await read(p.dir, 'report.html')))).toContain('2 checks made 3 requests');
    // control: the same ingest with no config file prints the same
    await rm(join(p.cwd, 'smokejumper.config.yaml'));
    const without = await ingest(p, GOOD);
    expect(without.code).toBe(0);
    expect({ stdout: withConfig.stdout, stderr: withConfig.stderr }).toEqual({ stdout: without.stdout, stderr: without.stderr });
    expect(withConfig.stderr).toBe('');
  });

  it('splices the block into summary.md and keeps the draft text of the run', async () => {
    const p = await ingestProject();
    await ingest(p, GOOD);
    const after = await read(p.dir, 'summary.md');
    const footer = p.originalSummary.lastIndexOf('\n<sub>smokejumper ');
    expect(footer).toBeGreaterThan(0);
    expect(after).toContain(ANOMALIES_START);
    expect(after).toContain('One request per plan');
    expect(after).toContain('purpose: Show the prices.');
    expect(after.slice(0, after.indexOf(ANOMALIES_START)).trimEnd()).toBe(p.originalSummary.slice(0, footer).trimEnd());
    expect(after.endsWith(p.originalSummary.slice(footer + 1))).toBe(true);
  });

  it('a second answer replaces the first', async () => {
    const p = await ingestProject();
    await ingest(p, GOOD);
    expect((await ingest(p, { ...GOOD, title: 'Replaced' })).code).toBe(0);
    expect((await reportOf(p.dir)).analysis.anomalies.map((a: { title: string }) => a.title)).toEqual(['Replaced']);
    const summary = await read(p.dir, 'summary.md');
    expect(summary.split(ANOMALIES_START)).toHaveLength(2);
    expect(summary).toContain('Replaced');
    expect(summary).not.toContain('One request per plan');
    expect(await read(p.dir, 'report.html')).not.toContain('One request per plan');
  });

  it('stores the anomalies by severity, then in answer order', async () => {
    const p = await ingestProject();
    await ingest(p, { ...GOOD, severity: 'low', title: 'L' }, { ...GOOD, severity: 'high', title: 'H1' }, { ...GOOD, severity: 'medium', title: 'M' }, { ...GOOD, severity: 'high', title: 'H2' });
    expect((await reportOf(p.dir)).analysis.anomalies.map((a: { title: string }) => a.title)).toEqual(['H1', 'H2', 'M', 'L']);
  });

  it('an empty list of anomalies is attached and says nothing was found', async () => {
    const p = await ingestProject();
    expect((await ingest(p)).code).toBe(0);
    expect(await read(p.dir, 'report.html')).toContain('The analysis found no anomalies.');
    expect((await reportOf(p.dir)).analysis.anomalies).toEqual([]);
  });

  it('redacts the answer before it is stored', async () => {
    const p = await ingestProject();
    const answer = { reviewer: { model: 'm?apikey=zzz' }, anomalies: [{ ...GOOD, evidence: 'see /api/me?token=abc123' }] };
    expect((await analyze(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, answer)])).code).toBe(0);
    for (const name of ['report.json', 'report.html', 'summary.md']) expect(await read(p.dir, name), name).not.toMatch(/abc123|zzz/);
    expect(await read(p.dir, 'report.json')).toContain('token=REDACTED');
  });

  it('draws the page and the shareable copy from the redacted report: a token in a field of report.json that the page shows is masked (S1)', async () => {
    const p = await ingestProject();
    const planted = JSON.parse(await read(p.dir, 'report.json')) as Report;
    planted.findings = [{ ...richReport().findings[1], urls: ['http://localhost:3100/cb?token=sk9x-planted'] } as Finding];
    await writeFile(join(p.dir, 'report.json'), `${JSON.stringify(planted, null, 2)}\n`);
    const copy = `smokejumper-${p.dir.split('/').at(-1)}.html`;
    await writeFile(join(p.dir, copy), 'the page as the run wrote it');

    expect((await ingest(p, GOOD)).code).toBe(0);

    const page = await read(p.dir, 'report.html');
    // booleans, so that a failure does not print the whole page
    expect(page.includes('/cb?token=REDACTED')).toBe(true);
    expect(page.includes('sk9x-planted')).toBe(false);
    const sent = await read(p.dir, copy);
    expect(sent.includes('/cb?token=REDACTED')).toBe(true);
    expect(sent.includes('sk9x-planted')).toBe(false);
    expect(JSON.stringify(heldReport(sent)).includes('sk9x-planted')).toBe(false);
  });

  it('redacts the compare run the pack names, which is input too', async () => {
    const p = await ingestProject();
    const packFile = join(p.dir, 'analysis', 'pack.json');
    const pack = JSON.parse(await readFile(packFile, 'utf8'));
    await writeFile(packFile, JSON.stringify({ ...pack, compare: 'http://ci:hunter2@h/x?token=abc123' }));
    expect((await ingest(p, GOOD)).code).toBe(0);
    for (const name of ['report.json', 'report.html', 'summary.md']) expect(await read(p.dir, name), name).not.toMatch(/hunter2|abc123/);
    expect((await reportOf(p.dir)).analysis.compare).toBe('http://REDACTED@h/x?token=REDACTED');
  });

  it('ingests into the latest run when no run is named', async () => {
    const p = await ingestProject();
    const r = await analyze(p.cwd, ['--ingest', await writeAnswer(p.dir, answerOf(GOOD))]);
    expect(r).toMatchObject({ code: 0, stdout: `${join(p.dir, 'report.html')}\n` });
    expect((await reportOf(p.dir)).analysis.anomalies).toHaveLength(1);
  });

  it('a run with no summary.md still gets the report files, with a warning', async () => {
    const p = await ingestProject();
    await rm(join(p.dir, 'summary.md'));
    const r = await ingest(p, GOOD);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`warning: no summary.md in ${p.dir}: the anomalies were added to report.json and report.html only\n`);
    expect((await reportOf(p.dir)).analysis.anomalies).toHaveLength(1);
    expect(await readdir(p.dir)).not.toContain('summary.md');
  });

  it('review --ingest after analyze --ingest keeps the anomalies, and the reverse', async () => {
    const reviewAnswer = { reviewer: { model: 'r' }, findings: [GOOD_FINDING] };
    for (const order of ['analyze-first', 'review-first'] as const) {
      const p = await ingestProject();
      const runAnalyze = async () => ingest(p, GOOD);
      const runReview = async () => {
        await mkdir(join(p.dir, 'review'), { recursive: true });
        const file = join(p.dir, 'review', 'answer.json');
        await writeFile(file, JSON.stringify(reviewAnswer));
        return cli(p.cwd, ['review', p.dir, '--ingest', file]);
      };
      const steps = order === 'analyze-first' ? [runAnalyze, runReview] : [runReview, runAnalyze];
      for (const step of steps) expect((await step()).code, order).toBe(0);
      const report = await reportOf(p.dir);
      expect(report.analysis.anomalies, order).toHaveLength(1);
      expect(report.review.findings, order).toHaveLength(1);
      const html = await read(p.dir, 'report.html');
      expect(html, order).toContain('>Anomalies (advisory)</h2>');
      expect(html, order).toContain('>AI review (advisory)</h2>');
    }
  });
});

describe('analyze --ingest refuses', () => {
  const unchanged = async (p: { dir: string; original: string; originalSummary: string }, html: string) => {
    expect(await read(p.dir, 'report.json')).toBe(p.original);
    expect(await read(p.dir, 'summary.md')).toBe(p.originalSummary);
    expect(await read(p.dir, 'report.html')).toBe(html);
    expect((await readdir(p.dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  };

  it('a cite the pack does not hold, and nothing is written', async () => {
    const p = await ingestProject();
    const html = await read(p.dir, 'report.html');
    const r = await ingest(p, { ...GOOD, cites: ['requests/zzz.json'] });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('is not a valid analysis answer:');
    expect(r.stderr).toContain('anomalies[0].cites[0]: "requests/zzz.json" is not a flag id or a file of this pack');
    await unchanged(p, html);
    // control: the same answer with a cite of the pack is accepted
    expect((await ingest(p, GOOD)).code).toBe(0);
  });

  it('a route that is not of the run', async () => {
    const p = await ingestProject();
    const r = await ingest(p, { ...GOOD, route: '/nope' });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('routes of this run: /a, /b');
  });

  it('lists at most 50 problems and counts the rest', async () => {
    const p = await ingestProject();
    const r = await ingest(p, ...Array.from({ length: 52 }, () => ({ ...GOOD, route: '/nope' })));
    expect(r.code).toBe(2);
    // the routes line comes first, then the problems: 50 lines in all
    const lines = r.stderr.split('\n');
    expect(lines[0]).toBe(`error: ${join(p.dir, 'analysis', 'answer.json')} is not a valid analysis answer:`);
    expect(lines.slice(1, 51).every((l) => l.startsWith('  '))).toBe(true);
    expect(lines[51]).toBe('  and 3 more');
  });

  it('a run with no pack', async () => {
    const p = await ingestProject();
    const answer = await writeAnswer(p.dir, answerOf(GOOD));
    await rm(join(p.dir, 'analysis', 'pack.json'));
    const r = await analyze(p.cwd, [p.dir, '--ingest', answer]);
    expect(r).toMatchObject({ code: 2, stderr: `error: ${join(p.dir, 'analysis')} has no pack.json; write one with: npx smokejumper analyze '${p.dir}'\n` });
  });

  it('a pack.json that is not a pack', async () => {
    const p = await ingestProject();
    const answer = await writeAnswer(p.dir, answerOf(GOOD));
    await writeFile(join(p.dir, 'analysis', 'pack.json'), '{}');
    const r = await analyze(p.cwd, [p.dir, '--ingest', answer]);
    expect(r.code).toBe(2);
    expect(r.stderr.startsWith(`error: ${join(p.dir, 'analysis', 'pack.json')} is not an analysis pack`)).toBe(true);
  });

  it('an answer that ends too early names the line and column of its end', async () => {
    const p = await ingestProject();
    const r = await analyze(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, '{\n  "reviewer": {}')]);
    expect(r).toMatchObject({ code: 2, stderr: `error: ${join(p.dir, 'analysis', 'answer.json')} is not valid JSON (line 2, column 17)\n` });
  });

  it('an answer that is not JSON never echoes the file', async () => {
    const p = await ingestProject();
    const r = await analyze(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, 'SECRET=hunter2\n')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`${join(p.dir, 'analysis', 'answer.json')} is not valid JSON`);
    expect(r.stderr).not.toContain('hunter2');
  });

  it('an answer file that cannot be read', async () => {
    const p = await ingestProject();
    const r = await analyze(p.cwd, [p.dir, '--ingest', 'nope.json']);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(new RegExp(`^error: cannot read ${join(p.cwd, 'nope.json')}: ENOENT`));
  });

  it('resolves the answer file against --cwd', async () => {
    const p = await ingestProject();
    await writeAnswer(p.dir, answerOf(GOOD));
    const relative = join('.smokejumper', 'runs', 'pr-42', '20261213-101500-a1b2', 'analysis', 'answer.json');
    const r = await cli(join(p.cwd, '..'), ['analyze', p.dir, '--ingest', relative, '--cwd', p.cwd]);
    expect(r.code).toBe(0);
  });

  it.each([
    ['--print', ['--print'], ['--print']],
    ['--compare', ['--compare', 'pr-42'], ['--compare']],
    ['--no-compare', ['--no-compare'], ['--no-compare']],
    ['--print and --no-compare', ['--print', '--no-compare'], ['--print', '--no-compare']],
  ])('cannot be combined with %s', async (_name, flags, named) => {
    const p = await ingestProject();
    const r = await analyze(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, answerOf(GOOD)), ...flags]);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(named.map((flag) => `error: --ingest cannot be combined with ${flag}: it attaches an answer, it does not compute statistics\n`).join(''));
    expect(await read(p.dir, 'report.json')).toBe(p.original);
    // control: the answer alone is accepted
    expect((await ingest(p, GOOD)).code).toBe(0);
  });

  it('a failed write of report.html leaves report.json as it was', async () => {
    const p = await ingestProject();
    const answer = await writeAnswer(p.dir, answerOf(GOOD));
    await rm(join(p.dir, 'report.html'));
    await mkdir(join(p.dir, 'report.html'));
    const failed = await analyze(p.cwd, [p.dir, '--ingest', answer]);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toMatch(/^error: /);
    expect(await read(p.dir, 'report.json')).toBe(p.original);
    expect((await readdir(p.dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    // control: the same ingest succeeds once report.html is a file again
    await rm(join(p.dir, 'report.html'), { recursive: true });
    await writeFile(join(p.dir, 'report.html'), '<html></html>');
    expect((await analyze(p.cwd, [p.dir, '--ingest', answer])).code).toBe(0);
    expect((await readdir(p.dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('an unknown flag lists --ingest among the accepted ones', async () => {
    const p = await ingestProject();
    const r = await analyze(p.cwd, ['--bogus']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--print, --ingest <file>');
  });
});
