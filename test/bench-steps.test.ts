import { describe, expect, it } from 'vitest';
import { readScoring } from '../bench/config';
import type { SetupLabels } from '../bench/labels';
import { agentsOf } from '../bench/material';
import { commandsIn, firstSteps, setupSteps, STEPS, type Agent, type RunIds, type StepId } from '../bench/steps';
import { newFolder, put, SCORING } from './helpers/bench-scoring';

const IDS: RunIds = { full: new Set(['20270101-000000-aaaa']), specrun: new Set(['20270102-000000-bbbb']) };
const CRAWL = '/x/runs/alpha/b990/.smokejumper/runs/full/20270101-000000-aaaa';
const JOURNEYS = '/x/runs/alpha/b990/.smokejumper/runs/specrun/20270102-000000-bbbb';
/** A line as `bench/tool.ts` writes it. */
const line = (args: string, exit = 0): string => `alpha after exit=${exit} secs=1 at=2027-01-01T00:00:00.000Z run=- args=${args}`;
const stepsOf = (...lines: string[]) => firstSteps(commandsIn(`${lines.join('\n')}\n`), IDS);

/** The ten commands of a site agent and of the lead, in the order of a scoring. */
const TEN: Array<[StepId, string]> = [
  ['crawl', 'crawl https://alpha.example/ --run-id full'],
  ['spec-pack', 'plan --pack / /about --run-id specs'],
  ['review-pack', `review ${CRAWL} --max-pages 8`],
  ['review-attached', `review ${CRAWL} --ingest ${CRAWL}/review/answer.json`],
  ['analysis-pack', `analyze ${CRAWL}`],
  ['analysis-attached', `analyze ${CRAWL} --ingest ${CRAWL}/analysis/answer.json`],
  ['drafts', 'plan --ingest /x/plan/answer.json'],
  ['journeys', 'run --run-id specrun'],
  ['journeys-review-pack', `review ${JOURNEYS}`],
  ['journeys-review-attached', `review ${JOURNEYS} --ingest ${JOURNEYS}/review/answer.json`],
];

describe('STEPS', () => {
  it('are the ten steps of D554, in its order', () => {
    expect(STEPS.map((step) => step.name)).toEqual(['crawl', 'spec pack', 'review pack', 'review attached', 'analysis pack', 'analysis attached', 'drafts taken in', 'journeys run', 'review pack of the journeys', 'review of the journeys attached']);
    expect(STEPS.map((step) => step.id)).toEqual(TEN.map(([id]) => id));
  });
});

describe('commandsIn', () => {
  it('reads the exit code and the words of each line', () => {
    expect(commandsIn(`${line('runs', 2)}\n${line('review x --check')}\n`)).toEqual([{ exit: 2, args: ['runs'] }, { exit: 0, args: ['review', 'x', '--check'] }]);
  });
  it('reads the lines of the earlier scripts, which name no run', () => {
    expect(commandsIn('alpha last exit=1 secs=7 at=01:17 args=run --run-id specrun\n')).toEqual([{ exit: 1, args: ['run', '--run-id', 'specrun'] }]);
  });
  it('refuses a line it cannot read, because a command would be lost', () => {
    expect(() => commandsIn(`${line('runs')}\nalpha after args=crawl\n`)).toThrow('commands.log: cannot read the line "alpha after args=crawl"');
  });
});

