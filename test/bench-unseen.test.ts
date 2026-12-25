import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readScoring, type Scoring } from '../bench/config';
import { sealPart } from '../bench/material';
import { freeze } from '../bench/run';
import { layOutUnseen, printedUnseen, scoreUnseen, tallyUnseen } from '../bench/unseen';
import { newFolder, put, SCORING } from './helpers/bench-scoring';

const DAY = '2027-01-02';
function prepared(detail = `by 9.9.0 on ${DAY}`): Scoring {
  const folder = newFolder();
  put(folder, 'scoring.json', { ...SCORING, repeats: [], builds: { after: SCORING.builds.after } });
  const finding = (groupKey: string, gating: boolean) => ({ groupKey, source: groupKey, message: `${groupKey} is wrong`, status: 'new', gating, route: '/' });
  for (const site of ['alpha', 'beta']) {
    for (const kind of ['full', 'specrun']) {
      const run = `runs/${site}/b990/.smokejumper/runs/${kind}/20270102-030405-ab12`;
      put(folder, `${run}/report.json`, {
        tool: { version: '9.9.0' },
        run: { id: '20270102-030405-ab12', startedAt: `${DAY}T03:04:05.000Z` },
        findings: [finding('must', true), finding('advice', false)],
        pages: [],
        summary: { exitCode: 1 },
        review: { findings: [{ title: kind, detail }] },
      });
      for (const part of ['screenshots/p.png', 'snapshots/p.txt']) put(folder, `${run}/${part}`, 'x');
    }
  }
  const scoring = readScoring(folder);
  freeze(scoring, 'after');
  return scoring;
}
const read = <T>(scoring: Scoring, name: string): T => JSON.parse(readFileSync(join(scoring.folder, name), 'utf8')) as T;

describe('the unseen sites', () => {
  it('gives the reviewers every finding, and never says which one fails the run', () => {
    const scoring = prepared();
    layOutUnseen(scoring, 'seed');
    const rows = read<Array<{ id: string; message: string }>>(scoring, 'review/alpha/rows.json');
    expect(rows.map((row) => row.message).sort()).toEqual(['advice is wrong', 'must is wrong']);
    const kinds = read<{ kinds: Record<string, Record<string, string>> }>(scoring, 'lead/sealed/key.json').kinds.alpha!;
    expect(rows.map((row) => [row.message, kinds[row.id]]).sort()).toEqual([['advice is wrong', 'advice'], ['must is wrong', 'must fix']]);
    expect(readFileSync(join(scoring.folder, 'review/alpha/pool.json'), 'utf8')).not.toMatch(/9\.9\.0|2027-01-02/);
    expect(readFileSync(join(scoring.folder, 'review/BRIEF.md'), 'utf8')).toContain('alpha, beta');
    expect(readFileSync(join(scoring.folder, 'review/alpha/evidence/journeys/snapshots/p.txt'), 'utf8')).toBe('x');
  });

  it('judges the crawl alone of a site that got no further request', () => {
    const scoring = prepared();
    const beta = join(scoring.folder, 'runs/beta/b990/.smokejumper/runs/specrun');
    rmSync(beta, { recursive: true });
    rmSync(join(scoring.folder, 'frozen-after.sha256'));
    freeze(scoring, 'after');
    expect(() => layOutUnseen(scoring, 'seed')).toThrow('beta: the build after has no reviewed journeys');
    const marked: Scoring = { ...scoring, sites: scoring.sites.map((site) => (site.id === 'beta' ? { ...site, crawlOnly: true } : site)) };
    expect(() => layOutUnseen({ ...marked, sites: marked.sites.map((site) => ({ ...site, crawlOnly: true })) }, 'seed')).toThrow('alpha: marked crawlOnly, but its journeys have run');
    layOutUnseen(marked, 'seed');
    const titles = (site: string): string[] => read<{ ai: Array<{ title: string }> }>(scoring, `review/${site}/pool.json`).ai.map((row) => row.title).sort();
    expect([titles('alpha'), titles('beta')]).toEqual([['full', 'specrun'], ['full']]);
    expect(existsSync(join(scoring.folder, 'review/beta/evidence/journeys'))).toBe(false);
  });

  it('stops when a pool still names the build', () => {
    expect(() => layOutUnseen({ ...prepared('/secret<span data-part="dirty">x</span>/place'), hide: ['/secret/place'] }, 'seed')).toThrow('alpha/pool.json still says /secret/place');
  });

  it('scores sealed labels: each kind of finding for itself, over all sites', () => {
    const scoring = prepared();
    layOutUnseen(scoring, 'seed');
    for (const who of ['A', 'B'] as const) {
      for (const site of ['alpha', 'beta']) {
        const rows = read<Array<{ id: string }>>(scoring, `review/${site}/rows.json`).map(({ id }) => ({ id, label: 'real', defect: 1 }));
        put(scoring.folder, `labels/${who}/${site}.json`, { rows, pool: [{ id: 'R001', label: 'real', defect: 1, code: false }, { id: 'R002', label: 'false', defect: 2, code: false }], blind: [] });
      }
    }
    expect(() => scoreUnseen(scoring)).toThrow('the seal "A" does not hold');
    for (const who of ['A', 'B'] as const) sealPart(scoring, who);
    const { all } = scoreUnseen(scoring).A;
    expect(all['must fix']).toEqual({ real: 2, trivial: 0, false: 0, unverified: 0, once: 2 });
    expect(all['AI finding']).toEqual({ real: 2, trivial: 0, false: 2, unverified: 0, once: 2 });
    expect(printedUnseen(scoreUnseen(scoring))).toContain('| AI finding | 2 real (2 defects), 0 trivial, 2 false, 0 unverified: 50 percent real |');
    const printed = printedUnseen(scoreUnseen(scoring), ['beta']);
    expect(printed).toContain('- beta (crawl only): must fix');
    expect(printed).toContain('- alpha: must fix');
  });
});

describe('tallyUnseen', () => {
  it('counts a defect once for each kind of finding', () => {
    const label = (id: string, defect: number, value = 'real') => ({ id, label: value as 'real', defect });
    expect(tallyUnseen([label('c1', 1), label('c2', 1), label('R1', 1), label('N1', 5, 'unverified')], { c1: 'must fix', c2: 'must fix', R1: 'AI finding', N1: 'anomaly' })).toEqual({
      'must fix': { real: 2, trivial: 0, false: 0, unverified: 0, once: 1 },
      advice: { real: 0, trivial: 0, false: 0, unverified: 0, once: 0 },
      'AI finding': { real: 1, trivial: 0, false: 0, unverified: 0, once: 1 },
      anomaly: { real: 0, trivial: 0, false: 0, unverified: 1, once: 0 },
    });
  });
});
