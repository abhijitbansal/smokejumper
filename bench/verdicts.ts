import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEWERS, readJson, type Reviewer, type Scoring, type Variant } from './config.ts';
import type { Known, ScoringData } from './figures.ts';
import { nextLedger } from './figures.ts';
import type { Hider } from './hide.ts';
import type { Label } from './labels.ts';
import { hiderFor, runsOfSite } from './layout.ts';
import { aiFindingsOf, problemsIn, type AgentRow, type Finding, type Report } from './report.ts';

/** What is known of a finding by its words (D639): the labels of a sealed sitting, and those a reader of the loop added. */

/** An AI finding, an anomaly, or a problem of a code check. */
export type Kind = 'R' | 'N' | 'P';
export interface Verdict {
  label: Label;
  defect: number;
  code: boolean;
  explained: boolean;
  /** the listed problems it names, as `A 12` */
  items: string[];
}
/** By site and key. `learned`: from a reader of the loop, not from the sealed sitting. */
export type Verdicts = Map<string, Verdict & { learned?: true }>;

/** The fields that say what a finding says. A severity, a picture or a new field of the report does not change its label. */
const WORDS: Record<'R' | 'N', readonly string[]> = { R: ['route', 'title', 'detail', 'loss'], N: ['route', 'title', 'detail', 'evidence', 'suggestion'] };

const digest = (parts: readonly unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const wordsOf = (row: AgentRow, fields: readonly string[]): string => digest(fields.map((field) => row[field] ?? null));
export const keyOf = (kind: 'R' | 'N', row: AgentRow): string => `${kind} ${wordsOf(row, WORDS[kind])}`;
export const keyOfProblem = (groupKey: string): string => `P ${groupKey}`;
/** A build may give the same problem a new group key: then its message says that it is known. */
export const keyOfMessage = (finding: Finding, hider: Hider): string => `M ${digest([finding.source, hider.hide(finding.message.replace(/ \(not gating: .*\)$/, ''))])}`;

export const rowsIn = (kind: 'R' | 'N', report: Report): AgentRow[] => (kind === 'R' ? aiFindingsOf(report) : (report.analysis?.anomalies ?? []));
export const at = (site: string, key: string): string => `${site} ${key}`;

interface PoolFile {
  ai: Array<AgentRow & { id: string }>;
  anomaly: Array<AgentRow & { id: string }>;
  code: Array<{ id: string; check: string; message: string }>;
}

interface Sealed {
  scoring: Scoring;
  data: ScoringData;
}

/** Looks the findings of the sealed runs up in the pool the reviewers read, where every trace of a build is hidden. */
function ofSite({ scoring, data }: Sealed, site: string, take: (key: string, id: string) => void): void {
  const runs = runsOfSite(scoring, site);
  const hider = hiderFor(scoring, runs);
  const pool = readJson<PoolFile>(join(scoring.folder, 'review', site, 'pool.json'));
  const reported = (id: string, variant: Variant): boolean => data.key.findings[site]![id]!.includes(variant);
  // the build that the loop starts from comes first: where two builds say the same words, its label counts
  const reviewed = [...runs.reviewed].sort((a, b) => Number(b.variant === 'after') - Number(a.variant === 'after'));
  for (const kind of ['R', 'N'] as const) {
    const rows = kind === 'R' ? pool.ai : pool.anomaly;
    const present = WORDS[kind].filter((field) => rows.some((row) => field in row));
    const waiting = new Map<string, string[]>();
    for (const row of rows) waiting.set(wordsOf(row, present), [...(waiting.get(wordsOf(row, present)) ?? []), row.id]);
    for (const { variant, report } of reviewed) {
      for (const row of rowsIn(kind, report)) {
        const words = wordsOf(hider.hideIn(row) as AgentRow, present);
        const same = waiting.get(words) ?? [];
        const id = same.find((name) => reported(name, variant));
        if (id === undefined) throw new Error(`${site}: a finding of the sealed runs is not in its pool: ${JSON.stringify(row.title)}`);
        waiting.set(words, same.filter((name) => name !== id));
        take(keyOf(kind, row), id);
      }
    }
  }
  const byMessage = new Map(pool.code.map((c) => [`${c.check}\n${c.message}`, c.id]));
  for (const { report } of reviewed) {
    for (const [first] of problemsIn(report).values()) {
      const id = byMessage.get(`${first!.source}\n${hider.hide(first!.message.replace(/ \(not gating: .*\)$/, '').slice(0, 400))}`);
      if (id !== undefined) for (const key of [keyOfMessage(first!, hider), keyOfProblem(first!.groupKey)]) take(key, id);
    }
  }
  for (const [id, groupKey] of Object.entries(data.key.rows[site]!)) take(keyOfProblem(groupKey), id);
}

/** The verdicts of one reviewer of the sealed sitting, for its AI findings and for what its code checks say of listed problems. */
export function sealedVerdicts(sealed: Sealed, who: Reviewer): Verdicts {
  const { data } = sealed;
  const verdicts: Verdicts = new Map();
  for (const site of data.sites) {
    const labels = data.reviewers[who].sites[site]!;
    const byId = new Map([...labels.pool, ...labels.rows].map((label) => [label.id, label]));
    const itemsBy = new Map<string, string[]>();
    for (const { list, item, ids } of labels.blind) for (const id of ids) itemsBy.set(id, [...(itemsBy.get(id) ?? []), `${list} ${item}`]);
    ofSite(sealed, site, (key, id) => {
      const known = verdicts.get(at(site, key));
      const items = itemsBy.get(id) ?? [];
      if (known !== undefined) {
        // one problem of the code checks has an id for its message and one for its group key
        if (!/^[RN] /.test(key)) known.items = [...new Set([...known.items, ...items])];
        return;
      }
      const label = byId.get(id);
      verdicts.set(at(site, key), { label: label?.label ?? 'unverified', defect: label?.defect ?? -1, code: label?.code === true, explained: label?.explained === true, items: [...items] });
    });
  }
  return verdicts;
}

/** One answer of a reader of the loop. It stands for both reviewers; `defect` is a number of reviewer A or a new one. */
export interface Learned extends Verdict {
  site: string;
  key: string;
  why?: string;
}
export const learnedFolder = (scoring: Scoring): string => join(scoring.folder, 'learned');

export function learnedIn(scoring: Scoring): Learned[] {
  const folder = learnedFolder(scoring);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => /-\d+\.json$/.test(name)).sort().flatMap((name) => readJson<{ verdicts: Learned[] }>(join(folder, name)).verdicts);
}

