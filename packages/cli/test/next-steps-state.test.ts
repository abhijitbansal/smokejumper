// A hint is offered only when the state it needs is there (review M8, M10, L2 to L4; D396). Each test builds the outcome a command would
// leave in that state, and reads the hints the real rules make of it. The harness that runs the hinted commands for real is
// `next-steps-works.test.ts`.
import { describe, expect, it } from 'vitest';
import { hintText, nextSteps } from '../src/next-steps';
import { ctxOf, OPTIONS, outcomeOf } from './next-steps-scenarios';

const lines = (outcome: Parameters<typeof nextSteps>[0], ctx = ctxOf()): string[] => nextSteps(outcome, ctx).map(hintText);
const PASS = { verdict: 'PASS' as const, specs: 3, url: 'http://localhost:3000' };

describe('a new route with a parameter is no page to draft from (M8)', () => {
  it('gives the reason and a placeholder for a real path, not the pattern, when the only new route has a parameter', () => {
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/products/[id]'] }))[0]).toBe(
      '1 new route has a parameter in the path and no spec; plan needs a real path for each: npx smokejumper plan <path>',
    );
  });

  it('offers the plain route of two, and says that the other has a parameter', () => {
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/products/[id]', '/pricing'] }))[0]).toBe(
      '1 new route has no spec; 1 more has a parameter in the path, so plan needs a real path for each: npx smokejumper plan /pricing',
    );
  });

  it('offers plan --all only for plain routes, says what it drafts, and says that the one with a parameter is left (H12)', () => {
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/a', '/b', '/shop/[...slug]'] }))[0]).toBe(
      '2 new routes have no spec; plan --all drafts every route with no spec; 1 with a parameter needs a real path: npx smokejumper plan --all',
    );
  });

  it('names the one route in the command, and says in the reason what plan --all drafts when that is the command (H12)', () => {
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/a'] }))[0]).toBe('1 new route has no spec: npx smokejumper plan /a');
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/a', '/b'] }))[0]).toBe(
      '2 new routes have no spec; plan --all drafts every route with no spec: npx smokejumper plan --all',
    );
  });

  it('applies to impact too: plan --all (which drafts every route with no spec, not only the new one) when a plain route is new, a placeholder path when every new route has a parameter (H12)', () => {
    expect(lines(outcomeOf('impact', { affected: 0, newRoutes: 1, newDynamic: 1 }))).toEqual([
      '1 new route has a parameter in the path and no spec; plan needs a real path for each: npx smokejumper plan <path>',
    ]);
    expect(lines(outcomeOf('impact', { affected: 0, newRoutes: 3, newDynamic: 1 }))).toEqual([
      '2 new routes have no spec; plan --all drafts every route with no spec; 1 with a parameter needs a real path: npx smokejumper plan --all',
    ]);
    expect(lines(outcomeOf('impact', { affected: 0, newRoutes: 2, newDynamic: 0 }))).toEqual([
      '2 new routes have no spec; plan --all drafts every route with no spec: npx smokejumper plan --all',
    ]);
    // impact knows the count and not the route, so one new plain route is still plan --all and says so
    expect(lines(outcomeOf('impact', { affected: 0, newRoutes: 1, newDynamic: 0 }))).toEqual([
      '1 new route has no spec; plan --all drafts every route with no spec: npx smokejumper plan --all',
    ]);
  });
});

describe('impact after --no-working-tree offers no run --changed, which counts uncommitted changes (H9)', () => {
  const impact = outcomeOf('impact', { affected: 2, newRoutes: 0, newDynamic: 0 });
  const noTree = [{ flag: '--no-working-tree', value: true as const }];

  it('says what it affects and why there is no command, instead of one that would run other specs', () => {
    expect(nextSteps(impact, ctxOf({ given: [{ flag: '--base', value: 'origin/main' }, ...noTree] }))).toEqual([
      { reason: '2 specs are affected by this diff; run --changed would also count uncommitted changes', command: null },
    ]);
  });

  it('is run --changed as before without the flag (control), and the flag is one that impact has', () => {
    expect(lines(impact, ctxOf({ given: [{ flag: '--base', value: 'origin/main' }] }))[0]).toBe(
      '2 specs are affected by this diff; run only those: npx smokejumper run --changed --base origin/main',
    );
    expect(OPTIONS.get('impact')?.has('--no-working-tree')).toBe(true);
  });
});

