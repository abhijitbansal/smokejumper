import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readScoring } from '../bench/config';
import type { Key } from '../bench/figures';
import { layOut } from '../bench/layout';
import { brokenSeals, filesUnder, seal } from '../bench/seal';
import { frozen, laidOut, prepared, sealed } from './helpers/bench-laid-out';
import { put, SCORING } from './helpers/bench-scoring';

/** Says of the review of a run that a picture job was answered from an earlier reading. */
function storeAnswer(file: string, answers: object[] = [{ job: 'review/visual-1.md', routes: ['/'], run: 'full/20270101-030405-ab12', readAt: '2027-01-01T03:04:05.000Z' }]): void {
  const report = JSON.parse(readFileSync(file, 'utf8')) as { review: object };
  writeFileSync(file, JSON.stringify({ ...report, review: { ...report.review, storedAnswers: answers } }));
}

function readAtEconomy(file: string): void {
  const report = JSON.parse(readFileSync(file, 'utf8')) as { review: object };
  writeFileSync(file, JSON.stringify({ ...report, review: { ...report.review, level: 'economy' } }));
}

const read = <T>(folder: string, name: string): T => JSON.parse(readFileSync(join(folder, name), 'utf8')) as T;

describe('layOut', () => {
  it('gives each site its pools, lists, reports and evidence, and seals both halves', () => {
    const folder = laidOut();
    const review = filesUnder(join(folder, 'review'));
    for (const name of ['BRIEF.md', 'BRIEF-setup.md', 'RUBRIC.md', 'setup.json', 'alpha/pool.json', 'alpha/rows.json', 'alpha/defects-A.json', 'alpha/blind-B.md', 'alpha/reports/X/crawl/report.html', 'alpha/reports/Y/journeys/summary.md', 'beta/evidence/crawl-X/screenshots/p.png', 'beta/evidence/journeys-Y/snapshots/index.txt']) expect(review).toContain(name);
    expect(brokenSeals(join(folder, 'review'), join(folder, 'lead', 'material.sha256'))).toEqual([]);
    expect(brokenSeals(join(folder, 'lead', 'sealed'), join(folder, 'lead', 'lead.sha256'))).toEqual([]);
  });

  it('leaves no word of a build in anything a reviewer reads', () => {
    const folder = laidOut();
    const words = ['9.8.7', '9.9.0', 'b987', 'b990', 'a1b2c3d', 'ffeeddc', '2027-01-0', '2027-02-2', '20270102', '20270220', 'branch-name', 'before', 'after'];
    const found = filesUnder(join(folder, 'review')).filter((name) => !name.startsWith('BRIEF') && name !== 'RUBRIC.md').flatMap((name) => words.filter((word) => `${name}\n${readFileSync(join(folder, 'review', name), 'utf8')}`.includes(word)).map((word) => `${name}: ${word}`));
    expect(found).toEqual([]);
    // the lead's half does hold them: the words were there to be found
    expect(readFileSync(join(folder, 'lead/sealed/key.json'), 'utf8')).toContain('before');
  });

  it('keeps in the key which build is behind each finding, letter and note', () => {
    const folder = laidOut();
    const key = read<Key>(folder, 'lead/sealed/key.json');
    expect(Object.values(key.letters.alpha!).sort()).toEqual(['after', 'before']);
    const variants = Object.entries(key.findings.alpha!).filter(([id]) => id.startsWith('R')).map(([, [variant]]) => variant).sort();
    expect(variants).toEqual(['after', 'after', 'after2', 'after2', 'before', 'before', 'before2', 'before2']);
    expect([...new Set(Object.values(key.notes).map((note) => `${note.site} ${note.variant}`))].sort()).toEqual(['alpha after', 'alpha after2', 'alpha before', 'alpha before2', 'beta after', 'beta before']);
    const letter = Object.entries(key.letters.beta!).find(([, role]) => role === 'before')![0];
    const rows = read<Array<{ id: string }>>(folder, 'review/beta/rows.json');
    expect(rows.map((row) => key.rows.beta![row.id]).sort()).toEqual(['only-one', 'only-two', 'shared']);
    expect(existsSync(join(folder, 'review/beta/reports', letter, 'crawl/summary.md'))).toBe(true);
  });

  it('copies the picture of each row beside it', () => {
    const folder = laidOut();
    for (const row of read<Array<{ picture: string }>>(folder, 'review/alpha/rows.json')) expect(readFileSync(join(folder, 'review/alpha', row.picture), 'utf8')).toBe('picture of alpha');
  });

  it.each<[string, (folder: string) => void, string]>([
    ['a picture that is missing', (f) => rmSync(join(f, 'runs/beta/b990/.smokejumper/runs/full/20270220-030405-ab12/screenshots/p.png')), 'a picture is missing: '],
    ['a run without a review', (f) => rmSync(join(f, 'runs/beta/b990/.smokejumper/runs/specrun/20270220-030405-ab12'), { recursive: true }), 'beta: the build after has no reviewed journeys'],
    ['a review with a stored answer', (f) => storeAnswer(join(f, 'runs/beta/b990/.smokejumper/runs/specrun/20270220-030405-ab12/report.json')), 'beta: a picture job of the reviewed journeys of the build after has a stored answer (review/visual-1.md): every reading of the benchmark is a new one (review --fresh)'],
    ['a review at the economy level', (f) => readAtEconomy(join(f, 'runs/beta/b990/.smokejumper/runs/specrun/20270220-030405-ab12/report.json')), 'beta: the reviewed journeys of the build after was read at the economy level, which has no official score (D660): review at the thorough level'],
    ['one crawl only', (f) => rmSync(join(f, 'runs/beta/b987/.smokejumper/runs/full/20270102-030405-ab12'), { recursive: true }), 'beta: the build before has 1 finished crawl, two are needed'],
    ['a missing blind list', (f) => rmSync(join(f, 'lists/beta-B.md')), 'beta-B.md'],
    ['an empty blind list', (f) => put(f, 'lists/beta-B.md', 'nothing'), 'beta-B.md names no problem'],
    ['missing notes of an agent', (f) => rmSync(join(f, 'runs/beta/b987/friction.md')), 'friction.md'],
  ])('refuses %s, and leaves nothing half made', (_, change, message) => {
    const folder = prepared();
    change(folder);
    sealed(folder);
    frozen(folder);
    expect(() => layOut(readScoring(folder), 'a seed')).toThrow(message);
    expect(existsSync(join(folder, 'review'))).toBe(false);
    expect(existsSync(join(folder, 'lead'))).toBe(false);
  });

  it('takes a review whose every answer was read for it', () => {
    const folder = prepared();
    storeAnswer(join(folder, 'runs/beta/b990/.smokejumper/runs/specrun/20270220-030405-ab12/report.json'), []);
    sealed(folder);
    frozen(folder);
    layOut(readScoring(folder), 'a seed');
    expect(existsSync(join(folder, 'review'))).toBe(true);
  });

  it('names the file and the word when something still tells the build', () => {
    const folder = prepared();
    put(folder, 'lists/beta-A.md', '- A1. seen in b987\n');
    sealed(folder);
    frozen(folder);
    expect(() => layOut(readScoring(folder), 'a seed')).toThrow('beta/blind-A.md still says b987');
  });

  it('refuses answers that are not frozen, or changed since', () => {
    const folder = prepared();
    expect(() => layOut(readScoring(folder), 'a seed')).toThrow('the reports of the build before are not as they were frozen: there is no seal frozen-before.sha256');
    frozen(folder);
    put(folder, 'runs/beta/b990/friction.md', '- added later\n');
    expect(() => layOut(readScoring(folder), 'a seed')).toThrow('the reports of the build after are not as they were frozen: beta/b990/friction.md changed');
  });

  it('checks the setup notes for words that tell the build too', () => {
    const folder = prepared();
    // the word is only there once both passages about git inside it are gone
    put(folder, 'scoring.json', { ...SCORING, lists: 'lists', ledger: 'ledger.json', hide: ['/secret/place'] });
    put(folder, 'runs/beta/b990/friction.md', '- /secret<sp<span data-part="dirty">x</span>an data-part="dirty">y</span>/place was slow\n');
    frozen(folder);
    expect(() => layOut(readScoring(folder), 'a seed')).toThrow('setup.json still says /secret/place');
  });

  it('hides in a note what tells the build of another site, and the folder of the scoring', () => {
    const folder = prepared();
    put(folder, 'runs/beta/b990/friction.md', `- TOOL ${folder} alpha before, siteBuild42\n`);
    frozen(folder);
    layOut(readScoring(folder), 'a seed');
    expect(read<Array<{ text: string }>>(folder, 'review/setup.json').map((note) => note.text)).toContain('TOOL (hidden) (hidden), (hidden)');
  });

  it('lets a blind list name a day and a version of the site', () => {
    const folder = prepared();
    put(folder, 'lists/beta-B.md', '# Blind list B\n- B1. news of 2027-01-02, siteBuild42\n');
    sealed(folder);
    frozen(folder);
    expect(layOut(readScoring(folder), 'a seed').sites).toHaveLength(2);
  });

  it('gives each reviewer the first number that no earlier sitting used', () => {
    const folder = prepared();
    const known = (defect: number) => ['alpha', 'beta'].map((site) => ({ site, groupKey: 'shared', label: 'real', defect }));
    put(folder, 'ledger.json', { A: known(1007), B: known(4) });
    sealed(folder);
    frozen(folder);
    layOut(readScoring(folder), 'a seed');
    expect(read<{ next: number }>(folder, 'review/alpha/defects-A.json').next).toBe(1008);
    expect(read<{ next: number }>(folder, 'review/alpha/defects-B.json').next).toBe(1001);
  });

  it.each([['ledger.json', 'ledger.json changed'], ['lists/beta-B.md', 'beta-B.md changed']])('refuses %s when it is not as it was sealed', (name, message) => {
    const folder = frozen(prepared());
    writeFileSync(join(folder, name), `${readFileSync(join(folder, name), 'utf8')} `);
    expect(() => layOut(readScoring(folder), 'a seed')).toThrow(message);
  });

  it('asks the reviewers which obstacles blocked an agent', () => {
    const folder = laidOut();
    expect(read<{ blocked: string }>(folder, 'review/blocked.json').blocked).toContain('could not finish');
    expect(readFileSync(join(folder, 'review/BRIEF-setup.md'), 'utf8')).toContain('blocked.json');
  });
  it('tells the reviewers the ten steps of rubric 2', () => {
    const folder = laidOut();
    const steps = read<Array<{ id: string; what: string }>>(folder, 'review/steps.json');
    expect(steps.map((step) => step.id)).toEqual(['crawl', 'spec-pack', 'review-pack', 'review-attached', 'analysis-pack', 'analysis-attached', 'drafts', 'journeys', 'journeys-review-pack', 'journeys-review-attached']);
    expect(steps.every((step) => step.what.length > 0)).toBe(true);
    expect(readFileSync(join(folder, 'review/BRIEF-setup.md'), 'utf8')).toContain('steps.json');
  });

  it('gives the usability ideas a list of their own, with no word of the build', () => {
    const folder = laidOut({ ideasOf: 'b990' });
    const pool = read<{ ai: object[]; idea: Array<{ id: string; title: string; page: string; evidence: string; suggestion: string }> }>(folder, 'review/alpha/pool.json');
    // the crawl and the journeys of the build after, and of its repeat
    expect(pool.idea.map((idea) => idea.id)).toEqual(['I001', 'I002', 'I003', 'I004']);
    expect(pool.idea.map((idea) => idea.title).sort()).toEqual(['idea of full', 'idea of full', 'idea of specrun', 'idea of specrun']);
    expect(pool.idea[0]).toMatchObject({ page: '/', evidence: 'seen on (day)', suggestion: 'name it' });
    expect(pool.ai).toHaveLength(8);
    const key = read<Key>(folder, 'lead/sealed/key.json');
    expect(pool.idea.map((idea) => key.findings.alpha![idea.id]![0]).sort()).toEqual(['after', 'after', 'after2', 'after2']);
  });

  it('has no list of ideas when no build gives one', () => {
    expect(Object.keys(read<object>(laidOut(), 'review/alpha/pool.json'))).toEqual(['site', 'ai', 'anomaly', 'code']);
  });

  it('never runs twice', () => {
    const folder = laidOut();
    expect(() => layOut(readScoring(folder), 'a seed')).toThrow('review exists: a sitting is laid out once');
  });
});
