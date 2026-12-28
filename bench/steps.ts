import type { Role, Variant } from './config.ts';
import type { SetupLabels } from './labels.ts';
import { sum } from './numbers.ts';

/**
 * Part 6 of rubric 2 (D554): ten setup steps of a site agent, one point each, times the share of the agents that did the step
 * without trouble. Which command of `commands.log` is which step stands here. Nothing here reads a file.
 */

export const STEPS = [
  { id: 'crawl', name: 'crawl', what: 'the tool crawls the site' },
  { id: 'spec-pack', name: 'spec pack', what: 'the spec pack is made (plan --pack)' },
  { id: 'review-pack', name: 'review pack', what: 'the review pack of the crawl is made (review), and its files are read' },
  { id: 'review-attached', name: 'review attached', what: 'the answers of that review are written, checked and attached (review --ingest)' },
  { id: 'analysis-pack', name: 'analysis pack', what: 'the analysis pack is made (analyze), and its files are read' },
  { id: 'analysis-attached', name: 'analysis attached', what: 'the answer of the analysis is written and attached (analyze --ingest)' },
  { id: 'drafts', name: 'drafts taken in', what: 'the spec drafts are written from the spec pack and taken in (plan --ingest)' },
  { id: 'journeys', name: 'journeys run', what: 'the drafts are accepted and the journeys run (spec accept, run)' },
  { id: 'journeys-review-pack', name: 'review pack of the journeys', what: 'the review pack of the journeys is made (review), and its files are read' },
  { id: 'journeys-review-attached', name: 'review of the journeys attached', what: 'the answers of that review, the invariants included, are written and attached' },
] as const;
export type StepId = (typeof STEPS)[number]['id'];
/** An obstacle that belongs to none of the steps. */
export const NO_STEP = 'none';

/** One line of `commands.log`, as `tool.ts` writes it. */
export interface Logged {
  exit: number;
  args: string[];
}

/** The lines of the first scripts hold no run id and no full time, but the same two fields that count here. */
const LINE = /^\S+ \S+ exit=(\d+) .*? args=(.*)$/;

export const commandsIn = (log: string): Logged[] =>
  log
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [, exit, args] = LINE.exec(line) ?? [];
      if (exit === undefined || args === undefined) throw new Error(`commands.log: cannot read the line ${JSON.stringify(line)}`);
      return { exit: Number(exit), args: args.split(' ').filter((word) => word !== '') };
    });

/** The ids of the runs of one agent, so that a review that names only an id can be told apart. */
export interface RunIds {
  full: ReadonlySet<string>;
  specrun: ReadonlySet<string>;
}
type RunName = keyof RunIds;

const RUN_FOLDER = /(?:^|(?:^|[/=])runs\/)(full|specrun)(?:\/|$)/;

/** The run a `review` names: by its folder, its name or its id, in the run or in the answer files. */
function runNamed(words: readonly string[], ids: RunIds): RunName | undefined {
  for (const word of words) {
    const folder = RUN_FOLDER.exec(word)?.[1] as RunName | undefined;
    if (folder !== undefined) return folder;
    const parts = word.split('/');
    const id = (['full', 'specrun'] as const).find((name) => parts.some((part) => ids[name].has(part)));
    if (id !== undefined) return id;
  }
  return undefined;
}

/** `journeysRan`: a review that names no run means the newest one, which is the journeys once they have run. */
function stepOf([command, ...words]: readonly string[], journeysRan: boolean, ids: RunIds): StepId | undefined {
  const has = (flag: string): boolean => words.some((word) => word === flag || word.startsWith(`${flag}=`));
  // `--check` is made to find mistakes, and a call for help does nothing
  if (['--check', '--help', '-h'].some(has)) return undefined;
  switch (command) {
    case 'crawl':
      return 'crawl';
    case 'run':
      return 'journeys';
    case 'plan':
      return has('--pack') ? 'spec-pack' : has('--ingest') ? 'drafts' : undefined;
    case 'analyze':
      return has('--print') ? undefined : has('--ingest') ? 'analysis-attached' : 'analysis-pack';
    case 'review': {
      if (has('--not-run')) return undefined;
      const step = has('--ingest') ? 'review-attached' : 'review-pack';
      return (runNamed(words, ids) ?? (journeysRan ? 'specrun' : 'full')) === 'full' ? step : `journeys-${step}`;
    }
    default:
      return undefined;
  }
}

