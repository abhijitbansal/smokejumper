// A hint repeats the scope and the consent of what the person just did, or it is not offered (D396; review H4 to H6, H11, H14). The
// lists that decide it (`scope.ts`) are checked against the options of the real program, so a new option is decided before it is
// forgotten; each behaviour is read from the hints the real rules make.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { prepareCrawl } from '../src/commands/crawl';
import { runHintFacts } from '../src/commands/run-hints';
import type { ExecuteArgs } from '../src/commands/shared';
import type { GivenFlag } from '../src/given-flags';
import { firedRules, hintText, nextSteps } from '../src/next-steps';
import { CALLS_A_MODEL, CALLS_NO_MODEL, KEEPS_THE_SCOPE, LOSING_IT_WIDENS, NARROWS_THE_RUN } from '../src/next-steps/scope';
import type { HintContext, OptionTable } from '../src/next-steps/types';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';
import { ctxOf, OPTIONS, outcomeOf, RUN_REF } from './next-steps-scenarios';

const lines = (outcome: Parameters<typeof nextSteps>[0], over: Partial<HintContext> = {}): string[] => firedRules(outcome, ctxOf(over)).map(({ hint }) => hintText(hint));
const MANY = { verdict: 'FAIL' as const, findings: 8, gating: 6, specs: 3, runRef: RUN_REF, url: 'http://localhost:3000' };

/** a value for a flag that a person may have typed: a switch is `true`, a value is a word */
const typed = (source: string, flag: string): GivenFlag => ({ flag, value: OPTIONS.get(source)?.get(flag)?.takesValue === true ? 'x' : true });

/** the options of the table without one option of one command */
function without(table: OptionTable, path: string, flag: string): OptionTable {
  return new Map([...table].map(([key, options]) => [key, key === path ? new Map([...options].filter(([name]) => name !== flag)) : options]));
}

describe('every option of run and crawl is said to narrow the run or not (H6)', () => {
  const optionsOf = (path: string): string[] => [...(OPTIONS.get(path)?.keys() ?? [])];

  it('has each option in the list of narrowing options or in the list of the others, and none that no command has', () => {
    const real = [...new Set([...optionsOf('run'), ...optionsOf('crawl')])].sort();
    const listed = [...Object.keys(NARROWS_THE_RUN), ...Object.keys(KEEPS_THE_SCOPE)].sort();

    // exact, both ways: a new option of either command fails here until it is decided, and a name no command has is taken out
    expect(listed).toEqual(real);
    expect(Object.keys(NARROWS_THE_RUN).filter((flag) => flag in KEEPS_THE_SCOPE)).toEqual([]);
    // positive control: the real options are what the program has
    expect(real).toEqual(expect.arrayContaining(['--spec', '--max-pages', '--base-url']));
  });

  it.each(['run', 'crawl'] as const)('offers a baseline after a first %s that shows many findings, whatever option that keeps the scope was typed (control)', (source) => {
    for (const flag of optionsOf(source).filter((name) => name in KEEPS_THE_SCOPE && name !== '--json')) {
      const hints = lines(outcomeOf(source, { ...MANY, via: source }, { code: 1 }), { given: [typed(source, flag)] });

      expect(hints[0], `${source} ${flag}`).toContain('baseline');
    }
  });

  it.each(['run', 'crawl'] as const)('offers no baseline after a %s that one narrowing option cut, and still says how to read the report', (source) => {
    const narrowing = optionsOf(source).filter((name) => name in NARROWS_THE_RUN);
    expect(narrowing.length).toBeGreaterThan(2);
    for (const flag of narrowing) {
      const hints = lines(outcomeOf(source, { ...MANY, via: source }, { code: 1 }), { given: [typed(source, flag)] });

      expect(hints, `${source} ${flag}`.trim()).toEqual([`6 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN_REF}`]);
    }
  });
});

