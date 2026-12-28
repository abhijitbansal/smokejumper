import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { readScoring } from '../../bench/config';
import { layOut } from '../../bench/layout';
import { freeze } from '../../bench/run';
import { seal } from '../../bench/seal';
import { newFolder, put, SCORING } from './bench-scoring';

const COMMITS = { b987: 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334', b990: 'ffeeddccbbaa99887766554433221100aabbccdd' };
const VERSIONS = { b987: '9.8.7', b990: '9.9.0' };

/** One finished run of an invented site, with every trace of its build in the report, the summary and the notes. */
export function putRun(folder: string, site: string, build: 'b987' | 'b990', kind: 'full' | 'specrun', day: string, reviewed: boolean, at: string = build, { summaryOf, packed = '', ideasOf }: Made = {}): void {
  const id = `${day.replaceAll('-', '')}-030405-ab12`;
  const base = `runs/${site}/${at}/.smokejumper/runs/${kind}/${id}`;
  const finding = (groupKey: string) => ({ groupKey, source: 'links', message: `${groupKey} is broken`, status: 'new', gating: true, route: '/', viewports: [375], evidence: { screenshot: 'screenshots/p.png' } });
  put(folder, `${base}/report.json`, {
    tool: { name: 'smokejumper', version: VERSIONS[build] },
    run: { id, startedAt: `${day}T03:04:05.000Z`, git: { commit: COMMITS[build], branch: 'feat/branch-name' }, app: { version: build === 'b987' ? '1' : 'siteBuild42' } },
    findings: [finding('shared'), finding(`only-${build === 'b987' ? 'one' : 'two'}`)],
    pages: [{}],
    summary: { exitCode: 1 },
    ...(reviewed ? { review: { findings: [{ title: `seen ${kind}`, detail: `line\nv${VERSIONS[build]} on ${day}, file ${COMMITS[build].slice(0, 7)}` }], ...(ideasOf === build ? { ideas: [{ title: `idea of ${kind}`, page: '/', evidence: `seen on ${day}`, suggestion: 'name it' }] } : {}) }, analysis: { anomalies: [{ title: 'odd', evidence: 'x' }] } } : {}),
  });
  const top = summaryOf === build && reviewed ? '<!-- smokejumper:summary:start -->\nTHE SUMMARY\n<!-- smokejumper:summary:end -->\n' : '';
  put(folder, `${base}/summary.md`, `${top}# ${id}\nCommit \`${COMMITS[build].slice(0, 7)}\` on \`feat/branch-name\`.\nsmokejumper ${VERSIONS[build]} ${day}\n`);
  put(folder, `${base}/report.html`, `<html>${top}${packed}<p>smokejumper ${VERSIONS[build]}, ${day} 03:04 UTC, ${join(folder, base)}</p></html>`);
  put(folder, `${base}/screenshots/p.png`, `picture of ${site}`);
  put(folder, `${base}/snapshots/index.txt`, 'text');
}

export interface Made {
  /** the build whose reviewed reports have a summary on top */
  summaryOf?: string;
  /** what the pages hold beside their text */
  packed?: string;
  /** the build whose reviews give usability ideas */
  ideasOf?: string;
}

export function prepared(made: Made = {}): string {
  const folder = newFolder();
  put(folder, 'scoring.json', { ...SCORING, lists: 'lists', ledger: 'ledger.json' });
  for (const site of ['alpha', 'beta']) {
    for (const build of ['b987', 'b990'] as const) {
      const day = build === 'b987' ? '2027-01-02' : '2027-02-20';
      putRun(folder, site, build, 'full', day, false);
      putRun(folder, site, build, 'full', day.replace(/\d$/, (d) => String(Number(d) + 1)), true, build, made);
      putRun(folder, site, build, 'specrun', day, true, build, made);
      put(folder, `runs/${site}/${build}/friction.md`, `- ${VERSIONS[build]} in runs/${site}/${build} was slow\n- bench.ts tool x ${site} ${build === 'b987' ? 'before' : 'after'} review said nothing\n## Worked well\n- all\n`);
    }
    for (const who of ['A', 'B']) put(folder, `lists/${site}-${who}.md`, `# Blind list ${who}\n- ${who}1. one\n`);
  }
  for (const build of ['b987', 'b990'] as const) {
    for (const kind of ['full', 'specrun'] as const) putRun(folder, 'alpha', build, kind, '2027-01-02', true, `${build}-repeat`, made);
    put(folder, `runs/alpha/${build}-repeat/friction.md`, '- slow again\n');
  }
  const known = ['alpha', 'beta'].map((site) => ({ site, groupKey: 'shared', label: 'real', defect: 4 }));
  put(folder, 'ledger.json', { A: known, B: known });
  sealed(folder);
  return folder;
}

/** The seals of what earlier scorings hand on. */
export function sealed(folder: string): void {
  for (const file of ['ledger.json.sha256', 'lists.sha256']) rmSync(join(folder, file), { force: true });
  seal(folder, join(folder, 'ledger.json.sha256'), (file) => file === 'ledger.json');
  seal(join(folder, 'lists'), join(folder, 'lists.sha256'));
}
export const frozen = (folder: string): string => {
  for (const role of ['before', 'after'] as const) freeze(readScoring(folder), role);
  return folder;
};
export const laidOut = (made?: Made): string => {
  const folder = frozen(prepared(made));
  layOut(readScoring(folder), 'a seed');
  return folder;
};
