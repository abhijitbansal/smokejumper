import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding, Report } from '@smokejumper/core';
import { runCli } from '../src/program';
import { storedReview } from '../src/commands/review-stored';
import type { PackedJudge } from '../src/commands/review-judge';
import { fakeIo } from './fake-io';
import { gatingFinding, pg, project, report } from './review-shared';
import { withoutMissing } from './attached-line';

// The AI summary through the command as typed (D541): what is stored, where it shows, and what stays as it was.

const code = (id: string, over: Partial<Finding> = {}): Finding => ({ ...gatingFinding(), id, fingerprint: id.padEnd(64, '0'), groupKey: id, source: 'console', status: 'new', gating: false, severity: 'high', details: {}, message: `message ${id}`, ...over });
const MUST = code('aaaaaaaaaaa1', { gating: true });
const FINDINGS = [code('aaaaaaaaaaa2'), MUST, code('aaaaaaaaaaa3', { route: '/about', groupKey: 'aaaaaaaaaaa2' }), code('aaaaaaaaaaa4', { status: 'suppressed' })];
const TYPO = { route: '/pricing', category: 'wording', severity: 'low', confidence: 'low', title: 'A typo', detail: 'd', evidence: 'e' };
const SUMMARY = [
  { text: 'Fix the form first.', findings: [MUST.id] },
  { text: 'One label is missing on 2 pages.', findings: ['aaaaaaaaaaa2'] },
  { text: 'Then mend a typo.', findings: ['answer.json#0'] },
];

async function run(findings: Finding[] = FINDINGS) {
  const p = await project(report([pg('/pricing', 1440), pg('/about', 1440)], findings));
  const cli = async (...args: string[]) => {
    const f = fakeIo(p.cwd);
    const exit = await runCli(['review', p.dir, ...args], f.io);
    return { exit, stdout: f.stdout(), stderr: withoutMissing(f.stderr()) };
  };
  expect((await cli('--quiet')).exit).toBe(0);
  await mkdir(join(p.dir, 'review'), { recursive: true });
  await writeFile(join(p.dir, 'summary.md'), '## smokejumper: FAIL\n\nThe sentence.\n\nThe rest.\n');
  await writeFile(join(p.dir, 'junit.xml'), '<testsuites/>');
  const answer = async (rest: Record<string, unknown>): Promise<string> => {
    const file = join(p.dir, 'review', 'answer.json');
    await writeFile(file, JSON.stringify({ reviewer: {}, findings: [TYPO], ...rest }));
    return file;
  };
  const read = (name: string): Promise<string> => readFile(join(p.dir, name), 'utf8');
  return { ...p, cli, answer, read, stored: async () => JSON.parse(await read('report.json')) as Report };
}