/** Defects that no reviewer of the sealed sitting has numbered are kept apart from theirs. */
const NEW_DEFECTS = 1_000_000;

export interface KnownWords {
  verdicts: Record<Reviewer, Verdicts>;
  /** the labels of the problems of the code checks, by group key */
  ledger: Record<Reviewer, Known[]>;
}

/** All that is known: the sealed labels, and each learned one where the sealed sitting says nothing. The first one stays. */
export function knownWords(sealed: Sealed, learned: readonly Learned[]): KnownWords {
  const verdicts = { A: sealedVerdicts(sealed, 'A'), B: sealedVerdicts(sealed, 'B') };
  const ledger = nextLedger(sealed.data);
  const toB = new Map([...verdicts.A].map(([name, { defect }]) => [`${name.split(' ')[0]} ${defect}`, verdicts.B.get(name)?.defect]));
  for (const { site, key, why: _, ...verdict } of learned) {
    for (const who of REVIEWERS) {
      const mine = who === 'A' ? undefined : toB.get(`${site} ${verdict.defect}`);
      const own = { ...verdict, defect: who === 'A' ? verdict.defect : (mine ?? NEW_DEFECTS + verdict.defect), learned: true as const };
      if (!verdicts[who].has(at(site, key))) verdicts[who].set(at(site, key), own);
      const groupKey = key.startsWith('P ') ? key.slice(2) : undefined;
      if (groupKey !== undefined && !ledger[who].some((k) => k.site === site && k.groupKey === groupKey)) ledger[who].push({ site, groupKey, label: own.label, defect: own.defect });
    }
  }
  return { verdicts, ledger };
}
