import { COMMAND_NAMES, finishOutcome, newInvocation, type CommandName, type FactsByCommand, type Outcome } from '../src/outcome';
import { optionTableOf } from '../src/next-steps/options';
import type { HintContext } from '../src/next-steps/types';
import { buildProgram } from '../src/program';
import { fakeIo } from './fake-io';

/** The options of every command of the real program, as `runCli` gives them to the hints. */
export const OPTIONS = optionTableOf(buildProgram(fakeIo('/tmp').io, () => {}));

/** The context of a person at a terminal in a project with a config and git, who started the tool with npx. */
export const BASE_CTX: HintContext = { prefix: 'npx smokejumper', platform: 'linux', options: OPTIONS, hasConfig: true, hasGit: true, terminal: true, ci: false, json: false, quiet: false, given: [] };

export const ctxOf = (over: Partial<HintContext> = {}): HintContext => ({ ...BASE_CTX, ...over });

/** An outcome made the way `runCli` makes it: the defaults of the command, then the facts, then the code. */
export function outcomeOf<K extends CommandName>(command: K, facts: Partial<FactsByCommand[K]> = {}, over: { code?: number; hasConfig?: boolean | null; sub?: string } = {}): Extract<Outcome, { command: K }> {
  const invocation = newInvocation();
  Object.assign(invocation.facts, facts);
  // `null` is a command that never looked for a config; only an absent key means "found"
  invocation.configFound = over.hasConfig === undefined ? true : over.hasConfig;
  return finishOutcome(invocation, command, over.code ?? 0, over.sub) as Extract<Outcome, { command: K }>;
}

/** Text a page, a file name or a diff could hold, which must never reach a shell as code. */
export const HOSTILE_VALUES = [
  `it's`,
  '$(touch /tmp/pwned)',
  '`touch /tmp/pwned`',
  'a\nb',
  'a\u001b[31mb',
  '-rf',
  '--config=evil',
  'a b',
  'x;y',
  'x\u2019;calc;\u2018y',
  '/a&calc',
  '%PATH%',
] as const;

/** The hostile values a hint never prints, on any platform: it names the placeholder in their place. The others are quoted, on a POSIX machine. */
export const NEVER_PRINTED_VALUES: ReadonlySet<string> = new Set([`it's`, '`touch /tmp/pwned`', 'a\nb', 'a\u001b[31mb', '-rf', '--config=evil', 'x\u2019;calc;\u2018y', '/a&calc', '%PATH%']);

interface Variant {
  name: string;
  outcome: Outcome;
}

const v = (name: string, outcome: Outcome): Variant => ({ name, outcome });

/** The run the facts of a variant are of: a hint for the report or the proposals names it, so it never means the latest run instead (H1). */
export const RUN_REF = '20261206-090000-abcd';

const FAILING = { verdict: 'FAIL' as const, findings: 8, gating: 6, url: 'http://localhost:3000' };
const PASSING = { verdict: 'PASS' as const, url: 'http://localhost:3000' };

