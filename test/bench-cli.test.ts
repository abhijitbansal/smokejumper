import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { STEPS } from '../bench/steps';
import { newFolder, put, SCORING } from './helpers/bench-scoring';
import { root } from './helpers/cli-docs';

const exec = promisify(execFile);
interface Ended {
  code: number;
  out: string;
  err: string;
}
async function bench(...args: string[]): Promise<Ended> {
  try {
    const { stdout, stderr } = await exec(process.execPath, [join(root, 'bench', 'bench.ts'), ...args]);
    return { code: 0, out: stdout, err: stderr };
  } catch (e) {
    const failed = e as { code: number; stdout: string; stderr: string };
    return { code: failed.code, out: failed.stdout, err: failed.stderr };
  }
}

const labels = (row: boolean) => ({
  rows: row ? [{ id: 'alpha-r01', label: 'real', defect: 1001 }] : [],
  pool: [
    { id: 'R001', label: 'real', defect: 1, code: false },
    { id: 'N001', label: 'real', defect: 2, code: false, explained: true },
  ],
  blind: [
    { list: 'A', item: 'A1', ids: ['R001'], severity: 'high' },
    { list: 'B', item: 'B1', ids: [], severity: 'low' },
  ],
  clarity: { X: [2, 2, 2, 2, 2], Y: [3, 3, 3, 3, 3] },
});

/** A finished sitting over two invented sites: everything but the seals of the labels. */
function sitting(): string {
  const folder = newFolder();
  put(folder, 'scoring.json', { ...SCORING, repeats: [] });
  const finding = (groupKey: string) => ({ groupKey, source: 'links', message: groupKey, status: 'new', gating: true, route: '/' });
  for (const site of ['alpha', 'beta']) {
    for (const build of ['b987', 'b990']) {
      for (const id of ['20270101-000000-aaaa', '20270102-000000-bbbb']) {
        put(folder, `runs/${site}/${build}/.smokejumper/runs/full/${id}/report.json`, { findings: site === 'alpha' ? [finding(`key-${build}`)] : [], pages: [{}], summary: { exitCode: 1 } });
      }
    }
    put(folder, `review/${site}/pool.json`, { site, ai: [{ id: 'R001' }], anomaly: [{ id: 'N001' }], code: [] });
    put(folder, `review/${site}/rows.json`, site === 'alpha' ? [{ id: 'alpha-r01' }] : []);
    put(folder, `review/${site}/blind-A.md`, '# Blind list A\n\n- A1. one problem\n');
    put(folder, `review/${site}/blind-B.md`, '# Blind list B\n\n- B1. another problem\n');
    for (const who of ['A', 'B']) put(folder, `labels/${who}/${site}.json`, labels(site === 'alpha'));
  }
  put(folder, 'review/setup.json', [{ id: 'S001', text: 'a note' }]);
  for (const who of ['A', 'B']) put(folder, `labels/${who}/setup.json`, { notes: [{ id: 'S001', kind: 'tool', obstacle: [1] }], obstacles: [{ n: 1, name: 'one', weight: 3 }] });
  const both = ['before', 'after'];
  const letters = { X: 'before', Y: 'after' };
  put(folder, 'lead/sealed/key.json', {
    letters: { alpha: letters, beta: letters },
    findings: { alpha: { R001: both, N001: both, 'alpha-r01': ['after'] }, beta: { R001: both, N001: both } },
    rows: { alpha: { 'alpha-r01': 'key-b990' }, beta: {} },
    notes: { S001: { site: 'alpha', variant: 'before' } },
  });
  const known = [{ site: 'alpha', groupKey: 'key-b987', label: 'trivial', defect: 1 }];
  put(folder, 'lead/sealed/ledger.json', { A: known, B: known });
  put(folder, 'lead/gone/gone.json', []);
  put(folder, 'lead/sealed/scoring.json', readFileSync(join(folder, 'scoring.json'), 'utf8'));
  return folder;
}