describe('review --ingest with a summary', () => {
  it('prints it after what it attached, on stderr, and only the path on stdout', async () => {
    const r = await run();
    const { exit, stdout, stderr } = await r.cli('--ingest', await r.answer({ summary: SUMMARY }));
    expect([exit, stdout]).toEqual([0, `${join(r.dir, 'report.html')}\n`]);
    expect(stderr.split('\n').slice(1)).toEqual(['AI summary (advisory):', '- Fix the form first. (1 must fix)', '- One label is missing on 2 pages. (1 should fix)', '- Then mend a typo. (1 AI suggestion)', '']);
  });

  it('prints nothing of it with --quiet, or when the answer has none', async () => {
    const r = await run();
    expect((await r.cli('--ingest', await r.answer({ summary: SUMMARY }), '--quiet')).stderr).toBe('');
    expect((await r.cli('--ingest', await r.answer({}))).stderr).not.toContain('AI summary');
  });

  it('stores it, shows it in the page and in summary.md, and changes no count, no exit code and no junit.xml', async () => {
    const r = await run();
    const before = await r.stored();
    await r.cli('--ingest', await r.answer({ summary: SUMMARY }));
    const { review, ...rest } = await r.stored();
    expect(review?.summary).toEqual([
      { text: 'Fix the form first.', findings: [MUST.id], review: [] },
      { text: 'One label is missing on 2 pages.', findings: ['aaaaaaaaaaa2'], review: [] },
      { text: 'Then mend a typo.', findings: [], review: [0] },
    ]);
    expect(rest).toEqual(before);
    expect(await r.read('junit.xml')).toBe('<testsuites/>');
    expect(await r.read('report.html')).toContain('data-part="ai-summary"');
    expect(await r.read('summary.md')).toMatch(/^## smokejumper: FAIL\n\nThe sentence\.\n\n<!-- smokejumper:review:start -->\n<!-- smokejumper:summary:start -->[^]*<!-- smokejumper:review:end -->\n\nThe rest\.\n$/);
  });

  it('goes with the review that replaces it', async () => {
    const r = await run();
    await r.cli('--ingest', await r.answer({ summary: SUMMARY }));
    await r.cli('--ingest', await r.answer({}));
    expect((await r.stored()).review).not.toHaveProperty('summary');
    for (const name of ['summary.md', 'report.html']) expect(await r.read(name)).not.toContain('smokejumper:summary');
  });

  it('refuses a wrong one with exit 2, names the bullet, and writes nothing', async () => {
    const r = await run();
    const before = await r.read('report.json');
    const { exit, stderr } = await r.cli('--ingest', await r.answer({ summary: [SUMMARY[0], { text: '3 problems.', findings: ['aaaaaaaaaaa2', 'answer.json#4'] }, SUMMARY[2]] }));
    expect(exit).toBe(2);
    expect(stderr).toContain('answer.json: summary[1].findings[1]: "answer.json#4" is no finding of these files');
    expect(await r.read('report.json')).toBe(before);
  });

  it('masks a secret in a bullet everywhere, and drops what a terminal would act on', async () => {
    const r = await run();
    const secret = 'https://ci:hunter2secret@shop.example/';
    const { exit, stdout, stderr } = await r.cli('--ingest', await r.answer({ summary: [{ text: `Fix \u001b[m\u202Eit at ${secret}\n::error::x`, findings: [MUST.id] }, ...SUMMARY.slice(1)] }));
    expect(exit).toBe(0);
    expect(`${stdout}${stderr}${await r.read('report.json')}${await r.read('report.html')}${await r.read('summary.md')}`).not.toContain('hunter2secret');
    expect(stderr).not.toMatch(/[\u001b\u202e]|^::error/m);
    expect(stderr).toContain('- Fix ');
  });
});

describe('a problem that fails the run and that no bullet names (D591)', () => {
  const OTHER = code('bbbbbbbbbbb1', { gating: true, route: '/about' });
  const NAMED = /^Also fails the run, not in this summary: .+ \(bbbbbbbbbbb1\)$/m;

  it('is named under the printed summary, with its id, and by --check', async () => {
    const r = await run([...FINDINGS, OTHER]);
    const file = await r.answer({ summary: SUMMARY });
    expect((await r.cli('--ingest', file, '--check')).stdout).toMatch(NAMED);
    const { exit, stderr } = await r.cli('--ingest', file);
    expect(exit).toBe(0);
    expect(stderr.split('\n').slice(-3)).toEqual(['- Then mend a typo. (1 AI suggestion)', expect.stringMatching(NAMED), '']);
  });

  it('is not named when a bullet names it (control)', async () => {
    const r = await run([...FINDINGS, OTHER]);
    const file = await r.answer({ summary: [{ text: 'Fix both forms first.', findings: [MUST.id, OTHER.id] }, ...SUMMARY.slice(1)] });
    expect((await r.cli('--ingest', file, '--check')).stdout).not.toContain('not in this summary');
    expect((await r.cli('--ingest', file)).stderr).not.toContain('not in this summary');
  });
});

describe('review --ingest --check', () => {
  it('lists the problems of the code checks under the names a summary takes, the worst first, and says that a summary is missing', async () => {
    const r = await run();
    const { stdout } = await r.cli('--ingest', await r.answer({}), '--check');
    expect(stdout.split('\n')).toEqual([
      'answer.json#0  low  /pricing  A typo',
      '',
      'problems of the code checks:',
      'aaaaaaaaaaa1  must fix  /pricing  message aaaaaaaaaaa1',
      'aaaaaaaaaaa2  should fix  /pricing and 1 more page  message aaaaaaaaaaa2',
      '',
      'answer.json: 1 finding (1 low); names no model',
      'no summary yet: when the findings are settled, add "summary" to answer.json, 3 to 5 bullets that name findings of these lists',
      'the files are valid: 1 finding would be attached; nothing was written',
      '',
    ]);
  });

  it('counts the bullets of a summary, and refuses a wrong one', async () => {
    const r = await run();
    expect((await r.cli('--ingest', await r.answer({ summary: SUMMARY }), '--check')).stdout).toContain('\nsummary: 3 bullets\n');
    expect((await r.cli('--ingest', await r.answer({ summary: SUMMARY.slice(1) }), '--check')).exit).toBe(2);
  });

  it('gives a card the name and the pages that a bullet can use, when a finding of it is ignored', async () => {
    const r = await run([MUST, code('aaaaaaaaaaa5', { status: 'suppressed', groupKey: 'both', severity: 'critical' }), code('aaaaaaaaaaa6', { groupKey: 'both', route: '/about' })]);
    const { stdout } = await r.cli('--ingest', await r.answer({}), '--check');
    expect(stdout).toContain('\naaaaaaaaaaa6  should fix  /about  message');
    expect(stdout).not.toContain('aaaaaaaaaaa5');
  });

  it('prints no line for an id that is none', async () => {
    const r = await run([MUST, code('::error::x')]);
    const { exit, stdout } = await r.cli('--ingest', await r.answer({}), '--check');
    expect([exit, stdout.includes('::error')]).toEqual([0, false]);
  });

  it('names 40 problems and counts the rest', async () => {
    const r = await run(Array.from({ length: 43 }, (_, i) => code(`bbbbbbbbbb${String(i).padStart(2, '0')}`)));
    const { stdout } = await r.cli('--ingest', await r.answer({}), '--check');
    expect(stdout.match(/^bbbbbbbbbb\d\d /gm)).toHaveLength(40);
    expect(stdout).toContain('\nand 3 more, in report.json\n');
  });
});

describe('a judge-only review', () => {
  it('keeps the summary of the review before it, with the findings that it names', () => {
    const earlier = { kind: 'pages', findings: [TYPO], summary: [{ text: 'x', findings: [], review: [0] }] };
    const packed = { judgeOnly: true, entries: [], known: [] } as unknown as PackedJudge;
    expect(storedReview({ review: earlier }, packed, { reviewer: {}, findings: [] })).toMatchObject({ findings: earlier.findings, summary: earlier.summary });
  });
});