function runVariants(command: 'run' | 'crawl'): Variant[] {
  const run = (name: string, facts: Partial<FactsByCommand['run']>, over: { code?: number; hasConfig?: boolean } = {}): Variant =>
    v(`${command}: ${name}`, outcomeOf(command, { via: command, runRef: facts.verdict === null ? null : RUN_REF, ...facts }, { code: facts.verdict === 'FAIL' ? 1 : facts.verdict === 'INCOMPLETE' ? 3 : 0, ...over }));
  return [
    run('a first run with many findings', { ...FAILING, specs: 3 }),
    run('a failing run with an earlier run that changed', { ...FAILING, gating: 2, earlierRun: true, changedSince: 4, specs: 3 }),
    run('a failing run with an earlier run that did not change', { ...FAILING, gating: 1, earlierRun: true, changedSince: 0, specs: 3 }),
    run('a first run with a baseline in use', { ...FAILING, baselined: 4, specs: 3 }),
    run('a failing run of another site', { ...FAILING, anonymous: true, specs: null }),
    run('a passing run with no specs', { ...PASSING, specs: 0 }),
    run('a passing run with specs and an earlier run that changed', { ...PASSING, specs: 3, earlierRun: true, changedSince: 2 }),
    run('a passing run with specs', { ...PASSING, specs: 3 }),
    run('a passing run of another site', { ...PASSING, anonymous: true, specs: null }),
    run('a run that skipped passes for the time budget', { verdict: 'INCOMPLETE', skippedPasses: 4, budgetExhausted: true, specs: 3, url: 'http://localhost:3000' }),
    run('a run that ran out of model budget', { verdict: 'INCOMPLETE', skippedPasses: 0, budgetExhausted: true, specs: 3, url: 'http://localhost:3000' }),
    run('a run whose budget ran out with flows skipped', { verdict: 'INCOMPLETE', skippedPasses: 0, budgetExhausted: true, flowsSkipped: 2, specs: 3, url: 'http://localhost:3000' }),
    run('a passing run with a new route that has a parameter', { ...PASSING, specs: 3, newRoutes: ['/products/[id]'] }),
    run('a passing run with a new route that has a parameter and a plain one', { ...PASSING, specs: 3, newRoutes: ['/products/[id]', '/pricing'] }),
    run('an incomplete run with another cause',{ verdict: 'INCOMPLETE', specs: 3, url: 'http://localhost:3000' }),
    run('a passing run with a draft for a new route', { ...PASSING, specs: 3, drafts: 1, newRoutes: ['/new'] }),
    run('a passing run with one new route and no draft', { ...PASSING, specs: 3, newRoutes: ['/new page'] }),
    run('a passing run with two new routes and no draft', { ...PASSING, specs: 3, newRoutes: ['/a', '/b'] }),
    run('a passing run with an address that cannot go into a command', { ...PASSING, specs: 3, url: 'http://a/\nb' }),
    run('a failing run whose folder has no reference to name it by', { ...FAILING, specs: 3, runRef: null }),
    run('a run that stopped before a report', { verdict: null }, { code: 2 }),
  ];
}

const baselineVariants = (): Variant[] => [
  v('baseline: wrote entries from the specs', outcomeOf('baseline', { verdict: 'FAIL', entries: 3, via: 'run', url: 'http://localhost:3000', runRef: RUN_REF })),
  v('baseline: wrote entries from a crawl', outcomeOf('baseline', { verdict: 'FAIL', entries: 3, via: 'crawl', url: 'http://localhost:3000', runRef: RUN_REF })),
  v('baseline: wrote none', outcomeOf('baseline', { verdict: 'PASS', entries: 0, runRef: RUN_REF })),
  v('baseline: the run was incomplete', outcomeOf('baseline', { verdict: 'INCOMPLETE', entries: null, runRef: RUN_REF }, { code: 3 })),
];

const initVariants = (): Variant[] => [
  v('init: created a config', outcomeOf('init', { configCreated: true, framework: 'vite', startURL: 'http://localhost:5173' }, { hasConfig: null })),
  v('init: a config was already there', outcomeOf('init', { configExisted: true, framework: 'generic', startURL: 'http://localhost:3000' })),
  v('init --ci: the config says how the app starts', outcomeOf('init', { configCreated: true, framework: 'generic', startURL: 'http://localhost:3000', ciReady: true })),
  v('init: a config above is used', outcomeOf('init', { configExisted: true, configAbove: true })),
  v('init: its address cannot go into a command', outcomeOf('init', { configCreated: true, startURL: 'http://a/\nb' })),
  v('init: printed the template and wrote nothing', outcomeOf('init', {})),
];

const authVariants = (): Variant[] => [
  v('auth: saved a sign-in, the project has specs', outcomeOf('auth', { saved: true, name: 'admin', specs: 3 })),
  v('auth: saved a sign-in, the project has no spec', outcomeOf('auth', { saved: true, name: 'admin', specs: 0 })),
  v('auth: saved under a name that needs quoting', outcomeOf('auth', { saved: true, name: 'o brien' })),
  v('auth: saved under a name with a quote', outcomeOf('auth', { saved: true, name: "o'brien" })),
  v('auth: saved under a name with a control character', outcomeOf('auth', { saved: true, name: 'a\nb' })),
  v('auth: saved nothing', outcomeOf('auth', { saved: false }, { code: 1 })),
];

const impactVariants = (): Variant[] => [
  v('impact: specs affected', outcomeOf('impact', { affected: 2, newRoutes: 0 })),
  v('impact: a new route', outcomeOf('impact', { affected: 0, newRoutes: 1 })),
  v('impact: new routes, one with a parameter', outcomeOf('impact', { affected: 0, newRoutes: 3, newDynamic: 1 })),
  v('impact: a new route with a parameter', outcomeOf('impact', { affected: 0, newRoutes: 1, newDynamic: 1 })),
  v('impact: nothing affected', outcomeOf('impact', { affected: 0, newRoutes: 0 })),
];

