import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readJson, readScoring } from '../bench/config';
import { figuresOf } from '../bench/figures';
import { loopOf, learn, type Asked } from '../bench/loop';
import { itemsOf, readSitting, sealPart } from '../bench/material';
import { laidOut } from './helpers/bench-laid-out';
import { put } from './helpers/bench-scoring';

interface Pool {
  ai: Array<{ id: string }>;
  anomaly: Array<{ id: string }>;
  code: Array<{ id: string }>;
  idea?: Array<{ id: string }>;
}

/** A sealed sitting of two builds, and a loop folder whose build before is the new one of that sitting. */
function looped(): { judged: string; loop: string } {
  const judged = laidOut();
  for (const site of ['alpha', 'beta']) {
    const pool = readJson<Pool>(join(judged, 'review', site, 'pool.json'));
    const rows = readJson<Array<{ id: string }>>(join(judged, 'review', site, 'rows.json'));
    for (const who of ['A', 'B']) {
      const items = (list: string): string[] => itemsOf(readFileSync(join(judged, 'review', site, `blind-${list}.md`), 'utf8'));
      put(judged, `labels/${who}/${site}.json`, {
        rows: rows.map(({ id }, i) => ({ id, label: i % 2 === 0 ? 'real' : 'trivial', defect: 2000 + i })),
        pool: [...pool.ai.map(({ id }, i) => ({ id, label: i % 3 === 0 ? 'trivial' : 'real', defect: 10 + i, code: false })), ...pool.anomaly.map(({ id }, i) => ({ id, label: 'real', defect: 50 + i, code: false, explained: true }))],
        blind: ['A', 'B'].flatMap((list) => items(list).map((item, i) => ({ list, item, ids: i === 0 ? pool.ai.slice(0, 3).map(({ id }) => id) : [], severity: i === 1 ? 'high' : 'low' }))),
        ...(pool.idea === undefined ? {} : { ideas: pool.idea.map(({ id }) => ({ id, label: 'real' })) }),
        clarity: { X: [2, 2, 2, 2, 2], Y: [3, 1, 3, 3, 3] },
      });
    }
  }
  const notes = readJson<Array<{ id: string }>>(join(judged, 'review', 'setup.json'));
  for (const who of ['A', 'B']) put(judged, `labels/${who}/setup.json`, { notes: notes.map(({ id }) => ({ id, kind: 'none', obstacle: [] })), obstacles: [] });
  put(judged, 'lead/gone/gone.json', []);
  for (const what of ['gone', 'A', 'B'] as const) sealPart(readScoring(judged), what);
  const loop = join(judged, 'loop');
  const scoring = readJson<{ sites: object[]; builds: { before: object; after: object } }>(join(judged, 'scoring.json'));
  for (const site of ['alpha', 'beta']) cpSync(join(judged, 'runs', site, 'b990'), join(judged, 'runs', site, 'b991'), { recursive: true });
  put(loop, 'scoring.json', { rubric: 1, sites: scoring.sites, builds: { before: { folder: 'b990', runs: '../runs' }, after: { folder: 'b991', runs: '../runs' } }, judged: '..' });
  return { judged, loop };
}

type Changed = { review?: { findings: Array<Record<string, unknown>> } };
/** Changes the reviewed crawls of the new build on one site. */
function change(judged: string, site: string, how: (report: Changed) => void): void {
  for (const run of ['full', 'specrun']) {
    const base = join(judged, 'runs', site, 'b991', '.smokejumper', 'runs', run);
    for (const id of readdirSorted(base)) {
      const file = join(base, id, 'report.json');
      const report = readJson<Changed>(file);
      if (report.review === undefined) continue;
      how(report);
      writeFileSync(file, JSON.stringify(report));
    }
  }
}
const readdirSorted = (folder: string): string[] => ['20270219-030405-ab12', '20270220-030405-ab12', '20270221-030405-ab12'].filter((id) => existsSync(join(folder, id, 'report.json')));

