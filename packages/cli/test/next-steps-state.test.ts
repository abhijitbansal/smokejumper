// A hint is offered only when the state it needs is there (review M8, M10, L2 to L4; D396). Each test builds the outcome a command would
// leave in that state, and reads the hints the real rules make of it. The harness that runs the hinted commands for real is
// `next-steps-works.test.ts`.
import { describe, expect, it } from 'vitest';
import { hintText, nextSteps } from '../src/next-steps';
import { ctxOf, outcomeOf } from './next-steps-scenarios';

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

  it('offers plan --all only for plain routes, and says that the one with a parameter is left', () => {
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/a', '/b', '/shop/[...slug]'] }))[0]).toBe(
      '2 new routes have no spec; 1 more has a parameter in the path, so plan needs a real path for each: npx smokejumper plan --all',
    );
  });

  it('is as before when no new route has a parameter (control)', () => {
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/a'] }))[0]).toBe('1 new route has no spec: npx smokejumper plan /a');
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/a', '/b'] }))[0]).toBe('2 new routes have no spec: npx smokejumper plan --all');
  });

  it('applies to impact too: plan --all only when a plain route is new, a placeholder path when every new route has a parameter', () => {
    expect(lines(outcomeOf('impact', { affected: 0, newRoutes: 1, newDynamic: 1 }))).toEqual([
      '1 new route has a parameter in the path and no spec; plan needs a real path for each: npx smokejumper plan <path>',
    ]);
    expect(lines(outcomeOf('impact', { affected: 0, newRoutes: 3, newDynamic: 1 }))).toEqual([
      '2 new routes have no spec; 1 more has a parameter in the path, so plan needs a real path for each: npx smokejumper plan --all',
    ]);
    expect(lines(outcomeOf('impact', { affected: 0, newRoutes: 2, newDynamic: 0 }))).toEqual(['2 new routes have no spec: npx smokejumper plan --all']);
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
      'the sign-in is saved; run the specs that use it: npx smokejumper run',
      'or crawl the app signed in with it: npx smokejumper crawl <url> --auth admin',
    ]);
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

  it('says the copies are not installed, apart from old ones, when none is installed', () => {
    expect(lines(status({ changed: 8, missing: 8 }))).toEqual(['8 copies are not installed here: npx smokejumper skills install']);
  });

  it('says the copies are older than this version when they are installed and old', () => {
    expect(lines(status({ changed: 2, outdated: 2 }))).toEqual(['2 installed copies are older than this version: npx smokejumper skills install']);
  });

  it('names --force and the loss of the edits for an edited copy, and offers no command that would do nothing', () => {
    expect(nextSteps(status({ changed: 1, edited: 1 }), ctxOf())).toEqual([
      { reason: '1 installed copy was edited; skills install leaves it, and --force replaces your edits', command: null },
    ]);
  });

  it('offers the install for the old copies and names --force for the edited ones, in a mixed state', () => {
    expect(lines(status({ changed: 3, outdated: 1, edited: 2 }))).toEqual([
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
