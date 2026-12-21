// M11: a hinted command is not only one the program parses (`next-steps-parse.test.ts`) but one that has what it needs. The commands
// that need no browser run for real through `runCli` in a temp project of real files, and then each hinted command is run in the same
// project: none may exit 2. The commands that need a browser or a site (run, crawl, baseline, plan) are checked against the state
// their hints name: a config, a spec, a sign-in, an earlier run.
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { resolveConfig } from '@smokejumper/spec';
import { specCountOf } from '../src/commands/spec-count';
import { runCli } from '../src/program';
import { reportOf, pageOf, twoRuns, writeRun } from './analyze-fixture';
import { overflow, writeDays } from './compare-world';
import { fakeIo } from './fake-io';
import { nextSteps } from '../src/next-steps';
import { COMMAND_NEEDS } from '../src/next-steps/needs';
import { shellSplit } from './next-steps-shell';
import { ALL_VARIANTS, ctxOf } from './next-steps-scenarios';
import { richReport } from './report-fixture';

const CONFIG = "export default { baseURL: 'http://localhost:3000', framework: 'generic' };\n";
const SPEC = 'about:\n  route: /about\n  purpose: Who we are\n  status: draft\n';

/** `terminal`: stderr is a terminal, as it is for the person who reads the hints; a hint that opens a window is only offered there */
async function cli(cwd: string, argv: string[], env: Record<string, string | undefined> = {}, terminal = false) {
  const f = fakeIo(cwd, { CI: '', ...env });
  if (terminal) f.io.stderrIsTTY = true;
  const code = await runCli(argv, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

/** the commands of the `next:` lines of a stderr, without the prefix, split like a shell does */
function hintedArgv(stderr: string): string[][] {
  return stderr
    .split('\n')
    .filter((l) => l.startsWith('next: ') && l.includes(': npx smokejumper '))
    .map((l) => shellSplit(l.slice(l.indexOf(': npx smokejumper ') + ': npx smokejumper '.length)));
}

/** Runs each hinted command that holds no placeholder in `cwd`, and says how each ended. */
async function runEach(cwd: string, stderr: string): Promise<Array<{ argv: string[]; code: number | null }>> {
  const out = [];
  for (const argv of hintedArgv(stderr)) {
    const placeholder = argv.some((w) => w.startsWith('<'));
    out.push({ argv, code: placeholder ? null : (await cli(cwd, argv, { CI: 'true' })).code });
  }
  return out;
}

async function ungrouped(days: Array<{ id: string; baseURL: string }>): Promise<string> {
  const cwd = await makeTempDir('sj-works-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  for (const { id, baseURL } of days) {
    const base = richReport();
    await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 375)], { run: { ...base.run, id, runName: null, command: 'run', baseURL } }), {});
  }
  return cwd;
}

/** The folder of a run that a `report` line printed: `.../runs/<ref>/report.html` gives `<ref>`. */
const refPrinted = (stdout: string): string => stdout.trim().split('/runs/')[1]?.replace(/\/report\.html$/, '') ?? stdout;

/** The first hinted command that starts with `first`, run for real with `--print` added when it is `report`, as a person pastes it. */
async function runHinted(cwd: string, stderr: string, first: string): Promise<{ argv: string[]; code: number; stdout: string } | null> {
  const argv = hintedArgv(stderr).find((words) => words[0] === first);
  if (argv === undefined) return null;
  const done = await cli(cwd, argv, { CI: 'true' });
  return { argv, code: done.code, stdout: done.stdout };
}

describe('a hint for report names the run that was worked on, not the latest (H1)', () => {
  it('compare of an older run: the hinted report prints the folder of that run (exit 0 on the wrong run is the fault)', async () => {
    const cwd = await ungrouped([
      { id: '20261203-100000-a1b2', baseURL: 'http://localhost:3000' },
      { id: '20261204-100000-a1b2', baseURL: 'http://localhost:3000' },
      { id: '20261205-100000-a1b2', baseURL: 'http://localhost:3000' },
    ]);

    const asked = await cli(cwd, ['compare', '20261204-100000-a1b2', '--with', '20261203-100000-a1b2'], {}, true);
    const report = await runHinted(cwd, asked.stderr, 'report');

    expect(asked.code).toBe(0);
    expect(report?.code).toBe(0);
    expect(refPrinted(report?.stdout ?? '')).toBe('20261204-100000-a1b2');
  });

  it('analyze of an older run, and a review that records why none ran: the hinted report prints that run', async () => {
    const { cwd, runsDir } = await twoRuns();
    const older = 'pr-42/20261213-100000-a1b1';

    const analyzed = await cli(cwd, ['analyze', older, '--print'], {}, true);
    const reviewed = await cli(cwd, ['review', older, '--not-run', 'declined'], {}, true);

    expect(runsDir).toContain('.smokejumper');
    expect(analyzed.code).toBe(0);
    expect(reviewed.code).toBe(0);
    for (const asked of [analyzed, reviewed]) {
      const report = await runHinted(cwd, asked.stderr, 'report');
      expect(report?.code).toBe(0);
      expect(refPrinted(report?.stdout ?? '')).toBe(older);
    }
  });
});

