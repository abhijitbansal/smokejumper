import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderMarkdown, REVIEW_END, REVIEW_START } from '@smokejumper/report';
import { textOf } from '../../report/test/helpers';
import { runCli } from '../src/program';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { schemaWithoutInstructions } from './review-shared';
import { RUN_ID, TWO_ROUTES, project, review } from './review-shared';
import { heldReport } from './share-copy-helpers';
import { packFiles } from './pack-files';

describe('review --ingest', () => {
  const GOOD_FINDING = {
    route: '/pricing',
    viewport: 375,
    category: 'wording',
    severity: 'medium',
    confidence: 'high',
    title: 'Typo in the pricing heading',
    detail: 'The h1 reads "Pricng that scales"; the nav says "Pricing".',
    evidence: 'heading "Pricng that scales"',
    suggestion: 'Change "Pricng" to "Pricing".',
  };
  const answerOf = (...findings: Array<Record<string, unknown>>) => ({ reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, findings });
  const SUMMARY_MD = '<!-- the PR comment body -->\n';
  const JUNIT = '<testsuites/>\n';

  /** A run directory as `run` writes it: report.json in the renderJson format, a report.html, a summary.md and a junit.xml. */
  async function ingestProject() {
    const p = await project();
    const original = `${JSON.stringify(TWO_ROUTES(), null, 2)}\n`;
    await writeFile(join(p.dir, 'report.json'), original);
    await writeFile(join(p.dir, 'summary.md'), SUMMARY_MD);
    await writeFile(join(p.dir, 'junit.xml'), JUNIT);
    return { ...p, original };
  }
  const writeAnswer = async (dir: string, answer: unknown, name = 'answer.json') => {
    await mkdir(join(dir, 'review'), { recursive: true });
    const file = join(dir, 'review', name);
    await writeFile(file, typeof answer === 'string' ? answer : JSON.stringify(answer));
    return file;
  };
  const reportText = (dir: string) => readFile(join(dir, 'report.json'), 'utf8');

  it('writes review into report.json and changes nothing else in it, byte for byte', async () => {
    const { cwd, dir, original } = await ingestProject();
    const before = Date.now();
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    expect(r).toMatchObject({ code: 0, stderr: '', stdout: `${join(dir, 'report.html')}\n` });
    const text = await reportText(dir);
    // the old report is the new one up to its closing brace: no other key moved, changed or was reformatted
    expect(text.startsWith(`${original.slice(0, -'\n}\n'.length)},\n  "review": {`)).toBe(true);
    expect(text.endsWith('\n  }\n}\n')).toBe(true);
    const { review: attached, ...rest } = JSON.parse(text);
    const { review: _none, ...originalRest } = JSON.parse(original);
    expect(rest).toEqual(originalRest);
    expect(attached.reviewer).toEqual({ model: 'claude-haiku-5-5', harness: 'claude-code' });
    expect(attached.findings).toEqual([GOOD_FINDING]);
    expect(Object.keys(attached)).toEqual(['reviewer', 'ingestedAt', 'kind', 'findings']);
    expect(attached.ingestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(attached.ingestedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(attached.ingestedAt)).toBeLessThanOrEqual(Date.now());
  });

  it('keeps what the anomaly scan flagged, in report.json and on the page it draws again (D406)', async () => {
    const { cwd, dir } = await ingestProject();
    const analysisStats = {
      computedAt: '2026-12-21T10:00:00.000Z',
      passes: 4,
      flags: 1,
      items: [{ id: 'F1', kind: 'endpoint-new', route: '/pricing', viewport: 375, endpoint: 'GET /api/plans', message: 'GET /api/plans is new' }],
      comparedWith: '20261205-090000-abcd',
    };
    await writeFile(join(dir, 'report.json'), `${JSON.stringify({ ...TWO_ROUTES(), analysisStats }, null, 2)}\n`);
    expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))])).code).toBe(0);
    expect(JSON.parse(await reportText(dir)).analysisStats).toEqual(analysisStats);
    expect(textOf(await readFile(join(dir, 'report.html'), 'utf8'))).toContain('GET /api/plans is new');
  });

  it('keeps the run verdict: summary and exit code stay as the run wrote them', async () => {
    const { cwd, dir } = await ingestProject();
    await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    const after = JSON.parse(await reportText(dir));
    expect(after.summary).toEqual(TWO_ROUTES().summary);
    expect(after.summary.exitCode).toBe(1);
    expect(after.findings).toEqual(JSON.parse(JSON.stringify(TWO_ROUTES().findings)));
  });

  it('rewrites report.html with the advisory section, adds only the review line to summary.md and leaves junit.xml untouched', async () => {
    const { cwd, dir } = await ingestProject();
    await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    expect(html).toContain('>AI review (advisory)</h2>');
    expect(html).toContain('Advisory only; never gating.');
    expect(html).toContain('claude-haiku-5-5');
    expect(html).toContain('Typo in the pricing heading');
    // D317: the one line is the only change to summary.md (this file has no summary sentence, so the block goes at the end)
    expect(await readFile(join(dir, 'summary.md'), 'utf8')).toBe(`${SUMMARY_MD}\n${REVIEW_START}\nAI review (advisory): 1 suggestion\n${REVIEW_END}\n`);
    expect(await readFile(join(dir, 'junit.xml'), 'utf8')).toBe(JUNIT);
  });

  describe('the review line in summary.md (D317)', () => {
    /** A run whose summary.md is the comment body `run` writes, and a pack built for it, so the answer has a coverage to count. */
    async function packedWithSummary() {
      const p = await project();
      const summary = renderMarkdown(TWO_ROUTES());
      await writeFile(join(p.dir, 'summary.md'), summary);
      expect((await review(p.cwd, [p.dir])).code).toBe(0);
      return { ...p, summary };
    }
    const summaryOf = (dir: string) => readFile(join(dir, 'summary.md'), 'utf8');

    it('a full ingest splices the line after the summary sentence, adds the finding to the list of fixes and changes no other byte', async () => {
      const { cwd, dir, summary } = await packedWithSummary();
      expect((await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))])).code).toBe(0);
      const after = await summaryOf(dir);
      expect(after).toContain(`\n\n${REVIEW_START}\nAI review (advisory): 2 routes in the pack, 1 suggestion\n${REVIEW_END}\n\n`);
      // the counts above the line are the run's own and unchanged
      const head = summary.split('\n\n').slice(0, 2).join('\n\n');
      expect(head).toMatch(/^<!-- smokejumper:report -->\n## smokejumper: FAIL\n\n\*\*1 problem must be fixed \(5 findings\)\.\*\* .*7 findings \(5 new, 1 baseline, 1 suppressed\)/);
      expect(after.startsWith(`${head}\n\n${REVIEW_START}\n`)).toBe(true);
      expect(after.replace(`\n\n${REVIEW_START}\nAI review (advisory): 2 routes in the pack, 1 suggestion\n${REVIEW_END}`, '').replace(/\n2\. \*\*[^\n]*AI suggestion[^\n]*/, '')).toBe(summary);
      expect(after).toMatch(/\n2\. \*\*[^\n]*AI suggestion/);
    });

    it('a second ingest replaces the line, so the file holds one block', async () => {
      const { cwd, dir } = await packedWithSummary();
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
      await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf())]);
      const after = await summaryOf(dir);
      expect(after).toContain('AI review (advisory): 2 routes in the pack, 0 suggestions');
      expect(after.split(REVIEW_START)).toHaveLength(2);
    });

    it('a run with no summary.md gets none and no warning', async () => {
      const { cwd, dir } = await ingestProject();
      await rm(join(dir, 'summary.md'));
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
      expect(r).toMatchObject({ code: 0, stderr: '' });
      expect(await readdir(dir)).not.toContain('summary.md');
    });

    it('a summary.md that is a link: exit 2 and nothing is written', async () => {
      const { cwd, dir, original } = await ingestProject();
      const outside = join(await makeTempDir('sj-review-outside-'), 'summary.md');
      await writeFile(outside, SUMMARY_MD);
      await rm(join(dir, 'summary.md'));
      await symlink(outside, join(dir, 'summary.md'));
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
      expect(r).toMatchObject({ code: 2, stdout: '' });
      expect(r.stderr).toBe(`error: cannot read ${join(dir, 'summary.md')}: it is a symbolic link; smokejumper does not read through links in a run folder\n`);
      expect(await readFile(outside, 'utf8')).toBe(SUMMARY_MD);
      expect(await reportText(dir)).toBe(original);
    });
  });

  /** The text of one tab section of a page: from its opening tag to the next section. */
  const tabOf = (html: string, id: string): string => {
    const start = html.indexOf(`<section id="${id}" class="tab"`);
    expect(start).toBeGreaterThan(-1);
    const next = html.indexOf('<section id="', start + 1);
    return html.slice(start, next === -1 ? undefined : next);
  };
  const LOG_PATH = 'requests/pricing@375.json';
  /** `ingestProject()` whose first page pass names a request log of 7 entries; `logged: false` leaves the file out. */
  async function ingestProjectWithLog(logged = true) {
    const rep = TWO_ROUTES();
    rep.pages[0] = { ...(rep.pages[0] as PageResult), requestLog: LOG_PATH };
    const p = await project(rep);
    await writeFile(join(p.dir, 'report.json'), `${JSON.stringify(rep, null, 2)}\n`);
    await writeFile(join(p.dir, 'summary.md'), SUMMARY_MD);
    await writeFile(join(p.dir, 'junit.xml'), JUNIT);
    if (logged) {
      await mkdir(join(p.dir, 'requests'), { recursive: true });
      await writeFile(join(p.dir, LOG_PATH), JSON.stringify(Array.from({ length: 7 }, () => entry())));
    }
    return p;
  }

  it('--ingest writes the page again with the network summary of the run', async () => {
    const { cwd, dir } = await ingestProjectWithLog();
    const withLog = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    expect(withLog.code).toBe(0);
    const network = tabOf(await readFile(join(dir, 'report.html'), 'utf8'), 'network');
    expect(textOf(network)).toContain('1 check made 7 requests');
    // control: the same ingest after the log is gone prints the same and the total is not there
    await rm(join(dir, LOG_PATH));
    const without = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    expect({ stdout: without.stdout, stderr: without.stderr }).toEqual({ stdout: withLog.stdout, stderr: withLog.stderr });
    expect(textOf(tabOf(await readFile(join(dir, 'report.html'), 'utf8'), 'network'))).not.toContain('made 7 requests');
  });

  it('--ingest still writes the page when the request logs are gone', async () => {
    const { cwd, dir } = await ingestProjectWithLog(false);
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    expect(r).toMatchObject({ code: 0, stderr: '', stdout: `${join(dir, 'report.html')}\n` });
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    expect(html).toContain('request log not found');
    expect(html).toContain('>AI review (advisory)</h2>');
  });

  it('replaces the previous review when a second answer is ingested', async () => {
    const { cwd, dir } = await ingestProject();
    await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    const second = { ...GOOD_FINDING, route: '/about', viewport: 1440, title: 'Placeholder text in the footer' };
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { reviewer: { model: 'other-model' }, findings: [second] })]);
    expect(r.code).toBe(0);
    const after = JSON.parse(await reportText(dir));
    expect(after.review.reviewer).toEqual({ model: 'other-model' });
    expect(after.review.findings).toEqual([second]);
    expect(Object.keys(after).filter((k) => k === 'review')).toHaveLength(1);
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    expect(html).toContain('Placeholder text in the footer');
    expect(html).not.toContain('Typo in the pricing heading');
  });

  it('attaches an answer with no findings', async () => {
    const { cwd, dir } = await ingestProject();
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf())]);
    expect(r.code).toBe(0);
    expect(JSON.parse(await reportText(dir)).review.findings).toEqual([]);
    expect(await readFile(join(dir, 'report.html'), 'utf8')).toContain('The reviewer found nothing to report.');
  });

  it('stores a token in the answer redacted, in every text field', async () => {
    const { cwd, dir } = await ingestProject();
    const leaky = {
      ...GOOD_FINDING,
      title: 'Link keeps ?token=sk9x in the title',
      detail: 'The link goes to /buy?token=sk9x&plan=pro',
      evidence: 'link "Buy" -> /checkout?token=sk9x',
      suggestion: 'Drop https://user:pw@example.com/x?session=sk9x from the link',
    };
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { reviewer: { model: 'm?apikey=zzz' }, findings: [leaky] })]);
    expect(r.code).toBe(0);
    const text = await reportText(dir);
    const stored = JSON.parse(text).review;
    expect(stored.findings[0]).toMatchObject({
      title: 'Link keeps ?token=REDACTED in the title',
      detail: 'The link goes to /buy?token=REDACTED&plan=pro',
      evidence: 'link "Buy" -> /checkout?token=REDACTED',
      suggestion: 'Drop https://REDACTED@example.com/x?session=REDACTED from the link',
    });
    expect(stored.reviewer.model).toBe('m?apikey=REDACTED');
    expect(text).not.toContain('sk9x');
    expect(text).not.toContain('zzz');
    expect(await readFile(join(dir, 'report.html'), 'utf8')).not.toContain('token=sk9x');
  });

  it('draws the page and the shareable copy from the redacted report: a token in a field of report.json that the page shows is masked (S1)', async () => {
    const { cwd, dir } = await ingestProject();
    const planted = JSON.parse(await reportText(dir)) as Report;
    planted.findings[0] = { ...(planted.findings[0] as Finding), urls: ['http://localhost:3100/cb?token=sk9x-planted'] };
    await writeFile(join(dir, 'report.json'), `${JSON.stringify(planted, null, 2)}\n`);
    const copy = `smokejumper-${RUN_ID}.html`;
    await writeFile(join(dir, copy), 'the page as the run wrote it');

    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);

    expect(r.code).toBe(0);
    const page = await readFile(join(dir, 'report.html'), 'utf8');
    // booleans, so that a failure does not print the whole page
    expect(page.includes('/cb?token=REDACTED')).toBe(true);
    expect(page.includes('sk9x-planted')).toBe(false);
    const sent = await readFile(join(dir, copy), 'utf8');
    expect(sent.includes('/cb?token=REDACTED')).toBe(true);
    expect(sent.includes('sk9x-planted')).toBe(false);
    expect(JSON.stringify(heldReport(sent)).includes('sk9x-planted')).toBe(false);
  });

  it('accepts a title that is exactly 120 characters once redacted, and stores it in full', async () => {
    const { cwd, dir } = await ingestProject();
    const title = `${'x'.repeat(106)} ?key=1`;
    expect(title).toHaveLength(113);
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf({ ...GOOD_FINDING, title }))]);
    expect(r.code).toBe(0);
    expect(JSON.parse(await reportText(dir)).review.findings[0].title).toBe(`${'x'.repeat(106)} ?key=REDACTED`);
  });

  it('resolves the answer file against --cwd and the run by its id', async () => {
    const { cwd, dir } = await ingestProject();
    await writeAnswer(dir, answerOf(GOOD_FINDING));
    // the process is in another folder: only --cwd leads to the project
    const f = fakeIo(await makeTempDir('sj-elsewhere-'));
    const code = await runCli(['review', RUN_ID, '--ingest', `.smokejumper/runs/${RUN_ID}/review/answer.json`, '--cwd', cwd], f.io);
    expect({ code, stderr: f.stderr() }).toEqual({ code: 0, stderr: 'attached 1 finding (1 medium)\n' });
    expect(JSON.parse(await reportText(dir)).review.findings).toHaveLength(1);
  });

  it('does not find the run or the answer from another folder without --cwd (control for the --cwd test)', async () => {
    const { dir } = await ingestProject();
    await writeAnswer(dir, answerOf(GOOD_FINDING));
    const f = fakeIo(await makeTempDir('sj-elsewhere-'));
    const code = await runCli(['review', RUN_ID, '--ingest', `.smokejumper/runs/${RUN_ID}/review/answer.json`], f.io);
    expect(code).toBe(2);
  });

  it('reads a report whose stored review holds a key it does not know, and replaces that review', async () => {
    const { cwd, dir, original } = await ingestProject();
    const withExtra = { ...JSON.parse(original), review: { reviewer: {}, ingestedAt: '2026-12-09T09:00:00.000Z', findings: [{ ...GOOD_FINDING, addedByANewerWriter: true }] } };
    await writeFile(join(dir, 'report.json'), `${JSON.stringify(withExtra, null, 2)}\n`);
    expect((await review(cwd, [dir])).code).toBe(0);
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf({ ...GOOD_FINDING, title: 'Replaced' }))]);
    expect(r.code).toBe(0);
    expect(JSON.parse(await reportText(dir)).review.findings.map((x: { title: string }) => x.title)).toEqual(['Replaced']);
  });

  it('writes through temporary files that it renames: none is left behind, and a failed write changes neither file', async () => {
    const { cwd, dir, original } = await ingestProject();
    const answer = await writeAnswer(dir, answerOf(GOOD_FINDING));
    // a directory where report.html should be makes its replacement fail, after the new texts were written
    await rm(join(dir, 'report.html'));
    await mkdir(join(dir, 'report.html'));
    const failed = await review(cwd, [dir, '--ingest', answer]);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toMatch(/^error: /);
    expect(await reportText(dir)).toBe(original);
    expect((await readdir(dir)).sort()).toEqual(['junit.xml', 'report.html', 'report.json', 'review', 'screenshots', 'snapshots', 'summary.md']);
    // control: the same ingest succeeds once report.html is a file again, and leaves no temporary file either
    await rm(join(dir, 'report.html'), { recursive: true });
    await writeFile(join(dir, 'report.html'), '<html></html>');
    expect((await review(cwd, [dir, '--ingest', answer])).code).toBe(0);
    expect((await readdir(dir)).sort()).toEqual(['junit.xml', 'report.html', 'report.json', 'review', 'screenshots', 'snapshots', 'summary.md']);
  });

  it('reads latest when no run is given', async () => {
    const { cwd, dir } = await ingestProject();
    const r = await review(cwd, ['--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    expect(r.code).toBe(0);
    expect(JSON.parse(await reportText(dir)).review.findings).toHaveLength(1);
  });

  describe('the URL of a finding and the reviewed list, against review/pack.json', () => {
    const OFFERED = 'http://localhost:3100/pricing';
    /** `ingestProject()` with the pack written first, as `smokejumper review <run>` writes it. */
    async function packedProject() {
      const p = await ingestProject();
      expect((await review(p.cwd, [p.dir])).code).toBe(0);
      return p;
    }

    it('refuses a URL the pack did not offer: exit 2, the JSON path on stderr, report.json byte for byte', async () => {
      const { cwd, dir, original } = await packedProject();
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf({ ...GOOD_FINDING, url: 'http://localhost:3100/pricing?other=1' }))]);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain('findings[0].url: not a URL the pack offered for route /pricing');
      expect(await reportText(dir)).toBe(original);
    });

    it('stores the finding with its URL, and takes a reviewed list, when the pack offered them (control for the refusal)', async () => {
      const { cwd, dir } = await packedProject();
      const answer = { ...answerOf({ ...GOOD_FINDING, url: OFFERED }), reviewed: [{ route: '/pricing', url: OFFERED, viewports: [375] }, { route: '/about' }] };
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answer)]);
      expect(r).toMatchObject({ code: 0, stderr: '' });
      expect(JSON.parse(await reportText(dir)).review.findings).toEqual([{ ...GOOD_FINDING, url: OFFERED }]);
    });

    it('refuses a reviewed width the pack does not hold, and says which widths it holds', async () => {
      const { cwd, dir, original } = await packedProject();
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { ...answerOf(), reviewed: [{ route: '/pricing', viewports: [768] }] })]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('reviewed[0].viewports[0]: not a width of the pack (375, 1440)');
      expect(await reportText(dir)).toBe(original);
    });

    it('reads the pack as the run left it: a route the pack left out is not a route of the pack', async () => {
      const p = await ingestProject();
      expect((await review(p.cwd, [p.dir, '--max-pages', '1'])).code).toBe(0);
      const r = await review(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, { ...answerOf(), reviewed: [{ route: '/about' }] })]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('reviewed[0].route: not a route of the pack');
    });

    it('without a pack.json, an answer that names a url or reviewed exits 2 and says to run review first; one that names neither is taken', async () => {
      const { cwd, dir, original } = await ingestProject();
      const named = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf({ ...GOOD_FINDING, url: OFFERED }))]);
      expect(named.code).toBe(2);
      expect(named.stderr).toContain('the answer names url or reviewed, and this run has no review pack; run smokejumper review <run> first');
      expect(await reportText(dir)).toBe(original);
      const plain = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING), 'plain.json')]);
      expect(plain.code).toBe(0);
    });

    it('a pack.json that is not JSON gives no pack', async () => {
      const { cwd, dir } = await ingestProject();
      await mkdir(join(dir, 'review'), { recursive: true });
      await writeFile(join(dir, 'review', 'pack.json'), '{ not json');
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, { ...answerOf(), reviewed: [{ route: '/pricing' }] })]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('this run has no review pack');
    });

    it('the answer example in pack.md has one reviewed entry and no url, and the pack of this run accepts it as written', async () => {
      const { cwd, dir } = await packedProject();
      const md = await packFiles(dir);
      const example = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(md)?.[1] ?? '');
      expect(example.reviewed).toHaveLength(1);
      expect(example.findings.some((f: Record<string, unknown>) => 'url' in f)).toBe(false);
      const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, example)]);
      expect(r).toMatchObject({ code: 0, stderr: '' });
    });
  });

  describe('an answer that is not accepted', () => {
    async function rejected(answer: unknown) {
      const p = await ingestProject();
      await review(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, answerOf(GOOD_FINDING))]);
      const reportBefore = await reportText(p.dir);
      const htmlBefore = await readFile(join(p.dir, 'report.html'), 'utf8');
      const r = await review(p.cwd, [p.dir, '--ingest', await writeAnswer(p.dir, answer, 'bad.json')]);
      return { ...p, r, unchanged: async () => (await reportText(p.dir)) === reportBefore && (await readFile(join(p.dir, 'report.html'), 'utf8')) === htmlBefore };
    }

    it('lists every error with its JSON path, exits 2 and leaves the report and the earlier review alone', async () => {
      const bad = [{ ...GOOD_FINDING, category: 'typo' }, GOOD_FINDING, { ...GOOD_FINDING, route: '/nowhere', viewport: 768, extra: 1 }];
      const { r, unchanged } = await rejected({ reviewer: {}, findings: bad });
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/^error: .*bad\.json is not a valid review answer/);
      expect(r.stderr).toContain('findings[0].category: ');
      expect(r.stderr).toContain('findings[2].extra: unknown key');
      expect(r.stderr).toContain('findings[2].route: "/nowhere" is not a route of this run\n');
      expect(r.stderr).toContain('findings[2].viewport: 768 is not a width of this run (widths: 375, 1440)');
      expect(await unchanged()).toBe(true);
    });

    it('lists the routes of the run once, however many findings name a wrong route', async () => {
      const wrong = ['/a', '/b', '/c'].map((route) => ({ ...GOOD_FINDING, route }));
      const { r } = await rejected({ reviewer: {}, findings: wrong });
      expect(r.code).toBe(2);
      expect(r.stderr.match(/routes of this run: /g)).toHaveLength(1);
      expect(r.stderr).toContain('\n  routes of this run: /about, /pricing\n');
      expect(r.stderr.match(/is not a route of this run/g)).toHaveLength(3);
    });

    it('rejects 201 findings with one error', async () => {
      const { r, unchanged } = await rejected({ reviewer: {}, findings: Array.from({ length: 201 }, () => GOOD_FINDING) });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('findings: ');
      expect(r.stderr.match(/\n {2}\S/g)).toHaveLength(1);
      expect(await unchanged()).toBe(true);
    });

    it('rejects malformed JSON', async () => {
      const { r, unchanged } = await rejected('{ "reviewer": ');
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/^error: .*bad\.json is not valid JSON/);
      expect(await unchanged()).toBe(true);
    });

    // JSON.parse puts a snippet of the input in its message; an answer path that points at a .env must not echo it
    it('does not echo any of a file that is not JSON: SECRET=abc stays out of stderr', async () => {
      const { r, dir, unchanged } = await rejected('SECRET=abc\nTOKEN=hunter2');
      expect(r.code).toBe(2);
      // the whole line: the file, and that it is not JSON; the run directory's own name holds "abc" (RUN_ID), so no substring check on it
      expect(r.stderr).toBe(`error: ${join(dir, 'review', 'bad.json')} is not valid JSON; write one JSON object (a quote inside a text is \\")\n`);
      expect(r.stderr).not.toContain('SECRET');
      expect(r.stderr).not.toContain('hunter2');
      expect(await unchanged()).toBe(true);
    });

    // V8 quotes the start of the file in its message: a file that holds the words of a position message must not be read as one
    it('does not take the position from the quoted snippet: a file that says "JSON at position 2" gets no line and column', async () => {
      const { r, dir } = await rejected('x JSON at position 2');
      expect(r.stderr).toBe(`error: ${join(dir, 'review', 'bad.json')} is not valid JSON; write one JSON object (a quote inside a text is \\")\n`);
    });

    it.each([
      ['a bad token on the second line', '{ "a": 1,\n  nope }', 'line 2, column 3'],
      ['text after the JSON', '{"a":1} x', 'line 1, column 9'],
      ['a file that ends too soon', '{\n"a":', 'line 2, column 5'],
    ])('says where a file that is not JSON goes wrong, by line and column only: %s', async (_name, text, place) => {
      const { r } = await rejected(text);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(new RegExp(`bad\\.json is not valid JSON \\(${place}\\); write one JSON object`));
    });

    it.each([['an array', '[]'], ['null', 'null'], ['a string', '"fine"']])('rejects %s as the answer', async (_name, text) => {
      const { r, unchanged } = await rejected(text);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('is not a valid review answer');
      expect(await unchanged()).toBe(true);
    });

    it('lists at most 50 errors and says how many more there are', async () => {
      const { r, unchanged } = await rejected({ reviewer: {}, findings: Array.from({ length: 60 }, () => ({ ...GOOD_FINDING, category: 'typo' })) });
      expect(r.code).toBe(2);
      expect(r.stderr.match(/\n {2}findings\[\d+\]\.category: /g)).toHaveLength(50);
      expect(r.stderr).toContain('and 10 more');
      expect(await unchanged()).toBe(true);
    });

    // redaction lengthens "?key=1" by 7 characters ("?key=REDACTED"), so the limits apply to the text as stored
    it('rejects a title that is 120 characters long before redaction and longer after, with a findings[i].title error', async () => {
      const title = `${'x'.repeat(113)} ?key=1`;
      expect(title).toHaveLength(120);
      const { r, unchanged } = await rejected({ reviewer: {}, findings: [{ ...GOOD_FINDING, title }] });
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/^error: .*bad\.json is not a valid review answer:\n {2}findings\[0\]\.title: /);
      expect(r.stderr).not.toContain('unexpected failure');
      expect(await unchanged()).toBe(true);
    });

    it('prints a control character of the answer as plain text, not as a new line', async () => {
      const { r } = await rejected({ reviewer: {}, findings: [{ ...GOOD_FINDING, route: '/x\n- injected line' }] });
      expect(r.code).toBe(2);
      expect(r.stderr).not.toContain('\n- injected line');
    });
  });

  it('exits 2 when the answer file does not exist, and changes nothing', async () => {
    const { cwd, dir, original } = await ingestProject();
    const r = await review(cwd, [dir, '--ingest', join(dir, 'review', 'nope.json')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`cannot read ${join(dir, 'review', 'nope.json')}`);
    expect(await reportText(dir)).toBe(original);
  });

  it('exits 2 and writes nothing when the run has no report.json', async () => {
    const cwd = await makeTempDir('sj-review-');
    await mkdir(join(cwd, 'empty'));
    const file = join(cwd, 'answer.json');
    await writeFile(file, JSON.stringify(answerOf(GOOD_FINDING)));
    const r = await review(cwd, [join(cwd, 'empty'), '--ingest', file]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`no report.json in ${join(cwd, 'empty')}`);
    expect(await readdir(join(cwd, 'empty'))).toEqual([]);
  });

  it.each([['--max-pages', '3'], ['--widths', '375']])('--ingest with %s exits 2 and changes nothing', async (flag, value) => {
    const { cwd, dir, original } = await ingestProject();
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING)), flag, value]);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: --ingest cannot be combined with ${flag}: it attaches an answer, it does not build a pack\n`);
    expect(await reportText(dir)).toBe(original);
  });

  it('--ingest with both pack flags names both', async () => {
    const { cwd, dir, original } = await ingestProject();
    const r = await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING)), '--max-pages', '3', '--widths', '375']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--ingest cannot be combined with --max-pages');
    expect(r.stderr).toContain('--ingest cannot be combined with --widths');
    expect(await reportText(dir)).toBe(original);
  });

  it('keeps findings.schema.json equal to the schema the answer is checked against', async () => {
    const { cwd, dir } = await ingestProject();
    await review(cwd, [dir]);
    await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    const { properties, ...rest } = JSON.parse(await readFile(join(dir, 'review', 'findings.schema.json'), 'utf8')) as { properties: Record<string, unknown> };
    const { specUpdates, ...otherProperties } = properties;
    // the review part is the schema the answer is checked against; specUpdates is the one added property (D332)
    expect(specUpdates).toMatchObject({ type: 'array', maxItems: 200 });
    expect({ ...rest, properties: otherProperties }).toEqual(schemaWithoutInstructions());
  });

  it('accepts the report it wrote: a second review of the same run still builds the pack', async () => {
    const { cwd, dir } = await ingestProject();
    await review(cwd, [dir, '--ingest', await writeAnswer(dir, answerOf(GOOD_FINDING))]);
    expect((await review(cwd, [dir])).code).toBe(0);
  });
});
