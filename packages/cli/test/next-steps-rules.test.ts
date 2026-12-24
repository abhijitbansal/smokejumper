import { describe, expect, it } from 'vitest';
import { COMMAND_NAMES } from '../src/outcome';
import { firedRules, hintText, nextSteps, RULES, SILENT } from '../src/next-steps';
import { buildProgram } from '../src/program';
import { fakeIo } from './fake-io';
import { ALL_VARIANTS, CONTEXTS, ctxOf, outcomeOf, variantsOf } from './next-steps-scenarios';

const lines = (outcome: Parameters<typeof nextSteps>[0], ctx = ctxOf()): string[] => nextSteps(outcome, ctx).map(hintText);

/** the run the facts are of: a hint for the report names it (H1), so `report` never opens another run */
const RUN = '20261206-090000-abcd';
const FAIL = { verdict: 'FAIL' as const, findings: 8, gating: 6, specs: 3, url: 'http://localhost:3000', runRef: RUN };
const PASS = { verdict: 'PASS' as const, specs: 3, url: 'http://localhost:3000', runRef: RUN };
const REPORT_HINT = `6 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN}`;

describe('nextSteps: the first hint is the most useful one for the result (design 2)', () => {
  it('a failing first run with many findings offers a baseline first, then the report', () => {
    expect(lines(outcomeOf('run', { ...FAIL, via: 'run' }, { code: 1 }))).toEqual([
      '6 findings fail a first run; baseline them, so only new ones fail: npx smokejumper baseline',
      REPORT_HINT,
    ]);
  });

  it('a failing first crawl of the project offers the baseline of the same crawl', () => {
    expect(lines(outcomeOf('crawl', { ...FAIL, via: 'crawl', specs: null }, { code: 1 }))[0]).toBe(
      '6 findings fail a first run; baseline them, so only new ones fail: npx smokejumper baseline --crawl http://localhost:3000',
    );
  });

  it('a failing run with an earlier one says how to fix, then offers compare because something changed', () => {
    expect(lines(outcomeOf('run', { ...FAIL, gating: 2, earlierRun: true, changedSince: 4 }, { code: 1 }))).toEqual([
      `2 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN}`,
      '4 findings are new, fixed or failing only now: npx smokejumper compare',
    ]);
  });

  it('offers compare for exactly one changed problem, and not for none', () => {
    expect(lines(outcomeOf('run', { ...PASS, earlierRun: true, changedSince: 1 }))).toContain('1 finding is new, fixed or failing only now: npx smokejumper compare');
    expect(lines(outcomeOf('run', { ...PASS, earlierRun: true, changedSince: 0 })).join('\n')).not.toContain('compare');
  });

  it('a failing run with a baseline in use, or with few findings, offers no baseline', () => {
    expect(lines(outcomeOf('run', { ...FAIL, baselined: 2 }, { code: 1 }))).toEqual([REPORT_HINT]);
    expect(lines(outcomeOf('run', { ...FAIL, gating: 4 }, { code: 1 }))).toEqual([`4 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN}`]);
  });

  it('a failing run that is not a first run offers no baseline, however many findings', () => {
    expect(lines(outcomeOf('run', { ...FAIL, earlierRun: true, changedSince: 0 }, { code: 1 }))).toEqual([REPORT_HINT]);
  });

  it('a passing run with no specs offers specs first', () => {
    expect(lines(outcomeOf('run', { ...PASS, specs: 0 }))).toEqual(['no specs yet; draft some for the pages found: npx smokejumper plan --all']);
  });

  it('a passing run with specs in a git repository offers the changed-only run with a placeholder for the ref', () => {
    expect(lines(outcomeOf('run', PASS))).toEqual(['on a pull request, run only the specs its diff touches: npx smokejumper run --changed --base <ref>']);
  });

  it('a run that skipped passes for the time budget names budget.maxMinutes and a flag that cuts the work', () => {
    const skipped = { verdict: 'INCOMPLETE' as const, specs: 3, skippedPasses: 4, budgetExhausted: true, url: 'http://localhost:3000', runRef: RUN };
    expect(lines(outcomeOf('run', skipped, { code: 3 }))).toEqual([
      '4 page passes were skipped, because budget.maxMinutes ran out; run less each time: npx smokejumper run --changed --base <ref>',
      `the report says what the run could not check: npx smokejumper report ${RUN}`,
    ]);
    expect(lines(outcomeOf('crawl', { ...skipped, specs: null }, { code: 3 }))[0]).toBe(
      '4 page passes were skipped, because budget.maxMinutes ran out; run less each time: npx smokejumper crawl http://localhost:3000 --max-pages <n>',
    );
    expect(lines(outcomeOf('run', skipped, { code: 3 }), ctxOf({ hasGit: false }))[0]).toBe(
      '4 page passes were skipped, because budget.maxMinutes ran out; run less each time: npx smokejumper run --spec <glob>',
    );
  });

  it('a run that ran out of model budget names both budget keys and the flag that stops model calls', () => {
    expect(lines(outcomeOf('run', { verdict: 'INCOMPLETE', specs: 3, budgetExhausted: true, skippedPasses: 0 }, { code: 3 }))[0]).toBe(
      'a budget ran out (budget.maxUsdPerRun or budget.maxMinutes); run with no model calls: npx smokejumper run --no-model',
    );
  });

  it('does not offer --no-model to a run that was already started with it', () => {
    const given = ctxOf({ given: [{ flag: '--no-model', value: true }] });
    expect(lines(outcomeOf('run', { verdict: 'INCOMPLETE', specs: 3, budgetExhausted: true }, { code: 3 }), given).join('\n')).not.toContain('--no-model');
  });

  it('a new route with no draft offers a spec for that route, quoted', () => {
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/new page'] }))[0]).toBe("1 new route has no spec: npx smokejumper plan '/new page'");
    expect(lines(outcomeOf('run', { ...PASS, newRoutes: ['/a', '/b'] }))[0]).toBe('2 new routes have no spec; plan --all drafts every route with no spec: npx smokejumper plan --all');
  });

  it('a draft for a new route is read, not drafted again: the hint has no command', () => {
    expect(nextSteps(outcomeOf('run', { ...PASS, drafts: 1, newRoutes: ['/new'] }), ctxOf())[0]).toEqual({
      reason: '1 draft spec was written for new routes; check the text, then set status to approved',
      command: null,
    });
  });

  it('a first crawl with no config offers a config, and the foreign site of a project offers nothing that needs the project', () => {
    expect(lines(outcomeOf('crawl', { ...PASS, specs: null }, { hasConfig: false }), ctxOf({ hasConfig: false }))).toEqual([
      'to keep specs, a baseline and the history of runs for this app, make a config: npx smokejumper init',
    ]);
    const foreign = lines(outcomeOf('crawl', { ...FAIL, specs: null, anonymous: true, newRoutes: ['/x'] }, { code: 1 }));
    expect(foreign).toEqual([REPORT_HINT]);
  });

  it('a first crawl after a stopped lookup offers no init: a config is there, and the rule kept the command from using it (R5)', () => {
    const stopped = ctxOf({ hasConfig: false, configStopped: true });

    expect(lines(outcomeOf('crawl', { ...PASS, specs: null }, { hasConfig: false }), stopped)).toEqual([]);
    expect(lines(outcomeOf('skills', { sub: 'install', changed: 0 }, { hasConfig: false, sub: 'install' }), stopped)).toEqual([]);
  });

  it('skills install with no config and no stopped lookup still offers init (control for R5)', () => {
    expect(lines(outcomeOf('skills', { sub: 'install', changed: 0 }, { hasConfig: false, sub: 'install' }), ctxOf({ hasConfig: false, configStopped: false }))).toEqual([
      'this folder has no smokejumper config yet: npx smokejumper init',
    ]);
  });

  it('a person who is not at a terminal is not offered a command that opens a window, and is pointed at the report line instead', () => {
    expect(lines(outcomeOf('run', { ...FAIL, earlierRun: true, changedSince: 0 }, { code: 1 }), ctxOf({ terminal: false }))).toEqual([
      '6 findings fail the run; the report named last has the fix for each',
    ]);
  });
});

