import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEWERS, readJson, readScoring, type Reviewer, type Scoring } from './config.ts';
import type { Hider } from './hide.ts';
import { FIRST_NEW_DEFECT, LABELS, type Label } from './labels.ts';
import { write, type SiteRuns } from './layout.ts';
import type { Entry } from './loop.ts';
import { itemsOf } from './material.ts';
import { randomOf, shuffled } from './pool.ts';
import { at, learnedFolder, type KnownWords, type Learned } from './verdicts.ts';

/** What a fresh reader labels for the loop (D639), with findings mixed in that have a sealed label, and what they answered. */

const FEWEST_CONTROLS = 8;
const NAMES = { R: 'AI finding', N: 'anomaly', P: 'code check' } as const;

interface AskKey {
  findings: Record<string, { key: string; control?: Record<Reviewer, Label> }>;
}
interface Asking {
  site: string;
  runs: SiteRuns;
  hider: Hider;
  entries: readonly Entry[];
  asked: readonly Entry[];
  known: KnownWords;
  /** the sealed scoring, for its blind lists */
  listed: Scoring;
}

const oncePerKey = (entries: readonly Entry[]): Entry[] => [...new Map(entries.map((entry) => [entry.key, entry])).values()];

const titleOf = (row: Entry['row']): string => String(row.title ?? row.message);

/** The numbers of reviewer A for the defects that the runs still show, each with what was said of it. */
function defectsOf({ site, entries, known }: Asking): Array<{ defect: number; examples: string[] }> {
  const defects = new Map<number, Set<string>>();
  for (const { key, row } of entries) {
    const defect = known.verdicts.A.get(at(site, key))?.defect ?? -1;
    if (defect >= 0) defects.set(defect, (defects.get(defect) ?? new Set()).add(titleOf(row)));
  }
  return [...defects].map(([defect, titles]) => ({ defect, examples: [...titles].slice(0, 4) })).sort((a, b) => a.defect - b.defect);
}

/** Writes `ask/<site>/`, or takes it away when the site has nothing to ask. */
export function writeAsk(loop: Scoring, asking: Asking): void {
  const { site, runs, hider, entries, known } = asking;
  const folder = join(loop.folder, 'ask', site);
  rmSync(folder, { recursive: true, force: true });
  const fresh = oncePerKey(asking.asked);
  if (fresh.length === 0) return;
  const random = randomOf(`${site} ${fresh.map((entry) => entry.key).join(' ')}`);
  const sealed = (entry: Entry): Record<Reviewer, Label> | undefined => {
    const [a, b] = REVIEWERS.map((who) => known.verdicts[who].get(at(site, entry.key)));
    return a === undefined || b === undefined || a.learned || a.label === 'unverified' || b.label === 'unverified' ? undefined : { A: a.label, B: b.label };
  };
  const controls = shuffled(oncePerKey(entries).filter((entry) => sealed(entry) !== undefined), random).slice(0, Math.max(FEWEST_CONTROLS, Math.ceil(fresh.length / 3)));
  const folders = shuffled([...new Set([...runs.reviewed, ...runs.crawls].map((run) => run.folder))], random);
  mkdirSync(join(folder, 'runs'), { recursive: true });
  folders.forEach((run, i) => symlinkSync(run, join(folder, 'runs', String(i + 1))));
  const key: AskKey = { findings: {} };
  const findings = shuffled([...fresh, ...controls], random).map((entry, i) => {
    const id = `${entry.kind}${String(i + 1).padStart(3, '0')}`;
    const control = controls.includes(entry) ? sealed(entry) : undefined;
    key.findings[id] = { key: entry.key, ...(control === undefined ? {} : { control }) };
    const { id: _, cites: __, line: ___, ...row } = entry.row;
    return { id, kind: NAMES[entry.kind], pictures: `runs/${folders.indexOf(entry.folder) + 1}`, ...(hider.hideIn(row) as object) };
  });
  const next = Math.max(FIRST_NEW_DEFECT, ...[...known.verdicts.A].filter(([name]) => name.startsWith(`${site} `)).map(([, verdict]) => verdict.defect + 1));
  write(join(folder, 'findings.json'), { site, next, findings });
  write(join(folder, 'defects.json'), hider.hideIn(defectsOf(asking)));
  for (const list of REVIEWERS) write(join(folder, `list-${list}.md`), readFileSync(join(asking.listed.folder, 'review', site, `blind-${list}.md`), 'utf8'));
  write(join(loop.folder, 'ask', `${site}.key.json`), key);
}