async function sealAll(folder: string): Promise<void> {
  for (const role of ['before', 'after']) expect(await bench('freeze', folder, role)).toMatchObject({ code: 0 });
  for (const what of ['material', 'lead', 'gone', 'A', 'B']) expect(await bench('seal', folder, what)).toMatchObject({ code: 0 });
}

describe('bench', () => {
  it('without a command lists the commands and ends with 2', async () => {
    const { code, err } = await bench();
    expect(code).toBe(2);
    for (const command of ['check', 'seal', 'score']) expect(err).toContain(`  ${command} <folder>`);
  });
  it('names an unknown command, and a folder that is missing', async () => {
    expect(await bench('scroe', '/x')).toMatchObject({ code: 2, err: expect.stringContaining('unknown command "scroe"') });
    expect(await bench('score')).toMatchObject({ code: 2, err: expect.stringContaining('score needs the private folder of the scoring') });
  });

  it('scores a sitting with a summary only when the second answers are sealed, and prints them beside the score', async () => {
    const folder = sitting();
    for (const site of ['alpha', 'beta']) put(folder, `lead/sealed/shown/${site}/Y/crawl/summary.md`, 'with it');
    await sealAll(folder);
    expect(await bench('score', folder)).toMatchObject({ code: 1, err: expect.stringContaining('the seal "shown" does not hold') });
    expect(await bench('show', folder)).toMatchObject({ code: 0 });
    expect(await bench('check', folder, 'A')).toMatchObject({ code: 1, out: expect.stringContaining('shown: there is no file alpha.json') });
    for (const who of ['A', 'B']) {
      for (const site of ['alpha', 'beta']) put(folder, `labels-shown/${who}/${site}.json`, { clarityShown: { Y: [3, 3, 3, 3, 2] } });
      expect(await bench('seal', folder, `shown-${who}`)).toMatchObject({ code: 0 });
    }
    const { code, out } = await bench('score', folder);
    expect(code).toBe(0);
    expect(out).toMatch(/part 4 with the summary shown.*none.*14/);
  }, 60_000);

  it('scores a sealed sitting and prints both ways of counting', async () => {
    const folder = sitting();
    await sealAll(folder);
    const { code, out } = await bench('score', folder);
    expect(code).toBe(0);
    // before: must fix trivial (9), one list of two (10), AI 15, clarity 10, runs 10, setup 10 - 15/9
    expect(out).toContain('| **every row counts** | **62.3** | **90.0** | **62.3** | **90.0** |');
    expect(out).toContain('| 1 findings are true (30) | 9.0 | 30.0 | 9.0 | 30.0 |');
    expect(out).toContain('parts 1 to 5: no difference shown (+15.5 a site, p = 0.500)');
    expect(out).toContain('0 listed problems are fixed by their site');
    expect(JSON.parse(readFileSync(join(folder, 'lead', 'figures.json'), 'utf8')).reviewers.A.after.every.total).toBe('90.0');
  });

  it.each([['A', 'labels/A/alpha.json'], ['lead', 'lead/sealed/key.json']])('refuses to score when a file behind the seal %s was changed', async (what, file) => {
    const folder = sitting();
    await sealAll(folder);
    writeFileSync(join(folder, file), `${readFileSync(join(folder, file), 'utf8')} `);
    const { code, err, out } = await bench('score', folder);
    expect([code, out]).toEqual([1, '']);
    expect(err).toContain(`the seal "${what}" does not hold: ${file.split('/').pop()} changed`);
  });

  it('refuses to score when a report or the scoring itself changed after the lay-out', async () => {
    const folder = sitting();
    await sealAll(folder);
    const file = 'runs/alpha/b990/.smokejumper/runs/full/20270102-000000-bbbb/report.json';
    const report = readFileSync(join(folder, file), 'utf8');
    writeFileSync(join(folder, file), `${report} `);
    expect(await bench('score', folder)).toMatchObject({ code: 1, out: '', err: expect.stringContaining('the reports of the build after are not as they were frozen: alpha/b990/') });
    writeFileSync(join(folder, file), report);
    writeFileSync(join(folder, 'scoring.json'), `${readFileSync(join(folder, 'scoring.json'), 'utf8')} `);
    expect(await bench('score', folder)).toMatchObject({ code: 1, out: '', err: expect.stringContaining('scoring.json changed since the lay-out') });
  });

  it('seals no list of fixed problems that names an unknown one', async () => {
    const folder = sitting();
    put(folder, 'lead/gone/gone.json', [{ site: 'alpha', list: 'A', item: 'A9', why: 'x' }, { site: 'alpha', list: 'A', item: 'A1', why: 'x' }, { site: 'alpha', list: 'A', item: 'A1', why: 'x' }]);
    expect(await bench('seal', folder, 'gone')).toMatchObject({ code: 1, err: expect.stringContaining('gone: alpha A A9 is in no blind list\n  gone: alpha A A1 stands twice') });
  });

  it('seals no labels before the list of fixed problems is sealed', async () => {
    expect(await bench('seal', sitting(), 'A')).toMatchObject({ code: 1, err: expect.stringContaining('seal "gone" first') });
  });

  it.each([[['crawl', 'https://x.example']], [['run']], [['plan', '--pack', '/']], [['plan', '/']], [['spec', 'accept', 'x']], [['review', 'x', '--cwd', '/']], [['review', '--config=/x']], [['report', 'x']], [['report', '--print', '--live']], [['report', '--print', '--zip=/x', '--force']]])('lets a site agent not run %j', async (command) => {
    expect(await bench('tool', sitting(), 'alpha', 'after', ...command)).toMatchObject({ code: 2, err: expect.stringContaining('is not for a site agent') });
  });

  it('says when a freeze compared the build before with nothing', async () => {
    const folder = sitting();
    expect(await bench('freeze', folder, 'before')).toMatchObject({ code: 0, out: expect.stringContaining('builds.before.frozen is not set, so nothing says that these runs are still those of the earlier scoring') });
  });

  it('freezes no build with a stored answer, which could not be read anew afterwards', async () => {
    const folder = sitting();
    const run = 'runs/beta/b990/.smokejumper/runs/full/20270102-000000-bbbb/report.json';
    const report = (storedAnswers: object[]) => ({ findings: [], pages: [{}], summary: { exitCode: 0 }, review: { findings: [], storedAnswers } });
    put(folder, run, report([{ job: 'review/visual-2.md' }]));
    expect(await bench('freeze', folder, 'after')).toMatchObject({ code: 1, err: expect.stringContaining('beta: a picture job of the reviewed crawl of the build after has a stored answer (review/visual-2.md)') });
    expect(existsSync(join(folder, 'frozen-after.sha256'))).toBe(false);
    put(folder, run, report([]));
    expect(await bench('freeze', folder, 'after')).toMatchObject({ code: 0 });
  });

  it('freezes no build that the scoring lacks', async () => {
    const folder = sitting();
    const { builds, ...rest } = JSON.parse(readFileSync(join(folder, 'scoring.json'), 'utf8'));
    put(folder, 'scoring.json', { ...rest, builds: { after: builds.after } });
    expect(await bench('freeze', folder, 'before')).toMatchObject({ code: 1, err: 'this scoring has no build "before"\n' });
  });

  it('gives the load of the other sites when one refused', async () => {
    const folder = sitting();
    put(folder, 'refused/alpha', 'x');
    const { err, code } = await bench('load', folder);
    expect(code).toBe(1);
    expect(err).toContain('alpha refused. Take it out of scoring.json (README.md, step 2)');
    expect(err).toContain('beta: a crawl holds no page load');
  });

  it('writes no ledger into a git repository', async () => {
    const folder = sitting();
    await sealAll(folder);
    expect(await bench('ledger', folder, join(root, 'next.json'))).toMatchObject({ code: 1, err: expect.stringContaining('is inside a git repository') });
  });

  it('refuses to score before the labels are sealed', async () => {
    const folder = sitting();
    await bench('seal', folder, 'material');
    await bench('seal', folder, 'lead');
    for (const role of ['before', 'after']) await bench('freeze', folder, role);
    expect(await bench('score', folder)).toMatchObject({ code: 1, out: '', err: expect.stringContaining('the seal "gone" does not hold: there is no seal gone.sha256') });
  });

  it.each([['a third crawl', 3], ['one crawl', 1]])('refuses to score a build with %s, because two count', async (_, crawls) => {
    const folder = sitting();
    const runs = 'runs/beta/b990/.smokejumper/runs/full';
    if (crawls === 3) put(folder, `${runs}/20270103-000000-cccc/report.json`, { findings: [], pages: [], summary: { exitCode: 0 } });
    else rmSync(join(folder, runs, '20270102-000000-bbbb'), { recursive: true });
    await sealAll(folder);
    expect(await bench('score', folder)).toMatchObject({ code: 1, out: '', err: expect.stringContaining(`beta: the build after has ${crawls} finished crawls; the two that count are needed`) });
  });

  it('writes the labels that the next sitting starts from, once', async () => {
    const folder = sitting();
    const next = join(folder, 'next-ledger.json');
    expect(await bench('ledger', folder, next)).toMatchObject({ code: 1, err: expect.stringContaining('the seal "material" does not hold') });
    await sealAll(folder);
    expect(await bench('ledger', folder, next)).toMatchObject({ code: 0 });
    expect(JSON.parse(readFileSync(next, 'utf8')).A).toEqual([
      { site: 'alpha', groupKey: 'key-b987', label: 'trivial', defect: 1 },
      { site: 'alpha', groupKey: 'key-b990', label: 'real', defect: 1001 },
    ]);
    expect(await bench('ledger', folder, next)).toMatchObject({ code: 1, err: expect.stringContaining('EEXIST') });
  });

  /** The same sitting, laid out with the steps of rubric 2: a log for every agent, and a step on every obstacle. */
  function stepped(but: { scoring?: object; drop?: string; step?: string } = {}): string {
    const folder = sitting();
    const scoring = { ...JSON.parse(readFileSync(join(folder, 'scoring.json'), 'utf8')), ...but.scoring };
    put(folder, 'scoring.json', scoring);
    put(folder, 'lead/sealed/scoring.json', readFileSync(join(folder, 'scoring.json'), 'utf8'));
    put(folder, 'review/steps.json', STEPS);
    const run = '.smokejumper/runs';
    const commands = ['crawl x', 'plan --pack /', `review ${run}/full/a`, `review ${run}/full/a --ingest a.json`, `analyze ${run}/full/a`, `analyze ${run}/full/a --ingest a.json`, 'plan --ingest a.json', 'run', `review ${run}/specrun/a`, `review ${run}/specrun/a --ingest a.json`];
    for (const site of ['alpha', 'beta']) {
      for (const [build, role] of [['b987', 'before'], ['b990', 'after']]) {
        const lines = commands.filter((args) => !(site === 'beta' && role === 'after' && args === but.drop)).map((args) => `${site} ${role} exit=0 secs=1 at=2027-01-01T00:00:00.000Z run=- args=${args}`);
        put(folder, `runs/${site}/${build}/commands.log`, `${lines.join('\n')}\n`);
      }
    }
    for (const who of ['A', 'B']) put(folder, `labels/${who}/setup.json`, { notes: [{ id: 'S001', kind: 'tool', obstacle: [1] }], obstacles: [{ n: 1, name: 'one', weight: 3, ...(but.step === 'left out' ? {} : { step: but.step ?? 'crawl' }) }] });
    return folder;
  }

  it('prints part 6 of rubric 2 and its total beside rubric 1', async () => {
    const folder = stepped();
    await sealAll(folder);
    const { code, out, err } = await bench('score', folder);
    expect([code, err]).toEqual([0, '']);
    expect(out).toContain('| **every row counts** | **62.3** | **90.0** | **62.3** | **90.0** |');
    // the note of alpha before stands for an obstacle at the crawl: 1 of 2 agents there
    expect(out).toContain('| part 6 of rubric 2 (10) | 9.5 | 10.0 | 9.5 | 10.0 |');
    expect(out).toContain('| total of rubric 2, every row counts | 63.5 | 90.0 | 63.5 | 90.0 |');
    expect(out).toContain('| crawl | 1/2 | 2/2 |');
  });

  it('prints setup by real difficulty beside the score, and changes no total of rubric 1', async () => {
    const folder = stepped();
    put(folder, 'review/blocked.json', { blocked: 'x' });
    for (const who of ['A', 'B']) put(folder, `labels/${who}/setup.json`, { notes: [{ id: 'S001', kind: 'tool', obstacle: [1] }], obstacles: [{ n: 1, name: 'one', weight: 3, step: 'crawl', blocked: who === 'A' }] });
    await sealAll(folder);
    const { code, out } = await bench('score', folder);
    expect(code).toBe(0);
    expect(out).toContain('| **every row counts** | **62.3** | **90.0** | **62.3** | **90.0** |');
    expect(out).toContain('| setup by real difficulty (10) | 8.3 | 10.0 | 10.0 | 10.0 |');
    expect(out).toContain('| total with it, every row counts | 62.3 | 90.0 | 64.0 | 90.0 |');
    expect(out).toContain('- Blocked somebody, reviewer A, build before: one');
  });

  it('prints rubric 3 as the headline above rubric 1, and says what the release misses', async () => {
    const folder = stepped();
    put(folder, 'review/blocked.json', { blocked: 'x' });
    for (const who of ['A', 'B']) put(folder, `labels/${who}/setup.json`, { notes: [{ id: 'S001', kind: 'tool', obstacle: [1] }], obstacles: [{ n: 1, name: 'one', weight: 3, step: 'crawl', blocked: who === 'A' }] });
    await sealAll(folder);
    const { code, out } = await bench('score', folder);
    expect(code).toBe(0);
    const [headline, old] = [out.indexOf('## Rubric 3, the headline'), out.indexOf('## Rubric 1, the old total')];
    expect([headline, old > headline]).toEqual([0, true]);
    // one agent of two met an obstacle of weight 3 that blocked it, by reviewer A alone
    expect(out.slice(0, old)).toContain('| 6 setup is easy, per agent (10) | 8.5 | 10.0 | 10.0 | 10.0 |');
    expect(out.slice(old)).toContain('| **every row counts** | **62.3** | **90.0** | **62.3** | **90.0** |');
    expect(out).toContain('Release condition (D657): not met. no clear gain over the build before');
  });

  it('keeps rubric 1 as the headline for a sitting that does not say who was blocked', async () => {
    const folder = stepped();
    await sealAll(folder);
    const { out } = await bench('score', folder);
    expect(out).not.toContain('Rubric 3');
    expect(out.startsWith('| Part (points) |')).toBe(true);
  });

  it('refuses the figure of rubric 2 when a log lacks a step, says which, and prints rubric 1', async () => {
    const folder = stepped({ drop: 'plan --ingest a.json' });
    await sealAll(folder);
    const { code, out, err } = await bench('score', folder);
    expect(code).toBe(1);
    expect(err).toContain('rubric 2 has no figure for the build after: commands.log holds no command for beta after: drafts taken in');
    expect(out).toContain('| **every row counts** | **62.3** | **90.0** | **62.3** | **90.0** |');
    expect(out).toContain('| part 6 of rubric 2 (10) | 9.5 | no figure | 9.5 | no figure |');
  });

  it('seals no labels of this sitting that give an obstacle no step', async () => {
    const folder = stepped({ step: 'left out' });
    await bench('seal', folder, 'gone');
    expect(await bench('check', folder, 'A')).toMatchObject({ code: 1, out: expect.stringContaining('setup: the obstacle 1 has no step') });
    expect(await bench('seal', folder, 'A')).toMatchObject({ code: 1 });
  });

  it('says nothing of rubric 2 or of ideas for a sitting that has neither', async () => {
    const folder = sitting();
    await sealAll(folder);
    const { out } = await bench('score', folder);
    expect(out).not.toMatch(/rubric 2|idea|proves no gain/i);
  });

  it('prints the share of the usability ideas that are real, beside the score', async () => {
    const folder = sitting();
    put(folder, 'review/alpha/pool.json', { site: 'alpha', ai: [{ id: 'R001' }], anomaly: [{ id: 'N001' }], code: [], idea: [{ id: 'I001' }, { id: 'I002' }] });
    const key = JSON.parse(readFileSync(join(folder, 'lead/sealed/key.json'), 'utf8'));
    Object.assign(key.findings.alpha, { I001: ['after'], I002: ['after'] });
    put(folder, 'lead/sealed/key.json', key);
    for (const who of ['A', 'B']) put(folder, `labels/${who}/alpha.json`, { ...labels(true), ideas: [{ id: 'I001', label: 'real' }, { id: 'I002', label: who === 'A' ? 'trivial' : 'real' }] });
    await sealAll(folder);
    const { code, out } = await bench('score', folder);
    expect(code).toBe(0);
    expect(out).toContain('Usability ideas of the build after that are real, beside the score: A 1 of 2 (50 percent), B 2 of 2 (100 percent).');
    expect(out).not.toContain('ideas of the build before');
    expect(out).toContain('| **every row counts** | **62.3** | **90.0** | **62.3** | **90.0** |');
  });

  it('says of a small check that it proves no gain, and takes no label from it', async () => {
    const folder = stepped({ scoring: { smallCheck: true } });
    await sealAll(folder);
    const { code, out } = await bench('score', folder);
    expect(code).toBe(0);
    expect(out.split('\n')[0]).toContain('A small check, not a score: it proves no gain');
    const next = join(folder, 'next-ledger.json');
    expect(await bench('ledger', folder, next)).toMatchObject({ code: 1, err: expect.stringContaining('a small check hands no label on') });
    expect(existsSync(next)).toBe(false);
  });

  it('runs a build on a site and gives back its exit code', async () => {
    const folder = sitting();
    put(folder, 'tools/b990/node_modules/smokejumper/dist/cli.js', 'console.log(process.argv.slice(4).join(" ")); process.exit(3);');
    expect(await bench('tool', folder, 'alpha', 'after', 'review', '--max-pages', '8')).toMatchObject({ code: 3, out: expect.stringContaining('exit 3') });
    expect(readFileSync(join(folder, 'runs/alpha/b990/last-review.out'), 'utf8')).toBe('review --max-pages 8\n');
  });

  it.each([
    [['crawl', 'between'], 'build: "between" is not known; accepted: before, after'],
    [['crawl', 'after', 'gamma'], 'site: "gamma" is not known; accepted: alpha, beta'],
    [['tool', 'alpha', 'after'], 'tool needs a command of smokejumper'],
    [['ledger'], 'ledger needs the file to write'],
    [['score', 'now'], 'score takes no "now"'],
  ])('refuses %j', async ([command, ...args], message) => {
    expect(await bench(command!, sitting(), ...args)).toMatchObject({ code: 2, err: expect.stringContaining(message) });
  });

  it('refuses to seal labels that are not complete, and says what is missing', async () => {
    const folder = sitting();
    put(folder, 'labels/B/beta.json', { ...labels(false), pool: [] });
    await bench('seal', folder, 'gone');
    expect(await bench('check', folder, 'B')).toMatchObject({ code: 1, out: expect.stringContaining('beta: pool: R001 has no label') });
    expect(await bench('seal', folder, 'B')).toMatchObject({ code: 1, err: expect.stringContaining('beta: pool: R001 has no label') });
    expect(await bench('check', folder, 'A')).toMatchObject({ code: 0, out: expect.stringContaining('A: complete') });
  });
});
