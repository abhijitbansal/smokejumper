// M9: a hinted command repeats the flags of this run that it also has, so that it means the same. The lists come from the real
// program's options (`optionTableOf`), and a command line that the real program parses is checked for each hint.
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { NOT_CARRIED_ACROSS } from '../src/next-steps/carry';
import { IGNORES_CONFIG, IGNORES_CWD, READS_CONFIG, takesGlobal } from '../src/next-steps/globals';
import { hintText, nextSteps } from '../src/next-steps';
import { buildProgram, runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { parseHint } from './next-steps-parse';
import { ctxOf, OPTIONS, outcomeOf } from './next-steps-scenarios';
import type { GivenFlag } from '../src/given-flags';

const lines = (outcome: Parameters<typeof nextSteps>[0], given: readonly GivenFlag[], over: Parameters<typeof ctxOf>[0] = {}): string[] =>
  nextSteps(outcome, ctxOf({ given, ...over })).map(hintText);
const RUN = '20261206-090000-abcd';
const FAIL = { verdict: 'FAIL' as const, findings: 8, gating: 6, specs: 3, runRef: RUN };
const BASELINE = 'npx smokejumper baseline';

describe('a hint repeats the flags of the run that the hinted command also has (M9)', () => {
  it('baseline after run --base-url tests the same address', () => {
    const given = [{ flag: '--base-url', value: 'http://localhost:4000' }];

    expect(lines(outcomeOf('run', { ...FAIL, via: 'run', url: 'http://localhost:4000' }, { code: 1 }), given)[0]).toBe(
      `6 findings fail a first run; baseline them, so only new ones fail: ${BASELINE} --base-url http://localhost:4000`,
    );
  });

  it('baseline --crawl after crawl --dev-server --project keeps --dev-server, so it applies the same checks, and not --project, which is its own consent (H4)', () => {
    const given = [{ flag: '--dev-server', value: true as const }, { flag: '--project', value: true as const }];

    expect(lines(outcomeOf('crawl', { ...FAIL, via: 'crawl', url: 'http://localhost:3000' }, { code: 1 }), given)[0]).toBe(
      `6 findings fail a first run; baseline them, so only new ones fail: ${BASELINE} --crawl http://localhost:3000 --dev-server`,
    );
  });

  it('offers no baseline after run --spec, which looked at less than the project (H6; it was the filter carried onto baseline before)', () => {
    expect(lines(outcomeOf('run', { ...FAIL, via: 'run' }, { code: 1 }), [{ flag: '--spec', value: 'checkout*' }])).toEqual([
      `6 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN}`,
    ]);
  });

  it('offers no baseline after a signed-in crawl, which baseline cannot repeat, and still offers the report', () => {
    const hints = lines(outcomeOf('crawl', { ...FAIL, via: 'crawl', url: 'http://localhost:3000' }, { code: 1 }), [{ flag: '--auth', value: 'admin' }]);

    expect(hints).toEqual([`6 findings fail the run; the report has the fix for each: npx smokejumper report ${RUN}`]);
  });

  it('the crawl that cuts its pages keeps --auth, --viewports and --dev-server (the same command)', () => {
    const given = [{ flag: '--auth', value: 'admin' }, { flag: '--viewports', value: '375' }, { flag: '--dev-server', value: true as const }];
    const skipped = outcomeOf('crawl', { verdict: 'INCOMPLETE', skippedPasses: 4, budgetExhausted: true, url: 'http://localhost:3000', specs: null }, { code: 3 });

    expect(lines(skipped, given)[0]).toBe(
      '4 page passes were skipped, because budget.maxMinutes ran out; run less each time: npx smokejumper crawl http://localhost:3000 --max-pages <n> --auth admin --viewports 375 --dev-server',
    );
  });

  it('run --changed after a passing run keeps the base address, the spec filter and the tags', () => {
    const given = [
      { flag: '--base-url', value: 'http://localhost:4000' },
      { flag: '--spec', value: 'a' },
      { flag: '--tag', value: ['smoke', 'nightly'] },
    ];

    expect(lines(outcomeOf('run', { verdict: 'PASS', specs: 3 }), given)).toEqual([
      'on a pull request, run only the specs its diff touches: npx smokejumper run --changed --base <ref> --base-url http://localhost:4000 --spec a --tag smoke --tag nightly',
    ]);
  });

  it('plan after a run keeps the base address and --no-model (both commands never call the model then), and drops what means something else there: --spec, --run-id, --tag (H4)', () => {
    const given = [
      { flag: '--base-url', value: 'http://localhost:4000' },
      { flag: '--no-model', value: true as const },
      { flag: '--spec', value: 'a' },
      { flag: '--run-id', value: 'pr-42' },
      { flag: '--tag', value: ['smoke'] },
    ];

    expect(lines(outcomeOf('run', { verdict: 'PASS', specs: 0 }), given)).toEqual([
      'no specs yet; draft some for the pages found: npx smokejumper plan --all --base-url http://localhost:4000 --no-model',
    ]);
  });

  it('run after plan --no-model is run --no-model: the consent goes both ways between the two commands that have it (H4)', () => {
    const [hint] = lines(outcomeOf('plan', { mode: 'draft', drafted: 2 }), [{ flag: '--no-model', value: true }]);

    expect(hint).toBe('2 specs were written; check the text and run them, then set status to approved: npx smokejumper run --no-model');
  });

  // the last line of an ingest or a draft that wrote proposals: a run before they are accepted checks no flow of them
  it('run after plan with proposals says to accept them first', () => {
    expect(lines(outcomeOf('plan', { mode: 'ingest', drafted: 2, proposals: 2 }), [])).toEqual([
      '2 specs were written; check the text, accept the proposals you want, run the specs, then set status to approved: npx smokejumper run',
    ]);
  });

  it('run after auth login keeps its --base-url', () => {
    expect(lines(outcomeOf('auth', { saved: true, name: 'admin', specs: 2 }, { sub: 'login' }), [{ flag: '--base-url', value: 'http://localhost:4000' }])[0]).toBe(
      'the sign-in is saved; run your specs (2 of them use it): npx smokejumper run --base-url http://localhost:4000',
    );
  });

  it('a carried address loses its user info and is a placeholder with a query, as every address of a hint', () => {
    const run = outcomeOf('run', { ...FAIL, via: 'run' }, { code: 1 });

    expect(lines(run, [{ flag: '--base-url', value: 'https://ci:hunter2longpw@preview.test/app' }])[0]).toContain('baseline --base-url https://preview.test/app');
    expect(lines(run, [{ flag: '--base-url', value: 'https://preview.test/?token=abc' }])[0]).toContain('baseline --base-url <url>');
  });

  it('carries nothing a flag lacks on the hinted command: --viewports does not reach plan (a flag whose loss would widen the command leaves no command: H18)', () => {
    const given = [{ flag: '--viewports', value: '375' }, { flag: '--dev-server', value: true as const }];

    const all = lines(outcomeOf('crawl', { verdict: 'PASS', specs: 0, url: 'http://localhost:3000' }), given).join('\n');

    expect(all).toContain('npx smokejumper plan --all');
    expect(all).not.toMatch(/plan --all .*--(viewports|auth|max-pages|dev-server)/);
  });

  it('carries nothing when the context has no table of options (a command that skips runCli): the hint is as it was', () => {
    const run = outcomeOf('run', { ...FAIL, via: 'run' }, { code: 1 });

    expect(nextSteps(run, ctxOf({ given: [{ flag: '--base-url', value: 'http://localhost:4000' }] })).map(hintText)[0]).toContain('baseline --base-url');
    const bare = { ...ctxOf({ given: [{ flag: '--base-url', value: 'http://localhost:4000' }] }) };
    delete bare.options;
    expect(nextSteps(run, bare).map(hintText)[0]).toBe('6 findings fail a first run; baseline them, so only new ones fail: npx smokejumper baseline');
  });

  it('every hint with a carried flag is a command line that the real program parses, with the carried values', async () => {
    const given = [{ flag: '--base-url', value: 'http://localhost:4000' }, { flag: '--spec', value: 'a' }, { flag: '--dev-server', value: true as const }];
    const [first] = nextSteps(outcomeOf('run', { verdict: 'PASS', specs: 3, runRef: RUN }), ctxOf({ given }));
    const parsed = await parseHint(first?.command ?? '');

    expect(first?.command).toContain('run --changed --base <ref>');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.opts).toMatchObject({ baseUrl: 'http://localhost:4000', spec: 'a', devServer: true });
  });
});