const routesVariants = (): Variant[] => [
  v('routes: some without a spec', outcomeOf('routes', { routes: 5, withoutSpec: 2 })),
  v('routes: all covered', outcomeOf('routes', { routes: 5, withoutSpec: 0 })),
  v('routes: none found', outcomeOf('routes', { routes: 0, withoutSpec: 0 })),
];

const reviewVariants = (): Variant[] => [
  v('review: wrote a pack', outcomeOf('review', { mode: 'pack', runRef: RUN_REF })),
  v('review: ingested an answer', outcomeOf('review', { mode: 'ingest', runRef: RUN_REF })),
  v('review: ingested an answer that updates specs', outcomeOf('review', { mode: 'ingest', runRef: RUN_REF, specUpdates: 2 })),
  v('review: recorded that none ran', outcomeOf('review', { mode: 'not-run', runRef: RUN_REF })),
  v('review: ingested an answer for a folder outside the runs folder', outcomeOf('review', { mode: 'ingest', runRef: null })),
];

const analyzeVariants = (): Variant[] => [
  v('analyze: wrote a pack', outcomeOf('analyze', { mode: 'pack', runRef: RUN_REF })),
  v('analyze: printed the flagged items', outcomeOf('analyze', { mode: 'print', runRef: RUN_REF })),
  v('analyze: ingested an answer', outcomeOf('analyze', { mode: 'ingest', runRef: RUN_REF })),
  v('analyze: printed for a folder outside the runs folder', outcomeOf('analyze', { mode: 'print', runRef: null })),
];

const compareVariants = (): Variant[] => [
  v('compare: kept the choice', outcomeOf('compare', { runRef: 'b', withRef: 'a', persisted: true })),
  v('compare: drew a run outside the runs folder', outcomeOf('compare', { runRef: 'b', withRef: 'a', persisted: false })),
];

const planVariants = (): Variant[] => [
  v('plan: drafted specs', outcomeOf('plan', { mode: 'draft', drafted: 2 })),
  v('plan: ingested specs', outcomeOf('plan', { mode: 'ingest', drafted: 1 })),
  v('plan: wrote a pack', outcomeOf('plan', { mode: 'pack' })),
  v('plan: wrote a refresh pack', outcomeOf('plan', { mode: 'refresh' })),
  v('plan: drafted nothing', outcomeOf('plan', { mode: 'draft', drafted: 0 })),
];

const specVariants = (): Variant[] => [
  v('spec: listed proposals', outcomeOf('spec', { sub: 'proposals', proposals: 2 }, { sub: 'proposals' })),
  v('spec: listed none', outcomeOf('spec', { sub: 'proposals', proposals: 0 }, { sub: 'proposals' })),
  v('spec: accepted one', outcomeOf('spec', { sub: 'accept', accepted: true }, { sub: 'accept' })),
];

const skillsVariants = (): Variant[] => [
  v('skills install: copied files', outcomeOf('skills', { sub: 'install', changed: 2 }, { sub: 'install' })),
  v('skills install: nothing to copy', outcomeOf('skills', { sub: 'install', changed: 0 }, { sub: 'install' })),
  v('skills status: nothing is installed', outcomeOf('skills', { sub: 'status', changed: 8, missing: 8 }, { sub: 'status' })),
  v('skills status: some copies are installed and some are not', outcomeOf('skills', { sub: 'status', changed: 3, missing: 3, installed: 5 }, { sub: 'status' })),
  v('skills status: a copy is old', outcomeOf('skills', { sub: 'status', changed: 1, outdated: 1, installed: 1 }, { sub: 'status' })),
  v('skills status: a copy was edited', outcomeOf('skills', { sub: 'status', changed: 1, edited: 1 }, { sub: 'status' })),
  v('skills status: a copy in the home folder is old', outcomeOf('skills', { sub: 'status', changed: 1, outdatedHome: 1 }, { sub: 'status' })),
  v('skills status: all current', outcomeOf('skills', { sub: 'status', changed: 0 }, { sub: 'status' })),
  v('skills status: copies of the one agent in the project are missing', outcomeOf('skills', { sub: 'status', changed: 1, missing: 1, installed: 5, agentOnly: 'claude' }, { sub: 'status' })),
  v('skills status: copies of the other agent are missing', outcomeOf('skills', { sub: 'status', changed: 1, outdated: 1, installed: 5, agentOnly: 'agents' }, { sub: 'status' })),
];

