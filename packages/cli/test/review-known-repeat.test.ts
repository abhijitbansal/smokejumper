import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reviewAnswerSchema, type Report, type StoredReviewKnown } from '@smokejumper/core';
import { decisionLines } from '../src/commands/review-check';
import { mergeAnswers } from '../src/commands/review-merge';
import { pg, project, report, review, TINY_PNG } from './review-shared';

// A pack lists what the review of an earlier run reported, and says not to report it again. A finding that does so all the
// same is left out as a repeat of that known finding, which the report of this run lists.

const EARLIER = '20261201-080000-aaaa';
const known = (over: Partial<StoredReviewKnown> = {}): StoredReviewKnown => ({ route: '/a', url: 'http://localhost/a', category: 'layout', severity: 'low', title: 'The menu covers the title', run: EARLIER, ...over });
const finding = (over: Record<string, unknown> = {}) => ({ route: '/a', category: 'layout', severity: 'low', confidence: 'high', title: 'The title is hidden', detail: 'By the menu.', evidence: 'e', ...over });
const merged = (rest: Record<string, unknown>, list: StoredReviewKnown[] = [known()]) =>
  mergeAnswers([{ file: 'answer.json', rest: { reviewer: {}, findings: [finding(), finding({ title: 'The price is cut' })], ...rest }, specUpdates: undefined }], {
    context: { routes: ['/a', '/b'], widths: [375], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings: [], known: list,
  });
const repeatOf = (of: unknown, ref = 'answer.json#0') => ({ leaveOut: [{ finding: ref, kind: 'repeat', of }] });
const errorsOf = (result: ReturnType<typeof merged>): string[] => (result.ok ? [] : result.errors);

describe('`leaveOut` of a finding that repeats a known one of an earlier run', () => {
  it('leaves it out and says which finding of which run it repeats', () => {
    const result = merged(repeatOf({ route: '/a', title: 'The menu covers the title' }));
    expect(result.ok && result.answer.findings.map((f) => f.title)).toEqual(['The price is cut']);
    expect(result.ok && decisionLines(result)).toEqual([
      `left out answer.json findings[0] "The title is hidden" (/a): repeats the known finding "The menu covers the title" (/a) of the review of ${EARLIER}, which this report lists as not checked again`,
    ]);
  });

  it('takes the route and the title as the pack prints them, in code quotes', () => {
    expect(merged(repeatOf({ route: '`/a`', title: '`The menu covers the title`' })).ok).toBe(true);
  });

  it('says so when it was rated higher here: the listed one keeps its level', () => {
    const result = merged({ findings: [finding({ severity: 'high' })], ...repeatOf({ route: '/a', title: 'The menu covers the title' }) });
    expect(result.ok && decisionLines(result)[0]).toMatch(/ as not checked again, at low; this one is high: keep the finding if that is right$/);
  });

  it('follows a repeat of a finding that itself repeats the known one', () => {
    const result = merged({ leaveOut: [{ finding: 'answer.json#1', kind: 'repeat', of: 'answer.json#0' }, { finding: 'answer.json#0', kind: 'repeat', of: { route: '/a', title: 'The menu covers the title' } }] });
    expect(result.ok && result.answer.findings).toEqual([]);
  });

  it('refuses one the pack does not list, and says what to write', () => {
    expect(errorsOf(merged(repeatOf({ route: '/b', title: 'The menu covers the title' })))).toEqual([
      'answer.json: leaveOut[0].of: the pack lists no known finding "The menu covers the title" on /b; write the route and the title as the pack prints them (it lists "The menu covers the title" on /a), or keep the finding',
    ]);
    expect(errorsOf(merged(repeatOf({ route: '/a', title: 'x' }), []))).toEqual(['answer.json: leaveOut[0].of: the pack lists no known finding "x" on /a; it lists none at all: keep the finding']);
  });

  it('refuses one that the same answer calls gone', () => {
    const entry = { route: '/a', title: 'The menu covers the title' };
    expect(errorsOf(merged({ ...repeatOf(entry), gone: [entry] }))).toEqual([
      'answer.json: leaveOut[0].of: "The menu covers the title" on /a is in "gone" too, so the problem would be told nowhere; take it out of "gone", or keep the finding',
    ]);
  });

  it('takes a summary bullet that names it for an error that says what to name', () => {
    const summary = [{ text: 'Fix the menu first.', findings: ['answer.json#0'] }];
    expect(errorsOf(merged({ ...repeatOf({ route: '/a', title: 'The menu covers the title' }), summary }))).toEqual([
      'answer.json: summary[0].findings[0]: "answer.json#0" repeats a finding of an earlier run, which a summary cannot name; name a finding of this run',
    ]);
  });
});

describe('the pack of a run with known findings', () => {
  const runOf = (id: string): Report => {
    const base = report([{ ...pg('/pricing', 1440), url: 'http://localhost:3100/pricing' }]);
    return { ...base, run: { ...base.run, id, mode: 'run', baseURL: 'http://localhost:3100' } };
  };

  it('shows the form, and the ingest takes it and stores the known finding', async () => {
    const p = await project(runOf('20261206-090000-abcd'), '20261206-090000-abcd');
    const earlier = join(p.runsDir, EARLIER);
    await mkdir(join(earlier, 'screenshots'), { recursive: true });
    await writeFile(join(earlier, 'report.json'), JSON.stringify(runOf(EARLIER)));
    await writeFile(join(earlier, 'report.html'), '<html></html>');
    await writeFile(join(earlier, 'screenshots', 'pricing@1440.png'), TINY_PNG);
    expect(await review(p.cwd, [earlier])).toMatchObject({ code: 0 });
    const answerIn = async (dir: string, rest: object): Promise<string> => {
      const file = join(dir, 'review', 'answer.json');
      await writeFile(file, JSON.stringify({ reviewer: {}, ...rest }));
      return file;
    };
    expect(await review(p.cwd, [earlier, '--ingest', await answerIn(earlier, { findings: [finding({ route: '/pricing', title: 'Pricing is misspelled' })] })])).toMatchObject({ code: 0 });

    expect(await review(p.cwd, [p.dir])).toMatchObject({ code: 0 });
    const md = await readFile(join(p.dir, 'review', 'pack.md'), 'utf8');
    const form = /`(\{ "finding": [^`]*"of": \{[^`]*\})`/.exec(md)?.[1] ?? '';
    expect(reviewAnswerSchema.safeParse({ reviewer: {}, findings: [], leaveOut: [JSON.parse(form)] }).success).toBe(true);

    const file = await answerIn(p.dir, { findings: [finding({ route: '/pricing', title: 'A typo' })], ...repeatOf({ route: '/pricing', title: 'Pricing is misspelled' }) });
    expect(await review(p.cwd, [p.dir, '--ingest', file])).toMatchObject({ code: 0 });
    const stored = JSON.parse(await readFile(join(p.dir, 'report.json'), 'utf8')) as Report;
    expect([stored.review?.findings, stored.review?.known?.map((k) => [k.title, k.gone])]).toEqual([[], [['Pricing is misspelled', undefined]]]);
  });
});