describe('--cwd and --config go only onto a command that takes them (H3)', () => {
  const installed = outcomeOf('skills', { sub: 'install', changed: 0 }, { sub: 'install', hasConfig: false });
  const noConfig = { hasConfig: false, cwd: 'app', config: 'mine.config.yaml' };

  it('init takes --cwd and no --config (it refuses one with exit 2): the hint from skills install repeats the folder only', () => {
    expect(lines(installed, [], noConfig)).toEqual(['this folder has no smokejumper config yet: npx smokejumper init --cwd app']);
  });

  it('every command that reads the config gets both, as before (control: the same carry on run)', () => {
    const run = outcomeOf('run', { verdict: 'PASS', specs: 3, runRef: RUN });

    expect(lines(run, [], { cwd: 'app', config: 'mine.config.yaml' })).toEqual([
      'on a pull request, run only the specs its diff touches: npx smokejumper run --changed --base <ref> --cwd app --config mine.config.yaml',
    ]);
  });

  /** the commands that nothing is below: a leaf path is a command a person types, `skills` alone is not */
  function leaves(): string[] {
    const paths = [...OPTIONS.keys()].filter((path) => path !== '');
    return paths.filter((path) => !paths.some((other) => other.startsWith(`${path} `))).sort();
  }

  it('lists every command of the real program as one that reads the config or one that ignores it, with a reason, and none twice', () => {
    const listed = [...READS_CONFIG, ...Object.keys(IGNORES_CONFIG)].sort();

    // exact, both ways: a new command fails here until it is decided, and a command that is gone is taken out
    expect(listed).toEqual(leaves());
    expect(Object.keys(IGNORES_CONFIG).filter((path) => READS_CONFIG.has(path))).toEqual([]);
    expect([...Object.values(IGNORES_CONFIG), ...Object.values(IGNORES_CWD)].every((reason) => reason.length > 20)).toBe(true);
    expect(Object.keys(IGNORES_CWD).filter((path) => !leaves().includes(path))).toEqual([]);
  });

  it('takes the global options of the program as it says: init refuses --config, the logs read neither', () => {
    expect(takesGlobal('init', '--config')).toBe(false);
    expect(takesGlobal('init', '--cwd')).toBe(true);
    expect(takesGlobal('logs show', '--cwd')).toBe(false);
    expect(takesGlobal('run', '--config')).toBe(true);
  });

  it('is what the program does: init exits 2 with --config, and skills install exits 0 and does nothing with it', async () => {
    const dir = await makeTempDir('sj-carry-config-');
    const run = async (argv: string[]): Promise<number> => runCli(argv, fakeIo(dir, { CI: 'true' }).io);

    expect(await run(['init', '--config', 'nope.ts', '--cwd', dir])).toBe(2);
    expect(await run(['skills', 'status', '--config', 'nope.ts', '--cwd', dir])).toBe(0);
  });
});