describe('runs offers report only where report finds a page (H2)', () => {
  it('offers none when the only run is a plan pack, where report exits 2 (the command the review ran)', async () => {
    const cwd = await makeTempDir('sj-works-pack-');
    const pack = join(cwd, '.smokejumper', 'runs', '20261203-100000-a1b2', 'plan');
    await mkdir(pack, { recursive: true });
    await writeFile(join(pack, 'pack.json'), JSON.stringify({ baseURL: 'http://localhost:3000', routes: ['/a'] }));

    const asked = await cli(cwd, ['runs'], {}, true);
    const report = await cli(cwd, ['report'], { CI: 'true' });

    // the control: the folder is listed, and report really has no page to open there
    expect(asked.stdout).toContain('20261203-100000-a1b2');
    expect(report.code).toBe(2);
    expect(hintedArgv(asked.stderr).map((words) => words[0])).not.toContain('report');
  });

  it('does not say "no runs yet" when a run folder was there and could not be read (H15)', async () => {
    const cwd = await makeTempDir('sj-works-broken-');
    const run = join(cwd, '.smokejumper', 'runs', '20261203-100000-a1b2');
    await mkdir(run, { recursive: true });
    await writeFile(join(run, 'report.json'), 'not json');
    const empty = await makeTempDir('sj-works-empty-');

    const broken = await cli(cwd, ['runs'], {}, true);
    const none = await cli(empty, ['runs'], {}, true);

    // the control: a folder with no run does say it, and the broken one is named by the warning
    expect(broken.stderr).toContain('warning: 20261203-100000-a1b2: report.json could not be read');
    expect(broken.stderr).not.toContain('no runs yet');
    expect(none.stderr).toContain('no runs yet');
  });

  it('offers report for a run with a page, and the command it names exits 0', async () => {
    const cwd = await ungrouped([{ id: '20261203-100000-a1b2', baseURL: 'http://localhost:3000' }]);

    const asked = await cli(cwd, ['runs'], {}, true);

    expect(hintedArgv(asked.stderr).map((words) => words[0])).toContain('report');
    expect((await runEach(cwd, asked.stderr)).filter((r) => r.code === 2)).toEqual([]);
  });
});

describe('--config is carried only onto a command that takes it, and a config that exists is a config (H3)', () => {
  it('skills install with a --config that is not there: the hinted init does not repeat it, and every hinted command works', async () => {
    const cwd = await makeTempDir('sj-works-config-');

    const asked = await cli(cwd, ['skills', 'install', '--dry-run', '--config', 'nope.ts', '--cwd', cwd], {}, true);
    const ran = await runEach(cwd, asked.stderr);

    expect(asked.code).toBe(0);
    // the control: a hint for init is offered at all, and init does refuse --config (the exit 2 of the review)
    expect(hintedArgv(asked.stderr).map((words) => words[0])).toContain('init');
    expect((await cli(cwd, ['init', '--config', 'nope.ts', '--cwd', cwd], { CI: 'true' })).code).toBe(2);
    expect(hintedArgv(asked.stderr).flat()).not.toContain('--config');
    expect(ran.filter((r) => r.code === 2)).toEqual([]);
  });

  it('skills install with a --config that is a file: says nothing of "no config yet" (control: a path with no file says it)', async () => {
    const cwd = await makeTempDir('sj-works-config-');
    await writeFile(join(cwd, 'mine.config.mjs'), CONFIG);

    const real = await cli(cwd, ['skills', 'install', '--dry-run', '--config', 'mine.config.mjs'], {}, true);
    const missing = await cli(cwd, ['skills', 'install', '--dry-run', '--config', 'nope.mjs'], {}, true);

    expect(real.stderr).not.toContain('no smokejumper config yet');
    expect(missing.stderr).toContain('no smokejumper config yet');
  });
});

