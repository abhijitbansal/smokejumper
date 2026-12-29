/** The files the two blind reviewers write (`briefs/reviewer.md`, `briefs/reviewer-setup.md`), and what is wrong with one. */
import { NO_STEP } from './steps.ts';

export const LABELS = ['real', 'trivial', 'false', 'unverified'] as const;
export type Label = (typeof LABELS)[number];
export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];
export type List = 'A' | 'B';
/** A usability idea is judged apart: it is no finding, and it has no defect and no severity. */
export const IDEA_LABELS = ['real', 'trivial', 'false'] as const;
export type IdeaLabel = (typeof IDEA_LABELS)[number];

export interface FindingLabel {
  id: string;
  label: Label;
  /** a number per site: the same defect has the same number, however it is worded */
  defect: number;
  why?: string;
  /** a finding of the AI review: a code check names the same defect at the same place */
  code?: boolean;
  /** an anomaly: it says what happens, why, and what to do */
  explained?: boolean;
}

export interface ListedItem {
  list: List;
  item: string;
  /** every finding that names this problem */
  ids: string[];
  severity: Severity;
}

type Answers = Record<string, number[] | undefined>;

export interface SiteLabels {
  rows: FindingLabel[];
  pool: FindingLabel[];
  blind: ListedItem[];
  /** five answers from 0 to 3 per letter; the unseen sites have none. `why` is for people. */
  clarity?: Answers;
  /** the same with the summary of the report shown, for the builds that write one (`shown.ts`) */
  clarityShown?: Answers;
  /** only where the material holds usability ideas */
  ideas?: Array<{ id: string; label: IdeaLabel; why?: string }>;
}

/** What the reviewers of a site were given. */
export interface SiteMaterial {
  rows: string[];
  pool: string[];
  code: string[];
  blind: Record<List, string[]>;
  letters: string[];
  /** the ids of the usability ideas */
  ideas?: string[];
  /** the defects of this site that this reviewer's list already numbers; absent: the numbers are free */
  defects?: number[];
  /** the first number that no earlier label of this site has */
  firstNew?: number;
}

/** New defects start here, or after the highest number of the earlier labels. */
export const FIRST_NEW_DEFECT = 1001;

const isOneOf = (value: unknown, accepted: readonly string[]): boolean => accepted.includes(value as string);

function idProblems(where: string, got: readonly string[], want: readonly string[], missing: string): string[] {
  const wanted = new Set(want);
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const id of got) {
    if (!wanted.has(id)) problems.push(`${where}: ${id} is not in the material`);
    else if (seen.has(id)) problems.push(`${where}: ${id} stands twice`);
    seen.add(id);
  }
  return [...problems, ...want.filter((id) => !seen.has(id)).map((id) => `${where}: ${id} ${missing}`)];
}

function labelProblems(where: string, labels: readonly FindingLabel[]): string[] {
  return labels.flatMap((l) => [
    ...(isOneOf(l.label, LABELS) ? [] : [`${where}: ${l.id} has the label ${JSON.stringify(l.label)}; accepted: ${LABELS.join(', ')}`]),
    ...(Number.isInteger(l.defect) ? [] : [`${where}: ${l.id} has no defect number`]),
  ]);
}

function ideaProblems(labels: SiteLabels, ids: readonly string[]): string[] {
  const ideas = labels.ideas ?? [];
  return [
    ...idProblems('ideas', ideas.map((idea) => idea.id), ids, 'has no label'),
    ...ideas.filter((idea) => !isOneOf(idea.label, IDEA_LABELS)).map((idea) => `ideas: ${idea.id} has the label ${JSON.stringify(idea.label)}; accepted: ${IDEA_LABELS.join(', ')}`),
  ];
}

function blindProblems(items: readonly ListedItem[], material: SiteMaterial): string[] {
  const ids = new Set([...material.rows, ...material.pool, ...material.code]);
  return (['A', 'B'] as const).flatMap((list) => {
    const mine = items.filter((item) => item.list === list);
    const where = `blind ${list}`;
    return [
      ...idProblems(where, mine.map((item) => item.item), material.blind[list], 'is not there'),
      ...mine.flatMap((item) => item.ids.filter((id) => !ids.has(id)).map((id) => `${where}: ${item.item} names ${id}, which is not in the material`)),
      ...mine.filter((item) => !isOneOf(item.severity, SEVERITIES)).map((item) => `${where}: ${item.item} has the severity ${JSON.stringify(item.severity)}; accepted: ${SEVERITIES.join(', ')}`),
    ];
  });
}

/** Five answers, each from 0 to 3. */
export const isWholeAnswer = (answers: number[] | undefined): boolean => Array.isArray(answers) && answers.length === 5 && answers.every((n) => typeof n === 'number' && n >= 0 && n <= 3);