describe('a hint for the report or the proposals names the run that was worked on (H1)', () => {
  const OLDER = 'pr-42/20261213-100000-a1b1';

  it('review names the run it reviewed, for the report and for the proposals', () => {
    expect(lines(outcomeOf('review', { mode: 'ingest', runRef: OLDER, specUpdates: 1 }))).toEqual([
      `the review is in the report: npx smokejumper report ${OLDER}`,
      `the review may propose spec edits: npx smokejumper spec proposals ${OLDER}`,
    ]);
    // an answer with no specUpdates proposed nothing (D441)
    expect(lines(outcomeOf('review', { mode: 'ingest', runRef: OLDER }))).toEqual([`the review is in the report: npx smokejumper report ${OLDER}`]);
    expect(lines(outcomeOf('review', { mode: 'not-run', runRef: OLDER }))).toEqual([`the review is in the report: npx smokejumper report ${OLDER}`]);
  });

  it('analyze and compare name their run too', () => {
    expect(lines(outcomeOf('analyze', { mode: 'print', runRef: OLDER }))).toEqual([`the findings are in the report: npx smokejumper report ${OLDER}`]);
    expect(lines(outcomeOf('compare', { runRef: OLDER, withRef: 'pr-42/20261212-100000-a1b0', persisted: true }))[0]).toBe(
      `the report now opens on this comparison: npx smokejumper report ${OLDER}`,
    );
  });

  it('a run, a crawl and a baseline name the run they made', () => {
    const [fail] = nextSteps(outcomeOf('run', { verdict: 'FAIL', findings: 2, gating: 1, specs: 3, runRef: OLDER, earlierRun: true }, { code: 1 }), ctxOf());
    const [incomplete] = nextSteps(outcomeOf('baseline', { verdict: 'INCOMPLETE', runRef: OLDER }, { code: 3 }), ctxOf());

    expect(fail?.command).toBe(`npx smokejumper report ${OLDER}`);
    expect(incomplete?.command).toBe(`npx smokejumper report ${OLDER}`);
  });

  it('gives the reason and no command when the run has no reference the commands find it by', () => {
    expect(nextSteps(outcomeOf('review', { mode: 'ingest', runRef: null, specUpdates: 1 }), ctxOf())).toEqual([
      { reason: 'the review is in the report', command: null },
      { reason: 'the review may propose spec edits', command: null },
    ]);
    expect(nextSteps(outcomeOf('analyze', { mode: 'print', runRef: null }), ctxOf())).toEqual([{ reason: 'the findings are in the report', command: null }]);
    expect(nextSteps(outcomeOf('run', { verdict: 'FAIL', findings: 2, gating: 1, specs: 3, runRef: null, earlierRun: true }, { code: 1 }), ctxOf())[0]?.command).toBeNull();
  });
});

describe('runs offers the report only when report finds one, and a first crawl only when no run was left unread (H2, H15)', () => {
  it('offers report naming the run it would open, in a terminal', () => {
    expect(lines(outcomeOf('runs', { runs: 3, latestReport: '20261206-090000-abcd' }))).toEqual(['open the latest report: npx smokejumper report 20261206-090000-abcd']);
  });

  it('offers no report when the folder holds runs and none has a page, as with only a plan pack', () => {
    expect(lines(outcomeOf('runs', { runs: 1, latestReport: null }))).toEqual([]);
  });

  it('says "no runs yet" only when no run folder was left unread', () => {
    expect(lines(outcomeOf('runs', { runs: 0, unreadable: 0 }))).toEqual(['no runs yet; crawl your app: npx smokejumper crawl <url>']);
    expect(lines(outcomeOf('runs', { runs: 0, unreadable: 2 }))).toEqual([]);
  });
});

describe('compare is offered after runs only when the latest run has an earlier one (M10 a)', () => {
  it('offers compare when it can work', () => {
    expect(lines(outcomeOf('runs', { runs: 2, comparable: true }), ctxOf({ terminal: false }))).toEqual(['see what changed between the last two runs: npx smokejumper compare']);
  });

  it('offers no compare when there are several runs and none is an earlier run of the latest', () => {
    expect(lines(outcomeOf('runs', { runs: 2, comparable: false }), ctxOf({ terminal: false }))).toEqual([]);
  });
});

describe('run is offered after a saved sign-in only when there is a spec (M10 b)', () => {
  const saved = { saved: true, name: 'admin' };

  it('offers run, then the crawl, when the project has a spec', () => {
    expect(lines(outcomeOf('auth', { ...saved, specs: 2 }))).toEqual([
      'the sign-in is saved; run your specs (2 of them use it): npx smokejumper run',
      'or crawl the app signed in with it: npx smokejumper crawl <url> --auth admin',
    ]);
  });

  it('says in true words that plain run runs every spec, and how many use the sign-in (R17)', () => {
    expect(lines(outcomeOf('auth', { ...saved, specs: 1 }))[0]).toBe('the sign-in is saved; run your specs (1 of them uses it): npx smokejumper run');
  });

  it.each([['no spec', 0], ['an unknown number of specs', null]])('offers only the crawl with %s', (_name, specs) => {
    expect(lines(outcomeOf('auth', { ...saved, specs }))).toEqual(['the sign-in is saved; crawl the app signed in with it: npx smokejumper crawl <url> --auth admin']);
  });
});