describe('nextSteps: the other commands', () => {
  it('init after creating a config names crawl, plan and the skills with the address of the config', () => {
    expect(lines(outcomeOf('init', { configCreated: true, startURL: 'http://localhost:3000' }, { hasConfig: null }))).toEqual([
      'start your app, then crawl it: npx smokejumper crawl http://localhost:3000',
      'or draft a spec for a page: npx smokejumper plan http://localhost:3000',
      'install the agent skills: npx smokejumper skills install',
    ]);
  });

  it('init prints no user info and no query of the address of an existing config (S11)', () => {
    const hinted = (startURL: string): string[] => lines(outcomeOf('init', { configExisted: true, startURL })).filter((l) => l.includes(' crawl ') || l.includes(' plan '));

    expect(hinted('https://ci:hunter2longpw@preview.test/?token=abc')).toEqual(['start your app, then crawl it: npx smokejumper crawl <url>', 'or draft a spec for a page: npx smokejumper plan <url>']);
    expect(hinted('https://ci:hunter2longpw@preview.test/app')).toEqual([
      'start your app, then crawl it: npx smokejumper crawl https://preview.test/app',
      'or draft a spec for a page: npx smokejumper plan https://preview.test/app',
    ]);
  });

  it('init in a folder below a project says how to give the folder its own config', () => {
    expect(lines(outcomeOf('init', { configExisted: true, configAbove: true }))).toEqual(['to give this folder its own config: npx smokejumper init --cwd .']);
  });

  it('impact reuses the base the person gave', () => {
    const given = ctxOf({ given: [{ flag: '--base', value: 'origin/main' }, { flag: '--head', value: 'feature x' }] });
    expect(lines(outcomeOf('impact', { affected: 2, newRoutes: 0 }), given)).toEqual([
      "2 specs are affected by this diff; run only those: npx smokejumper run --changed --base origin/main --head 'feature x'",
    ]);
  });

  it('an AI review or an analysis pack names no command: sending pages to a model is the person\'s call', () => {
    expect(nextSteps(outcomeOf('review', { mode: 'pack' }), ctxOf())).toEqual([
      { reason: 'the pack is for your agent to review with; that sends pages to a model, so it is your call', command: null },
    ]);
    for (const outcome of [outcomeOf('analyze', { mode: 'pack' }), outcomeOf('plan', { mode: 'pack' }), outcomeOf('plan', { mode: 'refresh' })]) {
      const [only, ...rest] = nextSteps(outcome, ctxOf());
      expect(rest).toEqual([]);
      expect(only?.command).toBeNull();
      expect(only?.reason).toContain('model');
    }
  });

  it('carries --cwd and --config onto every command, so the hint runs against the same folder', () => {
    const carried = ctxOf({ cwd: '../my app', config: 'c.mts' });
    expect(lines(outcomeOf('run', FAIL, { code: 1 }), carried)[1]).toBe(`6 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN} --cwd '../my app' --config c.mts`);
  });
});