/** A list of outcomes for every command and every shape of result that has a rule, hostile values included. The one list the tests walk. */
export function variantsOf(command: CommandName): Variant[] {
  switch (command) {
    case 'run':
    case 'crawl':
      return runVariants(command);
    case 'baseline':
      return baselineVariants();
    case 'init':
      return initVariants();
    case 'auth':
      return authVariants();
    case 'impact':
      return impactVariants();
    case 'routes':
      return routesVariants();
    case 'runs':
      return [
        v('runs: none', outcomeOf('runs', { runs: 0 })),
        v('runs: none that could be read', outcomeOf('runs', { runs: 0, unreadable: 2 })),
        v('runs: one', outcomeOf('runs', { runs: 1, latestReport: RUN_REF })),
        v('runs: only a plan pack, no report to open', outcomeOf('runs', { runs: 1, latestReport: null })),
        v('runs: several, the latest has an earlier run', outcomeOf('runs', { runs: 4, comparable: true, latestReport: RUN_REF })),
        v('runs: several, the latest has none', outcomeOf('runs', { runs: 4, latestReport: RUN_REF })),
      ];
    case 'review':
      return reviewVariants();
    case 'analyze':
      return analyzeVariants();
    case 'compare':
      return compareVariants();
    case 'history':
      return [v('history: several runs', outcomeOf('history', { runs: 4 })), v('history: of one route', outcomeOf('history', { runs: 4, route: true })), v('history: one run', outcomeOf('history', { runs: 1 }))];
    case 'plan':
      return planVariants();
    case 'spec':
      return specVariants();
    case 'skills':
      return skillsVariants();
    case 'ignore':
      return [v('ignore: wrote entries', outcomeOf('ignore', { entries: 2 }))];
    case 'report':
      return [v('report: opened', outcomeOf('report', { opened: true, reportPath: '/r/report.html' }))];
    case 'logs':
      return [v('logs: listed', outcomeOf('logs', { sub: 'list', logs: 3 }, { sub: 'list' })), v('logs: showed one', outcomeOf('logs', { sub: 'show', logs: 1 }, { sub: 'show' }))];
    case 'ci':
      return [v('ci: two runs', outcomeOf('ci', { runs: 2 }))];
    case 'comment':
      return [v('comment: created', outcomeOf('comment', { action: 'created' }))];
  }
}

export const ALL_VARIANTS: Variant[] = COMMAND_NAMES.flatMap((c) => variantsOf(c));

/** Flags a person may have typed on any of the commands, all at once: the walk checks that each hinted command still parses with the ones it carries. */
const ALL_GIVEN_FLAGS: HintContext['given'] = [
  { flag: '--base-url', value: 'http://localhost:4000' },
  { flag: '--dev-server', value: true },
  { flag: '--project', value: true },
  { flag: '--spec', value: 'checkout*' },
  { flag: '--viewports', value: '375' },
  { flag: '--lighthouse', value: true },
  { flag: '--auth', value: 'admin' },
  { flag: '--run-id', value: 'pr-42' },
  { flag: '--tag', value: ['smoke', 'nightly'] },
  { flag: '--no-judge', value: true },
  { flag: '--allow-empty', value: true },
  { flag: '--crawl', value: true },
];

/** The contexts every variant is tried in: with and without a config, git and a terminal, and a bare or an npx prefix. */
export const CONTEXTS: Array<{ name: string; ctx: HintContext }> = [
  { name: 'project, git, terminal', ctx: ctxOf() },
  { name: 'no config', ctx: ctxOf({ hasConfig: false }) },
  { name: 'a config that a stopped lookup did not use', ctx: ctxOf({ hasConfig: false, configStopped: true }) },
  { name: 'no git', ctx: ctxOf({ hasGit: false }) },
  { name: 'not a terminal', ctx: ctxOf({ terminal: false }) },
  { name: 'nothing, bare prefix', ctx: ctxOf({ hasConfig: false, hasGit: false, terminal: false, prefix: 'smokejumper' }) },
  { name: 'cwd and config carried', ctx: ctxOf({ cwd: '../my app', config: 'conf ig.mts' }) },
  { name: 'flags of the run carried', ctx: ctxOf({ given: ALL_GIVEN_FLAGS }) },
  { name: 'windows', ctx: ctxOf({ platform: 'win32', cwd: '..', config: 'c.mts' }) },
];
