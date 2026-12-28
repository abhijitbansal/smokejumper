import { createHash } from 'node:crypto';
import { join, sep } from 'node:path';
import type { Role, Variant } from './config.ts';
import type { Known } from './figures.ts';
import { aiFindingsOf, problemsIn, crawlOf, ideasOf, type AgentRow, type Finding, type Report } from './report.ts';

/** Mixes what several runs report into lists that do not say which build a line comes from. Nothing here reads a file. */

export type Random = () => number;

/** Numbers from 0 to 1 that depend on the seed alone. */
export function randomOf(seed: string): Random {
  let count = 0;
  return () => createHash('sha256').update(`${seed} ${count++}`).digest().readUInt32BE(0) / 2 ** 32;
}

export function shuffled<T>(values: readonly T[], random: Random): T[] {
  const mixed = [...values];
  for (let i = mixed.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [mixed[i], mixed[j]] = [mixed[j] as T, mixed[i] as T];
  }
  return mixed;
}

export interface Run {
  variant: Variant;
  run: 'crawl' | 'journeys';
  report: Report;
}
export type KeyPart = Record<string, Variant[]>;
type Shown = Record<string, unknown> & { id: string };

const roleOf = (variant: Variant): Role => variant.replace('2', '') as Role;
const numbered = (prefix: string, i: number): string => `${prefix}${String(i + 1).padStart(3, '0')}`;

/** The keys that every build writes, over the builds that write any. */
function commonKeys(rows: ReadonlyArray<{ role: Role; row: object }>): Set<string> {
  const perRole = new Map<Role, Set<string>>();
  for (const { role, row } of rows) perRole.set(role, new Set([...(perRole.get(role) ?? []), ...Object.keys(row)]));
  const [first = new Set<string>(), ...others] = perRole.values();
  return new Set([...first].filter((key) => others.every((keys) => keys.has(key))));
}

const only = (row: object, keys: ReadonlySet<string>): Record<string, unknown> => Object.fromEntries(Object.entries(row).filter(([key]) => keys.has(key)));

function mixed(runs: readonly Run[], prefix: string, take: (report: Report) => AgentRow[] | undefined, random: Random): { rows: Shown[]; key: KeyPart; lines: Record<string, string> } {
  const all = runs.flatMap(({ variant, run, report }) => (take(report) ?? []).map((row) => ({ variant, run, role: roleOf(variant), row })));
  const keys = commonKeys(all);
  // `cites` holds the lines of one run's own pack; the id of a finding is its place in the report; `line` says it was joined
  for (const key of ['cites', 'id', 'line']) keys.delete(key);
  const key: KeyPart = {};
  const lines: Record<string, string> = {};
  const rows = shuffled(all, random).map(({ variant, run, row }, i) => {
    const id = numbered(prefix, i);
    key[id] = [variant];
    if (typeof row.line === 'string') lines[id] = `${run} ${row.line}`;
    return { id, ...only(row, keys) };
  });
  return { rows, key, lines };
}

/** Every finding of the AI review (R...) and every anomaly (N...) of all runs of a site. */
export function aiPool(runs: readonly Run[], random: Random): { ai: Shown[]; anomaly: Shown[]; key: KeyPart; lines: Record<string, string> } {
  const ai = mixed(runs, 'R', aiFindingsOf, random);
  const anomaly = mixed(runs, 'N', (report) => report.analysis?.anomalies, random);
  return { ai: ai.rows, anomaly: anomaly.rows, key: { ...ai.key, ...anomaly.key }, lines: ai.lines };
}

/** The usability ideas of all runs of a site (I...), a list of their own: never a row of the findings. */
export function ideaPool(runs: readonly Run[], random: Random): { rows: Shown[]; key: KeyPart } {
  return mixed(runs, 'I', ideasOf, random);
}

/** A must-fix note of the tool that says why a finding does not fail the run: it would tell a reviewer the answer. */
const messageOf = (finding: Finding): string => finding.message.replace(/ \(not gating: .*\)$/, '');
const routesOf = (findings: readonly Finding[]): string[] => [...new Set(findings.map((finding) => finding.route))].sort();
const inOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface CodeProblem {
  id: string;
  check: string;
  message: string;
  routes: string[];
}

/** What the code checks of all runs say (C...), each message once: the context of the AI findings. */
export function codePool(runs: readonly Run[]): { code: CodeProblem[]; key: KeyPart } {
  const problems = new Map<string, { check: string; message: string; routes: Set<string>; variants: Set<Variant> }>();
  for (const { variant, report } of runs) {
    for (const findings of problemsIn(report).values()) {
      const [check, message] = [findings[0]!.source, messageOf(findings[0]!)];
      const name = `${check}\n${message}`;
      const problem = problems.get(name) ?? { check, message, routes: new Set(), variants: new Set() };
      for (const route of routesOf(findings)) problem.routes.add(route);
      problem.variants.add(variant);
      problems.set(name, problem);
    }
  }
  const key: KeyPart = {};
  const code = [...problems.values()].sort((a, b) => inOrder(a.check, b.check) || inOrder(a.message, b.message)).map(({ check, message, routes, variants }, i) => {
    const id = numbered('C', i);
    key[id] = [...variants];
    return { id, check, message: message.slice(0, 400), routes: [...routes].sort().slice(0, 12) };
  });
  return { code, key };
}