describe('loopOf', () => {
  it('gives the figures of the sealed sitting again for the same runs, for both builds', () => {
    const { judged, loop } = looped();
    const sealed = figuresOf(readSitting(readScoring(judged)));
    const { reviewers, asked } = loopOf(readScoring(loop));
    expect(asked).toEqual([]);
    for (const who of ['A', 'B'] as const) {
      const official = sealed.reviewers[who].after.every.parts.slice(0, 5);
      expect(reviewers[who].before.parts).toEqual(official);
      expect(reviewers[who].after.parts).toEqual(official);
    }
  });

  it('asks for a finding with new words, and gives no total until it has a label', () => {
    const { judged, loop } = looped();
    change(judged, 'beta', (report) => void (report.review!.findings[0]!.title = 'words nobody has judged'));
    const { asked, reviewers } = loopOf(readScoring(loop));
    expect(asked.map((a: Asked) => [a.site, a.kind])).toContainEqual(['beta', 'R']);
    expect(reviewers.A.after.total).toBeUndefined();
    expect(reviewers.A.before.total).toBeDefined();
  });

  it('asks for a counted problem that has a new group key, although its message is known', () => {
    const { judged, loop } = looped();
    for (const id of ['20270220-030405-ab12', '20270221-030405-ab12']) {
      const file = join(judged, 'runs/beta/b991/.smokejumper/runs/full', id, 'report.json');
      writeFileSync(file, readFileSync(file, 'utf8').replace('"groupKey":"only-two"', '"groupKey":"another-key"'));
    }
    const { asked, reviewers } = loopOf(readScoring(loop));
    expect([...new Set(asked.map((a: Asked) => a.key))]).toEqual(['P another-key']);
    expect(reviewers.B.after.total).toBeUndefined();
  });

  it('refuses a loop that does not start from the new build of the sealed scoring', () => {
    const { loop } = looped();
    const scoring = readJson<{ builds: { before: { folder: string } } }>(join(loop, 'scoring.json'));
    scoring.builds.before.folder = 'b987';
    put(loop, 'scoring.json', scoring);
    expect(() => loopOf(readScoring(loop))).toThrow('builds.before is not the new build of the sealed scoring');
  });

  it('takes what readers said of the new report in place of the old answers', () => {
    const { loop } = looped();
    put(loop, 'clarity.json', { alpha: { A: [3, 3, 3, 3, 3], B: [3, 3, 3, 3, 3] }, beta: { A: [3, 3, 3, 3, 3], B: [3, 3, 3, 3, 2] } });
    const { reviewers, notRead } = loopOf(readScoring(loop));
    expect([reviewers.A.after.parts[3], reviewers.B.after.parts[3], notRead]).toEqual([15, 14.5, []]);
  });

  it('gives every lost point by rubric 3 a cause, and they add up to what is lost', () => {
    const { loop } = looped();
    const { lost, reviewers } = loopOf(readScoring(loop));
    const both = [0, 1, 2, 3, 4].map((i) => (reviewers.A.after.rubric3[i]! + reviewers.B.after.rubric3[i]!) / 2);
    const max = [30, 20, 15, 15, 10];
    for (const [i, got] of both.entries()) expect(lost.filter((l) => l.part === i + 1).reduce((sum, l) => sum + l.points, 0)).toBeCloseTo(max[i]! - got, 6);
    expect(lost.every((l) => l.cause.length > 0 && l.what.length > 0)).toBe(true);
  });
});

describe('learn', () => {
  const answerAll = (loop: string, but: object = {}): void => {
    const { findings } = readJson<{ findings: Array<{ id: string }> }>(join(loop, 'ask', 'beta', 'findings.json'));
    put(loop, 'answers/beta.json', findings.map(({ id }) => ({ id, label: 'real', defect: 9001, code: false, explained: false, items: [], ...but })));
  };
  const asking = (): { judged: string; loop: string } => {
    const made = looped();
    change(made.judged, 'beta', (report) => void (report.review!.findings[0]!.title = 'words nobody has judged'));
    loopOf(readScoring(made.loop), { write: true });
    return made;
  };

  it('takes a label once, and says how often the reader agrees with the sealed ones', () => {
    const { loop } = asking();
    answerAll(loop);
    const { taken, controls } = learn(readScoring(loop), 'beta');
    expect(taken).toBeGreaterThan(0);
    expect(controls.A.of).toBeGreaterThan(0);
    const { asked, reviewers } = loopOf(readScoring(loop));
    expect(asked.filter((a: Asked) => a.site === 'beta')).toEqual([]);
    expect(reviewers.A.after.total).toBeDefined();
    expect(() => learn(readScoring(loop), 'beta')).toThrow('taken in already');
  });

  it('does not tell the reader which findings are old', () => {
    const { loop } = asking();
    const { findings } = readJson<{ findings: Array<Record<string, unknown>> }>(join(loop, 'ask', 'beta', 'findings.json'));
    expect(findings.length).toBeGreaterThan(1);
    expect(new Set(findings.map((f) => Object.keys(f).filter((k) => ['known', 'control', 'build', 'variant'].includes(k)).length))).toEqual(new Set([0]));
    expect(readFileSync(join(loop, 'ask', 'beta', 'findings.json'), 'utf8')).not.toMatch(/b99[01]/);
  });

  it.each<[string, object, string]>([
    ['a label that does not exist', { label: 'maybe' }, 'has the label "maybe"'],
    ['an item of no list', { items: ['A Z99'] }, 'names "A Z99", which is in no blind list'],
    ['no defect number', { defect: null }, 'has no defect number'],
  ])('refuses %s', (_, but, message) => {
    const { loop } = asking();
    answerAll(loop, but);
    expect(() => learn(readScoring(loop), 'beta')).toThrow(message);
  });
});