describe('runs offers compare only where compare works (M10 a)', () => {
  it('offers none for two runs of two sites, where compare would exit 2 (the command the review ran)', async () => {
    const cwd = await ungrouped([
      { id: '20261203-100000-a1b2', baseURL: 'http://localhost:3000' },
      { id: '20261204-100000-a1b2', baseURL: 'http://localhost:4000' },
    ]);

    const asked = await cli(cwd, ['runs']);
    const compare = await cli(cwd, ['compare'], { CI: 'true' });

    // the control: compare really has nothing to compare with here, so a hint for it would have failed
    expect(compare.code).toBe(2);
    expect(compare.stderr).toContain('no earlier run to compare with');
    expect(asked.code).toBe(0);
    expect(hintedArgv(asked.stderr).map((argv) => argv[0])).not.toContain('compare');
  });

  it('offers compare for two runs of one site, and the command it names works', async () => {
    const cwd = await ungrouped([
      { id: '20261203-100000-a1b2', baseURL: 'http://localhost:3000' },
      { id: '20261204-100000-a1b2', baseURL: 'http://localhost:3000' },
    ]);

    const asked = await cli(cwd, ['runs']);

    expect(hintedArgv(asked.stderr).map((argv) => argv[0])).toContain('compare');
    expect((await runEach(cwd, asked.stderr)).filter((r) => r.code === 2)).toEqual([]);
  });
});

describe('the hints of the commands that read runs lead to commands that work', () => {
  const THREE = [
    { day: 3, findings: [overflow(1)] },
    { day: 5, findings: [overflow(2)] },
    { day: 9, findings: [overflow(2), overflow(3)] },
  ];

  it.each([['history'], ['compare']])('%s: every hinted command with no placeholder exits 0', async (command) => {
    const { cwd } = await writeDays(THREE);

    const asked = await cli(cwd, [command]);
    const ran = await runEach(cwd, asked.stderr);

    expect(asked.code).toBe(0);
    expect(ran.length).toBeGreaterThan(0);
    expect(ran.filter((r) => r.code !== null).map((r) => r.code)).not.toContain(2);
    expect(ran.some((r) => r.code === 0)).toBe(true);
  });

  it('history --limit keeps the limit on the hinted history, which the real program gets from runCli (M9)', async () => {
    const { cwd } = await writeDays(THREE);

    const asked = await cli(cwd, ['history', '--limit', '5']);

    expect(asked.stderr).toContain('next: LCP, CLS and transfer of one route, run by run: npx smokejumper history --route <route> --limit 5\n');
    expect(asked.stderr).toContain(': npx smokejumper compare\n');
  });

  it('history of two runs of two sites offers no compare, which would exit 2 there', async () => {
    const cwd = await ungrouped([
      { id: '20261203-100000-a1b2', baseURL: 'http://localhost:3000' },
      { id: '20261204-100000-a1b2', baseURL: 'http://localhost:4000' },
    ]);

    const asked = await cli(cwd, ['history']);
    const ran = await runEach(cwd, asked.stderr);

    expect(ran.filter((r) => r.argv[0] === 'compare').map((r) => r.code)).toEqual([]);
  });

  it('history offers compare only with an earlier run of the latest (the one it counts is the one compare picks)', async () => {
    const lone = await writeDays([{ day: 3, findings: [overflow(1)] }]);

    const asked = await cli(lone.cwd, ['history']);

    expect(asked.code).toBe(0);
    expect(hintedArgv(asked.stderr).map((argv) => argv[0])).not.toContain('compare');
  });
});

describe('init leads to commands that have a config, and skills install works', () => {
  it('writes the config the hinted crawl, plan and skills install need, and skills install exits 0', async () => {
    const cwd = await makeTempDir('sj-works-init-');
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'app', type: 'module', dependencies: {} }));

    const asked = await cli(cwd, ['init']);
    const hinted = hintedArgv(asked.stderr);

    expect(asked.code).toBe(0);
    expect(existsSync(join(cwd, 'smokejumper.config.ts')) || existsSync(join(cwd, 'smokejumper.config.mjs'))).toBe(true);
    expect(hinted.map((argv) => argv[0])).toEqual(['crawl', 'plan', 'skills']);
    expect((await cli(cwd, hinted[2] as string[], { CI: 'true' })).code).toBe(0);
  });
});