describe('the options two commands share are classified (so a new shared flag is decided before it is carried)', () => {
  /** every long option that two commands of the real program have, with the commands */
  function shared(): Map<string, string[]> {
    const found = new Map<string, string[]>();
    for (const [path, options] of OPTIONS) {
      if (path === '') continue;
      for (const flag of options.keys()) found.set(flag, [...(found.get(flag) ?? []), path]);
    }
    return new Map([...found].filter(([, paths]) => paths.length > 1));
  }

  /** the names reviewed as meaning the same on every command that has them, so a hint repeats them */
  const SAME_MEANING = ['--ai', '--base', '--base-url', '--checks', '--dev-server', '--exclude', '--lighthouse', '--no-judge', '--no-model', '--origin', '--scope', '--spec'];

  it('has every shared name in the list of names that mean something else, or in the list of names that mean the same, and no other', () => {
    const names = [...shared().keys()].sort();

    // exact, both ways: a new shared name fails here until it is classified, and a name nobody shares any more is taken out
    expect(names).toEqual([...SAME_MEANING, ...Object.keys(NOT_CARRIED_ACROSS)].sort());
    expect(names).toContain('--base-url');
  });

  it('keeps the table of options the one the real program has: a switch is no value, and a value has its name', () => {
    expect(OPTIONS.get('run')?.get('--dev-server')).toEqual({ takesValue: false, arg: null });
    expect(OPTIONS.get('run')?.get('--base-url')).toEqual({ takesValue: true, arg: 'url' });
    expect(OPTIONS.get('baseline')?.get('--crawl')).toEqual({ takesValue: true, arg: 'url' });
    expect(OPTIONS.get('routes')?.get('--crawl')).toEqual({ takesValue: false, arg: null });
    expect(OPTIONS.get('skills install')?.get('--force')).toEqual({ takesValue: false, arg: null });
    expect(OPTIONS.get('crawl')?.get('--viewports')).toEqual({ takesValue: true, arg: 'value' });
  });

  it('is built from the program that runCli builds', () => {
    const program = buildProgram(fakeIo('/tmp').io, () => {});

    expect([...OPTIONS.keys()]).toEqual(expect.arrayContaining(['', ...program.commands.map((c) => c.name())]));
  });
});