/** Per check, the detail fields that both builds write: any other field would name the build. */
export function sharedKeys(before: readonly Report[], after: readonly Report[]): Record<string, Set<string>> {
  const fields = (reports: readonly Report[]): Map<string, Set<string>> => {
    const found = new Map<string, Set<string>>();
    for (const finding of reports.flatMap((report) => report.findings)) found.set(finding.source, new Set([...(found.get(finding.source) ?? []), ...Object.keys(finding.details ?? {})]));
    return found;
  };
  const [old, now] = [fields(before), fields(after)];
  return Object.fromEntries([...old].filter(([check]) => now.has(check)).map(([check, keys]) => [check, new Set([...keys].filter((key) => now.get(check)!.has(key)))]));
}

export interface CrawlRun {
  variant: Role;
  /** the folder of the run: pictures are named from it */
  folder: string;
  report: Report;
}
export interface RowToLabel {
  id: string;
  check: string;
  message: string;
  selector?: string;
  routes: string[];
  widths: number[];
  count: number;
  details: unknown;
  picture?: string;
}

const MOST_DETAILS = 700;

function rowOf(findings: readonly Finding[], folder: string, details: ReadonlySet<string>): Omit<RowToLabel, 'id'> {
  const first = findings[0]!;
  const shown = only(first.details ?? {}, details);
  const text = JSON.stringify(shown);
  const picture = findings.map((finding) => finding.evidence?.screenshot).find((name) => name !== undefined);
  if (picture !== undefined && !join(folder, picture).startsWith(join(folder, sep))) throw new Error(`a picture leaves its run: ${picture}`);
  return {
    check: first.source,
    message: messageOf(first),
    ...(first.selector === undefined ? {} : { selector: first.selector }),
    routes: routesOf(findings),
    widths: [...new Set(findings.flatMap((finding) => finding.viewports ?? finding.viewport ?? []))].sort((a, b) => a - b),
    count: findings.length,
    details: text.length > MOST_DETAILS ? text.slice(0, MOST_DETAILS) : shown,
    ...(picture === undefined ? {} : { picture: join(folder, picture) }),
  };
}

/**
 * The problems of the code checks that this sitting has to label: every counted one without a label, and as many that have
 * one, mixed in as controls. The reviewer is not told which are which, nor which fail a run.
 */
export function rowsToLabel(input: { site: string; crawls: readonly CrawlRun[]; isKnown: (groupKey: string) => boolean; reporting?: readonly Run[]; details: Record<string, ReadonlySet<string>>; random: Random }): { rows: RowToLabel[]; key: KeyPart; groupKeys: Record<string, string> } {
  const seen = new Map<string, { row: Omit<RowToLabel, 'id'>; variants: Set<Variant> }>();
  for (const { variant, folder, report } of input.crawls) {
    const problems = problemsIn(report);
    for (const groupKey of crawlOf(report).counted.keys()) {
      const findings = problems.get(groupKey)!;
      const entry = seen.get(groupKey) ?? { row: rowOf(findings, folder, input.details[findings[0]!.source] ?? new Set()), variants: new Set<Variant>() };
      entry.variants.add(variant);
      seen.set(groupKey, entry);
    }
  }
  for (const { variant, report } of [...input.crawls, ...(input.reporting ?? [])]) for (const groupKey of problemsIn(report).keys()) seen.get(groupKey)?.variants.add(variant);
  const fresh = [...seen.keys()].filter((groupKey) => !input.isKnown(groupKey));
  const controls = shuffled([...seen.keys()].filter(input.isKnown).sort(), input.random).slice(0, fresh.length);
  const key: KeyPart = {};
  const groupKeys: Record<string, string> = {};
  const rows = shuffled([...fresh, ...controls], input.random).map((groupKey, i) => {
    const id = `${input.site}-r${String(i + 1).padStart(2, '0')}`;
    const { row, variants } = seen.get(groupKey)!;
    key[id] = [...variants];
    groupKeys[id] = groupKey;
    return { id, ...row };
  });
  return { rows, key, groupKeys };
}

const MOST_EXAMPLES = 5;

/** The defects of a site that a reviewer's earlier labels number and that a build still reports, without the labels. */
export function knownDefects(ledger: readonly Known[], site: string, reports: readonly Report[]): Array<{ defect: number; examples: string[] }> {
  const problems = new Map(reports.flatMap((report) => [...problemsIn(report)]));
  const defects = new Map<number, Set<string>>();
  for (const { site: at, groupKey, defect } of ledger) {
    const findings = at === site ? problems.get(groupKey) : undefined;
    if (findings === undefined) continue;
    defects.set(defect, (defects.get(defect) ?? new Set()).add(`${findings[0]!.source}: ${messageOf(findings[0]!).slice(0, 300)} [${routesOf(findings).slice(0, 6).join(', ')}]`));
  }
  return [...defects].map(([defect, examples]) => ({ defect, examples: [...examples].slice(0, MOST_EXAMPLES) })).sort((a, b) => a.defect - b.defect);
}

const POINT = /^(?:[-*] |\d+\. )/;

/** The points of a site agent's `friction.md`. What stands under praise names no obstacle and is left out. */
export function notesIn(log: string): string[] {
  const notes: string[] = [];
  let praise = false;
  let open = false;
  let text = false;
  for (const line of log.split('\n')) {
    if (line.startsWith('#')) [praise, open] = [/worked|observations/i.test(line) && !/\bnot\b|n't/i.test(line), false];
    else if (praise) continue;
    else if (POINT.test(line)) [open] = [true, notes.push(line.replace(POINT, '').trim())];
    else if (open && /^\s+\S/.test(line)) notes.push(`${notes.pop()} ${line.trim()}`);
    else [open, text] = [false, text || line.trim() !== ''];
  }
  if (text && notes.length === 0) throw new Error('the notes hold text and no point of a list: an obstacle would be lost');
  return notes;
}
