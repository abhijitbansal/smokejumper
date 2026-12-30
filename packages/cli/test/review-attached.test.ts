import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/program';
import { withoutEstimate } from './attached-line';
import { fakeIo } from './fake-io';
import { answerOf, withPack } from './review-refresh-shared';
import { pg, project, report } from './review-shared';

/** The command as typed, with every line of stderr but those of the estimate (the shared helpers leave the attached line out too). */
async function review(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['review', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: withoutEstimate(f.stderr()) };
}

const FINDING = { route: '/pricing', category: 'wording', severity: 'low', confidence: 'low', title: 'A typo', detail: 'd', evidence: 'e' };

/** A run with an answer file of `findings` findings, not attached yet. */
async function answered(findings: number) {
  const p = await project(report([pg('/pricing', 1440)]));
  await mkdir(join(p.dir, 'review'), { recursive: true });
  const file = join(p.dir, 'review', 'answer.json');
  await writeFile(file, JSON.stringify({ reviewer: {}, findings: Array.from({ length: findings }, (_, i) => ({ ...FINDING, title: `Typo ${i}` })) }));
  return { ...p, file };
}

describe('review --ingest says what it attached (D441)', () => {
  it.each([
    [0, 'attached 0 findings\n'],
    [1, 'attached 1 finding (1 low)\n'],
    [21, 'attached 21 findings (21 low)\n'],
  ])('for %i findings, on stderr, so stdout stays the path alone', async (n, line) => {
    const { cwd, dir, file } = await answered(n);
    expect(await review(cwd, [dir, '--ingest', file])).toEqual({ code: 0, stderr: line, stdout: `${join(dir, 'report.html')}\n` });
  });

  it('says nothing with --quiet', async () => {
    const { cwd, dir, file } = await answered(1);
    expect(await review(cwd, [dir, '--ingest', file, '--quiet'])).toMatchObject({ code: 0, stderr: '' });
  });

  it('says nothing of an answer it refuses', async () => {
    const { cwd, dir, file } = await answered(1);
    await writeFile(file, JSON.stringify({ reviewer: {}, findings: 'x' }));
    const r = await review(cwd, [dir, '--ingest', file]);
    expect(r.code).toBe(2);
    expect(r.stderr).not.toContain('attached');
  });
});

describe('review says what its pack holds (D533)', () => {
  it('counts the routes and the picture jobs, on stderr, and nothing with --quiet', async () => {
    const { cwd, dir } = await project(report([pg('/pricing', 1440), pg('/about', 1440), pg('/faq', 1440)]));
    const out = `${join(dir, 'review', 'pack.md')}\n`;
    expect(await review(cwd, [dir])).toEqual({ code: 0, stderr: 'packed 3 routes, 2 picture jobs, 2 page jobs, 2 readers\n', stdout: out });
    expect(await review(cwd, [dir, '--no-visual', '--max-pages', '1'])).toMatchObject({ code: 0, stderr: expect.stringMatching(/^packed 1 of 3 routes, 1 page job, 1 reader\n/m) });
    expect(await review(cwd, [dir, '--quiet'])).toEqual({ code: 0, stderr: '', stdout: out });
  });
});

/** The facts `review --ingest` leaves for its `next:` lines. */
async function outcomeAfter(specUpdates: unknown[] | undefined) {
  const fx = await withPack();
  const file = join(fx.dir, 'review', 'answer.json');
  await writeFile(file, JSON.stringify(answerOf(specUpdates)));
  const f = fakeIo(fx.cwd);
  expect(await runCli(['review', fx.dir, '--ingest', file], f.io)).toBe(0);
  return f.invocation.outcome;
}

describe('the hint about spec edits follows what is left as a proposal (D533)', () => {
  it.each([
    ['has no specUpdates', undefined, 0],
    ['has an empty list', [], 0],
    ['updates a draft, which is written at once', [{ specId: 'pricing', summary: 'Plans.' }], 0],
    ['updates an approved spec', [{ specId: 'contact', purpose: 'How to write to us' }], 1],
  ])('counts the proposals of an answer that %s', async (_name, updates, count) => {
    expect(await outcomeAfter(updates)).toMatchObject({ command: 'review', mode: 'ingest', specUpdates: count });
  });
});