describe('skills status names what skills install does', () => {
  it('offers the install where nothing is installed anywhere, and that install clears the hint', async () => {
    const cwd = await makeTempDir('sj-works-skills-');

    const before = await cli(cwd, ['skills', 'status']);

    expect(hintedArgv(before.stderr)).toEqual([['skills', 'install']]);
    expect((await cli(cwd, ['skills', 'install'], { CI: 'true' })).code).toBe(0);
    expect((await cli(cwd, ['skills', 'status'])).stderr).toBe('');
  });

  it('leaves out the agent that the person left out (R16): after install --agent claude, the other agent is no gap', async () => {
    const cwd = await makeTempDir('sj-works-skills-');
    expect((await cli(cwd, ['skills', 'install', '--agent', 'claude'], { CI: 'true' })).code).toBe(0);

    const status = await cli(cwd, ['skills', 'status']);

    expect(status.stderr).toBe('');
    expect(status.stdout).toContain('missing .agents/skills/');
  });

  it('says that copies of that agent are not installed, and the install it offers is for that agent only (R16)', async () => {
    const cwd = await makeTempDir('sj-works-skills-');
    expect((await cli(cwd, ['skills', 'install', '--agent', 'claude'], { CI: 'true' })).code).toBe(0);
    await unlink(join(cwd, '.claude', 'commands', 'smokejumper-qa.md'));

    const before = await cli(cwd, ['skills', 'status']);
    const hinted = hintedArgv(before.stderr);

    expect(before.stderr).toBe('next: 1 copy is not installed here: npx smokejumper skills install --agent claude\n');
    expect(hinted).toEqual([['skills', 'install', '--agent', 'claude']]);
    expect((await cli(cwd, hinted[0] ?? [], { CI: 'true' })).code).toBe(0);
    expect((await cli(cwd, ['skills', 'status'])).stderr).toBe('');
    expect(existsSync(join(cwd, '.agents', 'skills'))).toBe(false);
  });

  it('does the same for the other agent: install --agent agents leaves claude and its commands out', async () => {
    const cwd = await makeTempDir('sj-works-skills-');
    expect((await cli(cwd, ['skills', 'install', '--agent', 'agents'], { CI: 'true' })).code).toBe(0);

    const status = await cli(cwd, ['skills', 'status']);

    expect(status.stderr).toBe('');
  });

  it('names --force for an edited copy and offers no command, because skills install changes nothing for it', async () => {
    const cwd = await makeTempDir('sj-works-skills-');
    await cli(cwd, ['skills', 'install'], { CI: 'true' });
    const edited = join(cwd, '.claude', 'commands', 'smokejumper-qa.md');
    await writeFile(edited, `${await readFile(edited, 'utf8')}\nmy own line\n`);

    const status = await cli(cwd, ['skills', 'status']);
    const again = await cli(cwd, ['skills', 'install'], { CI: 'true' });

    expect(status.stderr).toBe('next: 1 installed copy was edited; skills install leaves it, and --force replaces your edits\n');
    expect(hintedArgv(status.stderr)).toEqual([]);
    // the premise of the reason: install leaves the edit as it is
    expect(again.code).toBe(0);
    expect(await readFile(edited, 'utf8')).toContain('my own line');
  });
});