describe('nextSteps: when there are none', () => {
  const failing = outcomeOf('run', { ...FAIL, earlierRun: true, changedSince: 3 }, { code: 1 });

  it('prints hints for a failing run (positive control for the cases below)', () => {
    expect(nextSteps(failing, ctxOf())).toHaveLength(2);
  });

  it.each([
    ['CI is set', { ci: true }],
    ['--json is given', { json: true }],
    ['--quiet is given', { quiet: true }],
  ])('has none when %s', (_name, over) => {
    expect(nextSteps(failing, ctxOf(over))).toEqual([]);
  });

  it('has none after a usage error, which already names the fix', () => {
    expect(nextSteps(outcomeOf('run', { verdict: null }, { code: 2 }), ctxOf())).toEqual([]);
    expect(nextSteps(outcomeOf('init', { configCreated: true, startURL: 'http://localhost:3000' }, { code: 2 }), ctxOf())).toEqual([]);
  });
});

describe('the table of next steps', () => {
  it('has rows for a command, or says why it has none: a command is never in neither', () => {
    for (const command of COMMAND_NAMES) {
      const rows = RULES[command].length;
      const silent = SILENT[command];
      expect(rows > 0 || (silent !== undefined && silent.length > 20), `${command} has no row and no reason for none`).toBe(true);
      expect(rows > 0 && silent !== undefined, `${command} has rows and is also listed as silent`).toBe(false);
    }
    // positive control: both kinds exist
    expect(RULES.run.length).toBeGreaterThan(0);
    expect(Object.keys(SILENT)).toEqual(['report', 'ignore', 'logs', 'comment']);
  });

  it('covers every command of the real program: a new command with no row and no reason for none fails here', () => {
    const registered = buildProgram(fakeIo('/tmp').io, () => {}).commands.map((c) => c.name());

    const uncovered = registered.filter((name) => {
      const rows = (RULES as Record<string, readonly unknown[] | undefined>)[name];
      const reason = (SILENT as Record<string, string | undefined>)[name];
      return !((rows?.length ?? 0) > 0 || (reason ?? '').length > 20);
    });

    expect(uncovered).toEqual([]);
    // positive control: the walk saw the commands, and a made-up one would be caught by the same test
    expect(registered).toEqual(expect.arrayContaining(['run', 'crawl', 'init', 'report', 'logs', 'comment']));
    expect(['not-a-command'].filter((name) => (RULES as Record<string, unknown>)[name] === undefined && (SILENT as Record<string, unknown>)[name] === undefined)).toEqual(['not-a-command']);
  });

  it('cuts to three hints, keeping the first three of the table, when four rows fire', () => {
    const busy = outcomeOf('run', { via: 'run', verdict: 'INCOMPLETE', skippedPasses: 2, budgetExhausted: true, earlierRun: true, changedSince: 3, drafts: 1, specs: 3, url: 'http://localhost:3000' }, { code: 3 });

    const fired = firedRules(busy, ctxOf()).map((f) => f.id);

    // positive control: four rows fire, so the cut is what makes it three
    expect(fired).toEqual(['run-incomplete-time', 'run-incomplete-report', 'run-compare-changed', 'run-drafts-review']);
    expect(nextSteps(busy, ctxOf()).map((h) => h.reason.split(';')[0])).toEqual([
      '2 page passes were skipped, because budget.maxMinutes ran out',
      'the report says what the run could not check',
      '3 findings are new, fixed or failing only now',
    ]);
  });

  it('gives each row its own id', () => {
    const ids = [...new Set(Object.values(RULES).flat())].map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('fires every row for some result in some place, so no row is dead', () => {
    const fired = new Set<string>();
    for (const { outcome } of ALL_VARIANTS) {
      for (const { ctx } of CONTEXTS) for (const { id } of firedRules(outcome, ctx)) fired.add(id);
    }
    const all = [...new Set(Object.values(RULES).flat())].map((rule) => rule.id);
    expect(all.filter((id) => !fired.has(id))).toEqual([]);
  });

  it('gives every command with rows a result that makes a hint, in the plain project context', () => {
    for (const command of COMMAND_NAMES.filter((c) => RULES[c].length > 0)) {
      const some = variantsOf(command).some(({ outcome }) => nextSteps(outcome, ctxOf()).length > 0);
      expect(some, `${command} never makes a hint`).toBe(true);
    }
  });
});