describe('a command that can call a model is not offered after --no-model without --no-model (H4)', () => {
  it('lists every command of the program as one that calls a model or one that does not, with a reason, and each caller has --no-model', () => {
    const paths = [...OPTIONS.keys()].filter((path) => path !== '');
    const leaves = paths.filter((path) => !paths.some((other) => other.startsWith(`${path} `))).sort();

    // exact, both ways: a new command is decided here, and the commands that call a model can say --no-model
    expect([...CALLS_A_MODEL, ...Object.keys(CALLS_NO_MODEL)].sort()).toEqual(leaves);
    expect([...CALLS_A_MODEL].filter((path) => OPTIONS.get(path)?.has('--no-model') !== true)).toEqual([]);
    expect(Object.values(CALLS_NO_MODEL).every((reason) => reason.length > 10)).toBe(true);
  });

  const given = [{ flag: '--no-model', value: true as const }];
  const passing = outcomeOf('run', { verdict: 'PASS', specs: 0, runRef: RUN_REF });

  it('carries --no-model onto plan, which has it (control)', () => {
    expect(lines(passing, { given })).toEqual(['no specs yet; draft some for the pages found: npx smokejumper plan --all --no-model']);
  });

  it('keeps the reason and offers no command when the command lacks --no-model, as plan would without it', () => {
    expect(nextSteps(passing, ctxOf({ given, options: without(OPTIONS, 'plan', '--no-model') }))).toEqual([
      { reason: 'no specs yet; draft some for the pages found', command: null },
    ]);
  });

  it('offers no command that can call a model when there is no table of options to tell whether it has --no-model', () => {
    const bare = { ...ctxOf({ given }) };
    delete bare.options;

    expect(nextSteps(passing, bare)).toEqual([{ reason: 'no specs yet; draft some for the pages found', command: null }]);
  });

  it('does not touch a command that calls no model: report and compare are offered after --no-model as they are', () => {
    const failing = outcomeOf('run', { ...MANY, earlierRun: true, changedSince: 2, gating: 2 }, { code: 1 });

    expect(lines(failing, { given })).toEqual([
      `2 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN_REF}`,
      '2 findings are new, fixed or failing only now: npx smokejumper compare',
    ]);
  });
});

describe('an option whose loss would make the hinted command do more than the person agreed to leaves the reason and no command (H18)', () => {
  const passing = outcomeOf('crawl', { verdict: 'PASS', specs: 0, runRef: RUN_REF, via: 'crawl', url: 'http://localhost:3000' });
  const reason = 'no specs yet; draft some for the pages found';

  it('lists only options that the hinted command really lacks', () => {
    expect(Object.keys(LOSING_IT_WIDENS).filter((pair) => OPTIONS.get(pair.split(' ').slice(1).join(' '))?.has(pair.split(' ')[0] ?? '') !== false)).toEqual([]);
    expect(Object.values(LOSING_IT_WIDENS).filter((why) => why.length < 20)).toEqual([]);
  });

  it.each([['--auth', 'admin'], ['--max-pages', '40']])('offers plan --all with no command after crawl %s, because plan crawls without it', (flag, value) => {
    expect(nextSteps(passing, ctxOf({ given: [{ flag, value }] }))).toEqual([{ reason, command: null }]);
  });

  it('offers plan --all after a crawl that kept to the same scope (control)', () => {
    expect(lines(passing, { given: [{ flag: '--viewports', value: '375' }] })).toEqual([`${reason}: npx smokejumper plan --all`]);
  });
});

describe('a --project crawl of another address than the config: the hinted command names the crawled one (H11)', () => {
  const project: GivenFlag[] = [{ flag: '--project', value: true }];
  /** a passing crawl of the project's own app, on another address than the config's, that found no spec */
  const crawl = (facts: object = {}) =>
    outcomeOf('crawl', { verdict: 'PASS', specs: 0, runRef: RUN_REF, via: 'crawl', url: 'http://localhost:4000/app', crawledOrigin: 'http://localhost:4000', ...facts });

  it('puts --base-url with the crawled origin on plan, which reads the config address, not the page the crawl started at', () => {
    expect(lines(crawl(), { given: project })).toEqual(['no specs yet; draft some for the pages found: npx smokejumper plan --all --base-url http://localhost:4000']);
  });

  it('offers no command when the hinted command has no --base-url to say it with', () => {
    expect(nextSteps(crawl(), ctxOf({ given: project, options: without(OPTIONS, 'plan', '--base-url') }))).toEqual([{ reason: 'no specs yet; draft some for the pages found', command: null }]);
  });

  it('is the address of the config when the crawl was of it (control: no --base-url, as before)', () => {
    expect(lines(crawl({ crawledOrigin: null, url: 'http://localhost:3000' }), { given: project })).toEqual(['no specs yet; draft some for the pages found: npx smokejumper plan --all']);
  });

  it('offers no baseline of a crawl of another address, which would be refused without a --project that a hint never carries', () => {
    const failing = outcomeOf('crawl', { ...MANY, via: 'crawl', url: 'http://localhost:4000/app', crawledOrigin: 'http://localhost:4000' }, { code: 1 });

    expect(lines(failing, { given: [{ flag: '--project', value: true }] })).toEqual([`6 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN_REF}`]);
  });

  it('checks a baseline of such a crawl with the --project the person gave baseline', () => {
    const baselined = outcomeOf('baseline', { verdict: 'PASS', entries: 4, via: 'crawl', url: 'http://localhost:4000/app', crawledOrigin: 'http://localhost:4000', runRef: RUN_REF });

    expect(lines(baselined, { given: [{ flag: '--project', value: true }] }).at(-1)).toBe('4 findings are out of the gate now; commit the baseline file, then check that only new findings fail: npx smokejumper crawl http://localhost:4000/app --project');
  });
});