describe('firstSteps', () => {
  it('finds each of the ten steps', () => {
    expect(stepsOf(...TEN.map(([, args]) => line(args)))).toEqual(Object.fromEntries(TEN.map(([id]) => [id, true])));
  });

  it('leaves a step without a command out', () => {
    expect(stepsOf(line('plan --ingest a.json'))).toEqual({ drafts: true });
  });

  it('counts the first command of a step only', () => {
    const [failed, worked] = [line(`review ${CRAWL} --ingest a.json`, 1), line(`review ${CRAWL} --ingest b.json`)];
    expect(stepsOf(failed, worked)).toEqual({ 'review-attached': false });
    expect(stepsOf(worked, failed)).toEqual({ 'review-attached': true });
  });

  it.each(TEN)('%s: exit 1 is an error, except for a crawl and a run', (id, args) => {
    expect(stepsOf(line(args, 1))).toEqual({ [id]: id === 'crawl' || id === 'journeys' });
    expect(stepsOf(line(args, 2))).toEqual({ [id]: false });
  });

  it.each([
    `review ${CRAWL} --ingest a.json --check`,
    'review --help',
    'analyze -h',
    `review ${CRAWL} --not-run no-model`,
    `analyze ${CRAWL} --print`,
    'compare',
    'spec accept /x home --proposal d1',
    'spec proposals /x --json',
    'report --print',
  ])('%s is no command of a step', (args) => expect(stepsOf(line(args, 1), line('plan --ingest a.json'))).toEqual({ drafts: true }));

  it('lets the attach that follows a check decide, not the check', () => {
    expect(stepsOf(line(`review ${CRAWL} --ingest a.json --check`, 1), line(`review ${CRAWL} --ingest a.json`))).toEqual({ 'review-attached': true });
  });

  it('takes a flag written with its value', () => {
    expect(stepsOf(line('plan --ingest=a.json'))).toEqual({ drafts: true });
  });

  it.each([
    ['the folder of the journeys', `review ${JOURNEYS}`, 'journeys-review-pack'],
    ['a folder from the working directory', 'review .smokejumper/runs/specrun/20270109-000000-ffff', 'journeys-review-pack'],
    ['the name of the journeys', 'review specrun', 'journeys-review-pack'],
    ['the id of the journeys run', 'review 20270102-000000-bbbb', 'journeys-review-pack'],
    ['an answer file of the journeys and no run', `review latest --ingest=${JOURNEYS}/review/answer.json`, 'journeys-review-attached'],
    ['the id of the crawl after the journeys ran', 'review 20270101-000000-aaaa', 'review-pack'],
    ['the name of the crawl after the journeys ran', 'review full/20270101-000000-aaaa', 'review-pack'],
  ])('knows the run of a review by %s', (_, args, id) => {
    expect(stepsOf(line('run --run-id specrun'), line(args))).toMatchObject({ [id]: true });
  });

  it('takes a review that names no run for the one that was newest then', () => {
    const lines = [line('review --max-pages 8'), line('run --run-id specrun', 1), line('review latest', 2)];
    expect(stepsOf(...lines)).toEqual({ journeys: true, 'review-pack': true, 'journeys-review-pack': false });
  });

  it('a run that left no report does not make the journeys the newest', () => {
    expect(stepsOf(line('run --run-id specrun', 2), line('review'))).toEqual({ journeys: false, 'review-pack': true });
  });

  it('does not take a folder called full above the runs for the crawl', () => {
    expect(stepsOf(line('run'), line('review /full/x'))).toMatchObject({ 'journeys-review-pack': true });
  });
});

const passed = Object.fromEntries(TEN.map(([id]) => [id, true])) as Agent['steps'];
const agent = (site: string, variant: Agent['variant'], steps: Agent['steps'] = passed): Agent => ({ site, variant, steps });
const NOTES = { S1: { site: 'alpha', variant: 'after' }, S2: { site: 'alpha', variant: 'after2' }, S3: { site: 'beta', variant: 'before' } } as const;
const none: SetupLabels = { notes: [], obstacles: [] };
const obstacle = (note: string, weight: number, step: string, kind: 'tool' | 'harness' = 'tool'): SetupLabels => ({ notes: [{ id: note, kind, obstacle: [1] }], obstacles: [{ n: 1, name: 'one', weight, step }] });
const AGENTS = [agent('alpha', 'after'), agent('alpha', 'after2'), agent('beta', 'after'), agent('beta', 'before')];