describe('every hint of every result has the state its command needs (M11)', () => {
  /** each hinted command of each result, with the facts of the result, in the contexts that have a config and git */
  function hinted(first: string): Array<{ where: string; outcome: (typeof ALL_VARIANTS)[number]['outcome']; words: string[] }> {
    const found = [];
    for (const { name, outcome } of ALL_VARIANTS) {
      for (const hint of nextSteps(outcome, ctxOf())) {
        const words = (hint.command ?? '').replace('npx smokejumper ', '').split(' ');
        if (words[0] === first) found.push({ where: name, outcome, words });
      }
    }
    return found;
  }

  it('offers run after a sign-in only when the project has a spec', () => {
    const afterAuth = hinted('run').filter((h) => h.outcome.command === 'auth');

    expect(afterAuth.length).toBeGreaterThan(0);
    expect(afterAuth.filter((h) => ((h.outcome as { specs: number | null }).specs ?? 0) <= 0).map((h) => h.where)).toEqual([]);
  });

  it('offers compare after runs only for a result that says the latest run has an earlier one', () => {
    const afterRuns = hinted('compare').filter((h) => h.outcome.command === 'runs');

    expect(afterRuns.length).toBeGreaterThan(0);
    expect(afterRuns.filter((h) => (h.outcome as { comparable: boolean }).comparable !== true).map((h) => h.where)).toEqual([]);
  });

  /** Why each result that hints `run` may: the fact of that result that says a spec exists. */
  const SPEC_EXISTS: Record<string, (o: Record<string, unknown>) => boolean> = {
    auth: (o) => ((o.specs as number | null) ?? 0) > 0,
    impact: (o) => ((o.affected as number | null) ?? 0) > 0,
    routes: (o) => ((o.routes as number | null) ?? 0) > 0 && o.withoutSpec === 0,
    run: (o) => ((o.specs as number | null) ?? 0) > 0,
    baseline: (o) => o.via !== 'crawl',
    plan: (o) => (o.drafted as number) > 0,
    spec: (o) => o.accepted === true,
  };
  /** Why each result that hints `compare` may: the fact of that result that says an earlier run exists. */
  const EARLIER_RUN: Record<string, (o: Record<string, unknown>) => boolean> = {
    run: (o) => o.earlierRun === true,
    crawl: (o) => o.earlierRun === true,
    runs: (o) => o.comparable === true,
    history: (o) => ((o.runs as number | null) ?? 0) > 1,
  };

  it('offers run from no result without the fact that a spec exists, whatever the command that ran', () => {
    const offenders = hinted('run').filter((h) => SPEC_EXISTS[h.outcome.command]?.(h.outcome as unknown as Record<string, unknown>) !== true);

    expect(offenders.map((h) => `${h.outcome.command}: ${h.where}`)).toEqual([]);
    // the sources the walk saw, so a new source of a run hint fails here until it is given its fact
    expect([...new Set(hinted('run').map((h) => h.outcome.command))].sort()).toEqual(Object.keys(SPEC_EXISTS).sort());
  });

  it('offers compare from no result without the fact that an earlier run exists, whatever the command that ran', () => {
    const offenders = hinted('compare').filter((h) => EARLIER_RUN[h.outcome.command]?.(h.outcome as unknown as Record<string, unknown>) !== true);

    expect(offenders.map((h) => `${h.outcome.command}: ${h.where}`)).toEqual([]);
    expect([...new Set(hinted('compare').map((h) => h.outcome.command))].sort()).toEqual(Object.keys(EARLIER_RUN).sort());
  });

  it('offers no baseline after a signed-in crawl, in any variant', () => {
    const signedIn = ALL_VARIANTS.flatMap(({ name, outcome }) =>
      nextSteps(outcome, ctxOf({ given: [{ flag: '--auth', value: 'admin' }] }))
        .filter((hint) => (hint.command ?? '').startsWith('npx smokejumper baseline'))
        .map((hint) => `${name}: ${hint.command}`),
    );

    expect(signedIn).toEqual([]);
  });

  it('never offers a command that needs a config in a folder with none', () => {
    const noConfig = ALL_VARIANTS.flatMap(({ name, outcome }) =>
      nextSteps(outcome, ctxOf({ hasConfig: false }))
        .filter((hint) => Object.keys(COMMAND_NEEDS).filter((c) => COMMAND_NEEDS[c]?.config === true).includes((hint.command ?? '').split(' ')[1] ?? ''))
        .map((hint) => `${name}: ${hint.command}`),
    );

    expect(noConfig).toEqual([]);
  });
});

describe('the state a hint for run needs is there', () => {
  async function projectWith(specs: boolean): Promise<string> {
    const cwd = await makeTempDir('sj-works-specs-');
    await writeFile(join(cwd, 'smokejumper.config.mjs'), CONFIG);
    if (specs) {
      await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
      await writeFile(join(cwd, 'smokejumper', 'specs', 'specs.yaml'), SPEC);
    }
    return cwd;
  }

  it('counts the specs of the project, as the hint after a saved sign-in reads them (M10 b)', async () => {
    const count = async (cwd: string, name = 'admin'): Promise<number | null> => specCountOf(resolveConfig({ baseURL: 'http://localhost:3000' }, cwd, null), name);

    // a spec that does not sign in with it is not one that uses the sign-in (H10)
    expect(await count(await projectWith(false))).toBe(0);
    expect(await count(await projectWith(true))).toBe(0);
  });

  it('counts only the specs that sign in with this name, and none when a spec cannot be read (H10)', async () => {
    const cwd = await projectWith(true);
    const specs = join(cwd, 'smokejumper', 'specs');
    const count = async (name: string): Promise<number | null> => specCountOf(resolveConfig({ baseURL: 'http://localhost:3000' }, cwd, null), name);
    await writeFile(join(specs, 'signed-in.yaml'), 'dash:\n  route: /dash\n  purpose: The dashboard\n  status: draft\n  auth: admin\n');
    await writeFile(join(specs, 'other.yaml'), 'billing:\n  route: /billing\n  purpose: Bills\n  status: draft\n  auth: staff\n');

    expect(await count('admin')).toBe(1);
    expect(await count('staff')).toBe(1);
    expect(await count('nobody')).toBe(0);

    await writeFile(join(specs, 'broken.yaml'), 'bad:\n  route: no slash\n  status: nonsense\n');
    expect(await count('admin')).toBeNull();
  });
});