interface Answer {
  id: string;
  label: Label;
  defect: number;
  code?: boolean;
  explained?: boolean;
  items?: string[];
  why?: string;
}

function problemsOf(answers: readonly Answer[], key: AskKey, listed: ReadonlySet<string>): string[] {
  const given = answers.map((answer) => answer.id);
  return [
    ...Object.keys(key.findings).filter((id) => !given.includes(id)).map((id) => `${id} has no answer`),
    ...given.filter((id, i) => given.indexOf(id) !== i).map((id) => `${id} stands twice`),
    ...answers.flatMap(({ id, label, defect, items = [] }) => [
      ...(key.findings[id] === undefined ? [`${id} was not asked`] : []),
      ...(LABELS.includes(label) ? [] : [`${id} has the label ${JSON.stringify(label)}; accepted: ${LABELS.join(', ')}`]),
      ...(Number.isInteger(defect) ? [] : [`${id} has no defect number`]),
      ...items.filter((item) => !listed.has(item)).map((item) => `${id} names ${JSON.stringify(item)}, which is in no blind list`),
    ]),
  ];
}

export interface Agreement {
  same: number;
  of: number;
  /** how many more of the controls the reader calls real than the reviewer did: below 0, the reader is stricter */
  lean: number;
}

/** Takes the answers on one site in, once. The controls are compared and never stored. */
export function learn(loop: Scoring, site: string): { taken: number; controls: Record<Reviewer, Agreement> } {
  const answersFile = join(loop.folder, 'answers', `${site}.json`);
  const keyFile = join(loop.folder, 'ask', `${site}.key.json`);
  if (!existsSync(keyFile)) throw new Error(`${site}: nothing is asked, or the answers are taken in already`);
  const [answers, key] = [readJson<Answer[]>(answersFile), readJson<AskKey>(keyFile)];
  const review = join(readScoring(loop.judged!).folder, 'review', site);
  const listed = new Set(REVIEWERS.flatMap((list) => itemsOf(readFileSync(join(review, `blind-${list}.md`), 'utf8')).map((item) => `${list} ${item}`)));
  const problems = problemsOf(answers, key, listed);
  if (problems.length > 0) throw new Error(`${site}: the answers are not taken in:\n  ${problems.join('\n  ')}`);
  const compared = answers.flatMap(({ id, label }) => (key.findings[id]!.control === undefined ? [] : [{ label, sealed: key.findings[id]!.control }]));
  const agreement = (who: Reviewer): Agreement => ({
    same: compared.filter(({ label, sealed }) => label === sealed[who]).length,
    of: compared.length,
    lean: compared.filter(({ label }) => label === 'real').length - compared.filter(({ sealed }) => sealed[who] === 'real').length,
  });
  const controls = { A: agreement('A'), B: agreement('B') };
  const verdicts = answers.filter(({ id }) => key.findings[id]!.control === undefined).map(({ id, label, defect, code = false, explained = false, items = [], why }): Learned => ({ site, key: key.findings[id]!.key, label, defect, code, explained, items, ...(why === undefined ? {} : { why }) }));
  const folder = learnedFolder(loop);
  mkdirSync(folder, { recursive: true });
  const n = readdirSync(folder).filter((name) => new RegExp(`^${site}-\\d+\\.json$`).test(name)).length + 1;
  const name = join(folder, `${site}-${String(n).padStart(3, '0')}`);
  write(`${name}.json`, { controls, verdicts });
  renameSync(answersFile, `${name}.answers.json`);
  rmSync(keyFile);
  return { taken: verdicts.length, controls };
}