/** Per step, whether its first command ended without an error. A step without a command is not there. */
export function firstSteps(commands: readonly Logged[], ids: RunIds): Partial<Record<StepId, boolean>> {
  const steps: Partial<Record<StepId, boolean>> = {};
  let journeysRan = false;
  for (const { exit, args } of commands) {
    const step = stepOf(args, journeysRan, ids);
    if (step === undefined) continue;
    // a crawl and a run that found something end with 1
    const ended = exit === 0 || (exit === 1 && (step === 'crawl' || step === 'journeys'));
    if (step === 'journeys' && ended) journeysRan = true;
    steps[step] ??= ended;
  }
  return steps;
}

/** One site agent: a site and a build, or its repeat. */
export interface Agent {
  site: string;
  variant: Variant;
  steps: Partial<Record<StepId, boolean>>;
}

export interface StepsScore {
  /** absent while a step of an agent has no command: then the evidence is missing and there is no figure */
  points?: number;
  steps: Array<{ id: StepId; passed: number; of: number }>;
  /** `<site> <build>: <step>` for every step an agent did with trouble */
  failed: string[];
  missing: string[];
}

const BLOCKING = 3;

/** `<site> <build> <step>` for every agent that a reviewer says met an obstacle no setting solves. */
function blockedBy(setups: readonly SetupLabels[], notes: Record<string, { site: string; variant: Variant }>): Set<string> {
  const blocked = new Set<string>();
  for (const setup of setups) {
    const at = new Map(setup.obstacles.filter((o) => o.weight === BLOCKING && o.step !== undefined && o.step !== NO_STEP).map((o) => [o.n, o.step]));
    for (const note of setup.notes.filter((n) => n.kind === 'tool')) {
      const source = notes[note.id];
      if (source === undefined) continue;
      for (const n of note.obstacle) if (at.has(n)) blocked.add(`${source.site} ${source.variant} ${at.get(n)}`);
    }
  }
  return blocked;
}

function scoreOf(agents: readonly Agent[], blocked: ReadonlySet<string>): StepsScore {
  const did = (agent: Agent, id: StepId): boolean => agent.steps[id] === true && !blocked.has(`${agent.site} ${agent.variant} ${id}`);
  const named = (wanted: (agent: Agent, id: StepId) => boolean): string[] =>
    agents.flatMap((agent) => STEPS.filter(({ id }) => wanted(agent, id)).map(({ name }) => `${agent.site} ${agent.variant}: ${name}`));
  const missing = named((agent, id) => agent.steps[id] === undefined);
  const steps = STEPS.map(({ id }) => ({ id, passed: agents.filter((agent) => did(agent, id)).length, of: agents.length }));
  const failed = named((agent, id) => agent.steps[id] !== undefined && !did(agent, id));
  return { ...(missing.length > 0 ? {} : { points: sum(steps.map((step) => step.passed / step.of)) }), steps, failed, missing };
}

/** Both reviewers speak against a step alike, so there is one figure a build and not one a reviewer. */
export function setupSteps(agents: readonly Agent[], setups: readonly SetupLabels[], notes: Record<string, { site: string; variant: Variant }>): Record<Role, StepsScore> {
  const blocked = blockedBy(setups, notes);
  const ofBuild = (role: Role): StepsScore => scoreOf(agents.filter((agent) => agent.variant.replace('2', '') === role), blocked);
  return { before: ofBuild('before'), after: ofBuild('after') };
}