describe('after a spent budget, --no-model only when no flow would be left without its actions (L4)', () => {
  const spent = { verdict: 'INCOMPLETE' as const, specs: 3, budgetExhausted: true, skippedPasses: 0 };

  it('offers run --no-model when no flow was skipped', () => {
    expect(lines(outcomeOf('run', { ...spent, flowsSkipped: 0 }, { code: 3 }))[0]).toBe('a budget ran out (budget.maxUsdPerRun or budget.maxMinutes); run with no model calls: npx smokejumper run --no-model');
  });

  it('names the budget settings and offers no command when flows were skipped', () => {
    expect(nextSteps(outcomeOf('run', { ...spent, flowsSkipped: 2 }, { code: 3 }), ctxOf())[0]).toEqual({
      reason: '2 flows were skipped, because a budget ran out; raise budget.maxUsdPerRun or budget.maxMinutes',
      command: null,
    });
  });

  it('says one flow, in the singular', () => {
    expect(nextSteps(outcomeOf('run', { ...spent, flowsSkipped: 1 }, { code: 3 }), ctxOf())[0]?.reason).toBe('1 flow was skipped, because a budget ran out; raise budget.maxUsdPerRun or budget.maxMinutes');
  });
});

describe('skills status counts what install can do and names what it cannot (L2, L3)', () => {
  const status = (facts: Partial<Parameters<typeof outcomeOf<'skills'>>[1]>) => outcomeOf('skills', { sub: 'status', ...facts }, { sub: 'status' });

  it('offers no install to a project that holds no copy when the home folder has them (H13)', () => {
    expect(lines(status({ changed: 8, missing: 8, installed: 0, installedHome: 8 }))).toEqual([]);
  });

  it('offers the install when no copy is installed anywhere', () => {
    expect(lines(status({ changed: 8, missing: 8, installed: 0, installedHome: 0 }))).toEqual(['8 copies are not installed here: npx smokejumper skills install']);
  });

  it('says the copies are not installed here, and offers the install, when the project holds others (H13)', () => {
    expect(lines(status({ changed: 3, missing: 3, installed: 5 }))).toEqual(['3 copies are not installed here: npx smokejumper skills install']);
  });

  it.each(['claude', 'agents'] as const)('installs for the one agent the project holds copies for, and for no other (R16): --agent %s', (agent) => {
    expect(lines(status({ changed: 1, missing: 1, installed: 5, agentOnly: agent }))).toEqual([`1 copy is not installed here: npx smokejumper skills install --agent ${agent}`]);
    expect(lines(status({ changed: 1, outdated: 1, installed: 5, agentOnly: agent }))).toEqual([`1 installed copy is older than this version: npx smokejumper skills install --agent ${agent}`]);
  });

  it('installs for every agent when the project holds copies for both (control for R16)', () => {
    expect(lines(status({ changed: 1, missing: 1, installed: 5, agentOnly: null }))).toEqual(['1 copy is not installed here: npx smokejumper skills install']);
  });

  it('says the copies are older than this version when they are installed and old', () => {
    expect(lines(status({ changed: 2, outdated: 2, installed: 2 }))).toEqual(['2 installed copies are older than this version: npx smokejumper skills install']);
  });

  it('names --force and the loss of the edits for an edited copy, and offers no command that would do nothing', () => {
    expect(nextSteps(status({ changed: 1, edited: 1 }), ctxOf())).toEqual([
      { reason: '1 installed copy was edited; skills install leaves it, and --force replaces your edits', command: null },
    ]);
  });

  it('offers the install for the old copies and names --force for the edited ones, in a mixed state', () => {
    expect(lines(status({ changed: 3, outdated: 1, edited: 2, installed: 3 }))).toEqual([
      '1 installed copy is older than this version: npx smokejumper skills install',
      '2 installed copies were edited; skills install leaves them, and --force replaces your edits',
    ]);
  });

  it('offers the global install for copies of the home folder', () => {
    expect(lines(status({ changed: 1, outdatedHome: 1 }))).toEqual(['1 installed copy in your home folder is older than this version: npx smokejumper skills install --global']);
  });

  it('says nothing when every copy is current (control)', () => {
    expect(lines(status({ changed: 0 }))).toEqual([]);
  });
});