describe('setupSteps: part 6 of rubric 2', () => {
  it('is one point a step, times the share of the agents that did it, repeats included', () => {
    const agents = [agent('alpha', 'after'), agent('alpha', 'after2', { ...passed, crawl: false }), agent('beta', 'after', { ...passed, crawl: false, drafts: false }), agent('beta', 'before')];
    const { before, after } = setupSteps(agents, [none, none], NOTES);
    // crawl 1 of 3 and drafts 2 of 3, the other eight 3 of 3
    expect(after.points).toBeCloseTo(8 + 1 / 3 + 2 / 3, 10);
    expect(after.steps.slice(0, 2)).toEqual([{ id: 'crawl', passed: 1, of: 3 }, { id: 'spec-pack', passed: 3, of: 3 }]);
    expect(after.failed).toEqual(['alpha after2: crawl', 'beta after: crawl', 'beta after: drafts taken in']);
    expect(before.points).toBe(10);
  });

  it.each([['the first', 0], ['the second', 1]])('an obstacle of weight 3 that %s reviewer names fails that step for the agent that met it', (_, who) => {
    const setups = [none, none];
    setups[who] = obstacle('S2', 3, 'analysis-pack');
    const { before, after } = setupSteps(AGENTS, setups, NOTES);
    expect(after.points).toBeCloseTo(9 + 2 / 3, 10);
    expect(after.failed).toEqual(['alpha after2: analysis pack']);
    expect(before.points).toBe(10);
  });

  it('an agent fails a step once, however much speaks against it', () => {
    const agents = [agent('alpha', 'after', { ...passed, crawl: false }), agent('beta', 'after'), agent('beta', 'before')];
    const { after } = setupSteps(agents, [obstacle('S1', 3, 'crawl'), obstacle('S1', 3, 'crawl')], NOTES);
    expect(after.steps[0]).toEqual({ id: 'crawl', passed: 1, of: 2 });
    expect(after.failed).toEqual(['alpha after: crawl']);
  });

  it.each<[string, SetupLabels]>([
    ['an obstacle of weight 2', obstacle('S1', 2, 'crawl')],
    ['an obstacle at no step', obstacle('S1', 3, 'none')],
    ['a note about the agent’s own program', obstacle('S1', 3, 'crawl', 'harness')],
    ['a note of another scoring', obstacle('S9', 3, 'crawl')],
  ])('%s fails no step', (_, setup) => expect(setupSteps(AGENTS, [setup, none], NOTES).after.points).toBe(10));

  it('gives no figure of a build while a step of one of its agents has no command, and names it', () => {
    const { 'review-pack': _, crawl: __, ...rest } = passed;
    const { before, after } = setupSteps([agent('alpha', 'after', rest), agent('beta', 'before')], [none, none], NOTES);
    expect(after.points).toBeUndefined();
    expect(after.missing).toEqual(['alpha after: crawl', 'alpha after: review pack']);
    expect(before).toMatchObject({ points: 10, missing: [] });
  });
});

describe('agentsOf', () => {
  const base = 'runs/alpha/b990';
  const scored = () => {
    const folder = newFolder();
    put(folder, 'scoring.json', SCORING);
    return folder;
  };

  it('has one agent for each site and build, and one more for a repeat', () => {
    expect(agentsOf(readScoring(scored())).map((a) => `${a.site} ${a.variant}`)).toEqual(['alpha before', 'alpha before2', 'alpha after', 'alpha after2', 'beta before', 'beta after']);
  });

  it('reads the crawl and the spec pack of a repeat from the site, which it got a copy of', () => {
    const folder = scored();
    put(folder, `${base}/commands.log`, `${line('crawl https://alpha.example/', 2)}\n${line('plan --pack /')}\n${line('plan --ingest a.json', 2)}\n`);
    put(folder, `${base}-repeat/commands.log`, `${line('plan --ingest a.json')}\n`);
    const [, , main, repeat] = agentsOf(readScoring(folder));
    expect(main!.steps).toEqual({ crawl: false, 'spec-pack': true, drafts: false });
    expect(repeat!.steps).toEqual({ crawl: false, 'spec-pack': true, drafts: true });
  });

  it('knows a run by its id from the run folders of that agent', () => {
    const folder = scored();
    put(folder, `${base}/.smokejumper/runs/specrun/20270102-000000-bbbb/report.json`, {});
    put(folder, `${base}/commands.log`, `${line('review 20270102-000000-bbbb')}\n`);
    expect(agentsOf(readScoring(folder))[2]!.steps).toEqual({ 'journeys-review-pack': true });
  });

  it('a folder without a log has a command for no step', () => {
    expect(agentsOf(readScoring(scored()))[0]!.steps).toEqual({});
  });
});