export function problemsOf(labels: SiteLabels, material: SiteMaterial): string[] {
  const clarityProblems = (name: 'clarity' | 'clarityShown'): string[] => material.letters.filter((letter) => !isWholeAnswer(labels[name]?.[letter])).map((letter) => `${name} ${letter}: five numbers from 0 to 3 are needed`);
  const missing = (['rows', 'pool', 'blind'] as const).filter((name) => !Array.isArray(labels[name]));
  if (missing.length > 0) return missing.map((name) => `${name}: a list is needed`);
  const { defects, firstNew = FIRST_NEW_DEFECT } = material;
  const oddDefects = defects === undefined ? [] : labels.rows.filter((r) => Number.isInteger(r.defect) && r.defect < firstNew && !defects.includes(r.defect));
  return [
    ...idProblems('rows', labels.rows.map((r) => r.id), material.rows, 'has no label'),
    ...labelProblems('rows', labels.rows),
    ...oddDefects.map((r) => `rows: ${r.id} has the defect ${r.defect}, which is not in the list of known defects; new ones start at ${firstNew}`),
    ...idProblems('pool', labels.pool.map((r) => r.id), material.pool, 'has no label'),
    ...labelProblems('pool', labels.pool),
    ...labels.pool.filter((r) => typeof r.code !== 'boolean').map((r) => `pool: ${r.id} does not say \`code\``),
    ...labels.pool.filter((r) => r.id.startsWith('N') && typeof r.explained !== 'boolean').map((r) => `pool: ${r.id} does not say \`explained\``),
    ...blindProblems(labels.blind, material),
    ...ideaProblems(labels, material.ideas ?? []),
    ...clarityProblems('clarity'),
    ...(labels.clarityShown === undefined ? [] : material.letters.filter((letter) => letter in labels.clarityShown!).filter((letter) => !isWholeAnswer(labels.clarityShown![letter])).map((letter) => `clarityShown ${letter}: five numbers from 0 to 3 are needed`)),
  ];
}

export interface Obstacle {
  n: number;
  name: string;
  /** 1: a message of the tool solved it; 2: it needed the docs; 3: no setting solves it */
  weight: number;
  /** the step of rubric 2 at which it was met, or `none`; labels of earlier sittings have none */
  step?: string;
  /** it stopped an agent, cost it work or misled it (`BLOCKED`); labels of earlier sittings do not say */
  blocked?: boolean;
}

/** When an obstacle counts as real difficulty (D638). The reviewers read this sentence in `review/blocked.json`. */
export const BLOCKED =
  'true when an agent, with the skill and the messages of the tool, could not finish what it was doing, lost work or had to do it again, or went on with a wrong result; false when it found its way and was only slowed or annoyed';

export interface SetupLabels {
  notes: Array<{ id: string; kind: 'tool' | 'harness' | 'site' | 'none'; obstacle: number[] }>;
  obstacles: Obstacle[];
}

const KINDS = ['tool', 'harness', 'site', 'none'];

function stepProblems(obstacles: readonly Obstacle[], steps: readonly string[]): string[] {
  const accepted = [...steps, NO_STEP];
  return obstacles
    .filter((o) => !isOneOf(o.step, accepted))
    .map((o) => `setup: the obstacle ${o.n} has ${o.step === undefined ? 'no step' : `the step ${JSON.stringify(o.step)}`}; accepted: ${accepted.join(', ')}`);
}

/** `steps`: the step ids of a sitting that asks for them; `asksBlocked`: it asks who was blocked. Earlier labels read as before. */
export function problemsOfSetup(setup: SetupLabels, ids: readonly string[], steps?: readonly string[], asksBlocked = false): string[] {
  const defined = setup.obstacles.map((o) => o.n);
  return [
    ...idProblems('setup', setup.notes.map((n) => n.id), ids, 'has no label'),
    ...setup.notes.filter((n) => !KINDS.includes(n.kind)).map((n) => `setup: ${n.id} has the kind ${JSON.stringify(n.kind)}; accepted: ${KINDS.join(', ')}`),
    ...setup.notes.flatMap((n) => n.obstacle.filter((o) => !defined.includes(o)).map((o) => `setup: ${n.id} names the obstacle ${o}, which is not defined`)),
    ...setup.notes.filter((n) => n.kind === 'tool' && n.obstacle.length === 0).map((n) => `setup: ${n.id} is about the tool and names no obstacle`),
    ...defined.filter((n, i) => defined.indexOf(n) !== i).map((n) => `setup: the obstacle ${n} is defined twice`),
    ...setup.obstacles.filter((o) => ![1, 2, 3].includes(o.weight)).map((o) => `setup: the obstacle ${o.n} has the weight ${o.weight}; accepted: 1, 2, 3`),
    ...(steps === undefined ? [] : stepProblems(setup.obstacles, steps)),
    ...(asksBlocked ? setup.obstacles.filter((o) => typeof o.blocked !== 'boolean').map((o) => `setup: the obstacle ${o.n} does not say \`blocked\`; accepted: true, false`) : []),
  ];
}
