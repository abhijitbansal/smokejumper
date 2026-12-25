import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readScoring } from '../bench/config';
import type { Key } from '../bench/figures';
import { layOut } from '../bench/layout';
import { freeze } from '../bench/run';
import { brokenSeals, filesUnder, seal } from '../bench/seal';
import { newFolder, put, SCORING } from './helpers/bench-scoring';

const read = <T>(folder: string, name: string): T => JSON.parse(readFileSync(join(folder, name), 'utf8')) as T;
const COMMITS = { b987: 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334', b990: 'ffeeddccbbaa99887766554433221100aabbccdd' };
const VERSIONS = { b987: '9.8.7', b990: '9.9.0' };

/** One finished run of an invented site, with every trace of its build in the report, the summary and the notes. */
function putRun(folder: string, site: string, build: 'b987' | 'b990', kind: 'full' | 'specrun', day: string, reviewed: boolean, at: string = build): void {
  const id = `${day.replaceAll('-', '')}-030405-ab12`;
  const base = `runs/${site}/${at}/.smokejumper/runs/${kind}/${id}`;
  const finding = (groupKey: string) => ({ groupKey, source: 'links', message: `${groupKey} is broken`, status: 'new', gating: true, route: '/', viewports: [375], evidence: { screenshot: 'screenshots/p.png' } });
  put(folder, `${base}/report.json`, {
    tool: { name: 'smokejumper', version: VERSIONS[build] },
    run: { id, startedAt: `${day}T03:04:05.000Z`, git: { commit: COMMITS[build], branch: 'feat/branch-name' }, app: { version: build === 'b987' ? '1' : 'siteBuild42' } },
    findings: [finding('shared'), finding(`only-${build === 'b987' ? 'one' : 'two'}`)],
    pages: [{}],
    summary: { exitCode: 1 },
    ...(reviewed ? { review: { findings: [{ title: `seen ${kind}`, detail: `line\nv${VERSIONS[build]} on ${day}, file ${COMMITS[build].slice(0, 7)}` }] }, analysis: { anomalies: [{ title: 'odd', evidence: 'x' }] } } : {}),
  });
  put(folder, `${base}/summary.md`, `# ${id}\nCommit \`${COMMITS[build].slice(0, 7)}\` on \`feat/branch-name\`.\nsmokejumper ${VERSIONS[build]} ${day}\n`);
  put(folder, `${base}/report.html`, `<html><p>smokejumper ${VERSIONS[build]}, ${day} 03:04 UTC, ${join(folder, base)}</p></html>`);
  put(folder, `${base}/screenshots/p.png`, `picture of ${site}`);
  put(folder, `${base}/snapshots/index.txt`, 'text');
}

function prepared(): string {
  const folder = newFolder();
  put(folder, 'scoring.json', { ...SCORING, lists: 'lists', ledger: 'ledger.json' });
  for (const site of ['alpha', 'beta']) {
    for (const build of ['b987', 'b990'] as const) {
      const day = build === 'b987' ? '2027-01-02' : '2027-02-20';
      putRun(folder, site, build, 'full', day, false);
      putRun(folder, site, build, 'full', day.replace(/\d$/, (d) => String(Number(d) + 1)), true);
      putRun(folder, site, build, 'specrun', day, true);
      put(folder, `runs/${site}/${build}/friction.md`, `- ${VERSIONS[build]} in runs/${site}/${build} was slow\n- bench.ts tool x ${site} ${build === 'b987' ? 'before' : 'after'} review said nothing\n## Worked well\n- all\n`);
    }
    for (const who of ['A', 'B']) put(folder, `lists/${site}-${who}.md`, `# Blind list ${who}\n- ${who}1. one\n`);
  }
  for (const build of ['b987', 'b990'] as const) {
    for (const kind of ['full', 'specrun'] as const) putRun(folder, 'alpha', build, kind, '2027-01-02', true, `${build}-repeat`);
    put(folder, `runs/alpha/${build}-repeat/friction.md`, '- slow again\n');
  }
  const known = ['alpha', 'beta'].map((site) => ({ site, groupKey: 'shared', label: 'real', defect: 4 }));
  put(folder, 'ledger.json', { A: known, B: known });
  sealed(folder);
  return folder;
}

/** The seals of what earlier scorings hand on. */
function sealed(folder: string): void {
  for (const file of ['ledger.json.sha256', 'lists.sha256']) rmSync(join(folder, file), { force: true });
  seal(folder, join(folder, 'ledger.json.sha256'), (file) => file === 'ledger.json');
  seal(join(folder, 'lists'), join(folder, 'lists.sha256'));
}
const frozen = (folder: string): string => {
  for (const role of ['before', 'after'] as const) freeze(readScoring(folder), role);
  return folder;
};
const laidOut = (): string => {
  const folder = frozen(prepared());
  layOut(readScoring(folder), 'a seed');
  return folder;
};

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

  it('never runs twice', () => {
    const folder = laidOut();
    expect(() => layOut(readScoring(folder), 'a seed')).toThrow('review exists: a sitting is laid out once');
  });
});