describe('the facts a crawl leaves for its hints, made by the real prepareCrawl (H5, H11)', () => {
  const REPORT = { pages: [], summary: { budgetExhausted: false, baseline: 0, flows: { skipped: 0 } } } as never;

  async function factsOf(url: string, options: { project?: boolean }): Promise<{ url: string | null; crawledOrigin: string | null }> {
    const cwd = await makeTempDir('sj-scope-crawl-');
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3000' }));
    const prepared = await prepareCrawl(url, options, fakeIo(cwd).io);
    expect(typeof prepared).toBe('object');
    const facts = runHintFacts(prepared as ExecuteArgs, REPORT, {});
    return { url: facts.url, crawledOrigin: facts.crawledOrigin };
  }

  it('keeps the page the crawl started at, so a hint that crawls again starts there too (H5)', async () => {
    expect((await factsOf('http://localhost:3000/app/start', {})).url).toBe('http://localhost:3000/app/start');
  });

  it('says the crawled origin for a --project crawl of another address, and nothing for the config address or another site', async () => {
    expect(await factsOf('http://localhost:4000/app', { project: true })).toEqual({ url: 'http://localhost:4000/app', crawledOrigin: 'http://localhost:4000' });
    expect((await factsOf('http://localhost:3000/app', { project: true })).crawledOrigin).toBeNull();
    expect((await factsOf('http://localhost:4000/app', {})).crawledOrigin).toBeNull();
  });

  it('prints the start page as it was typed, but for user info and a query (S11): the hints of a crawl that cut its pages', () => {
    const cut = (url: string) => outcomeOf('crawl', { verdict: 'INCOMPLETE', skippedPasses: 4, budgetExhausted: true, specs: null, runRef: RUN_REF, via: 'crawl', url }, { code: 3 });

    expect(lines(cut('http://localhost:3000/app'))[0]).toContain('npx smokejumper crawl http://localhost:3000/app --max-pages <n>');
    expect(lines(cut('http://ci:hunter2longpw@localhost:3000/app'))[0]).toContain('crawl http://localhost:3000/app --max-pages');
    expect(lines(cut('http://localhost:3000/app?token=abc'))[0]).toContain('crawl <url> --max-pages');
  });
});

describe('"no specs yet" is not said beside drafts that the run just wrote (H8)', () => {
  it('says it for a passing run of a project with no spec and no draft (control)', () => {
    expect(lines(outcomeOf('run', { verdict: 'PASS', specs: 0, drafts: 0, runRef: RUN_REF }))).toEqual(['no specs yet; draft some for the pages found: npx smokejumper plan --all']);
  });

  it('does not say it when the run wrote drafts for the new routes it found', () => {
    expect(lines(outcomeOf('run', { verdict: 'PASS', specs: 0, drafts: 2, runRef: RUN_REF })).join('\n')).not.toContain('no specs yet');
  });
});

describe('a hint that would repeat what the person just did keeps its reason and has no command (H14)', () => {
  const cut = { verdict: 'INCOMPLETE' as const, skippedPasses: 4, budgetExhausted: true, specs: 3, runRef: RUN_REF, url: 'http://localhost:3000' };
  const REASON = '4 page passes were skipped, because budget.maxMinutes ran out; run less each time';

  it('a crawl that already has --max-pages: the reason only (and the command with it when it has none)', () => {
    expect(nextSteps(outcomeOf('crawl', { ...cut, specs: null, via: 'crawl' }, { code: 3 }), ctxOf({ given: [{ flag: '--max-pages', value: '40' }] }))[0]).toEqual({ reason: REASON, command: null });
    expect(lines(outcomeOf('crawl', { ...cut, specs: null, via: 'crawl' }, { code: 3 }))[0]).toBe(`${REASON}: npx smokejumper crawl http://localhost:3000 --max-pages <n>`);
  });

  it('a run that has --changed and --spec already, or --spec and no git: the reason only', () => {
    const both = [{ flag: '--changed', value: true as const }, { flag: '--spec', value: 'a' }];

    expect(nextSteps(outcomeOf('run', { ...cut, via: 'run' }, { code: 3 }), ctxOf({ given: both }))[0]).toEqual({ reason: REASON, command: null });
    expect(nextSteps(outcomeOf('run', { ...cut, via: 'run' }, { code: 3 }), ctxOf({ given: [{ flag: '--spec', value: 'a' }], hasGit: false }))[0]).toEqual({ reason: REASON, command: null });
  });
});
