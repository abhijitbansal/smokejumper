// What every command reports as its outcome (`setOutcome`): one member of a typed union per command, with the facts a next-step hint
// would need (the hints print it: next-steps/). Each command is run through `runCli` with a failing and a succeeding command line and the
// outcome is read from the invocation, so a command that forgets `setOutcome` (or sets it in the wrong place) is caught.
// Run, crawl and baseline succeed only with a browser: their facts are derived by `runFactsOf` (tested here from a report) and the
// whole path is in outcome.browser.test.ts.
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import { COMMAND_NAMES, EMPTY_FACTS, finishOutcome, newInvocation, runFactsOf, setOutcome } from '../src/outcome';
import { runComment } from '../src/commands/comment';
import { buildProgram, runCli } from '../src/program';
import { reportOf, twoRuns } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
import { configYaml } from './helpers';
import { richReport } from './report-fixture';

scrubGitEnv();

const CONFIG = configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' });
const RUN_ID = '20261206-090000-abcd';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** A folder with a config (unless `withConfig` is false) and one finished run that `review`, `report`, `runs` and `spec` can read. */
async function project(withConfig = true): Promise<string> {
  const cwd = await realpath(await makeTempDir('sj-outcome-'));
  if (withConfig) writeFiles(cwd, { 'smokejumper.config.yaml': CONFIG });
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const dir = join(runsDir, RUN_ID);
  const report = { ...richReport(), run: { ...richReport().run, id: RUN_ID } };
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(report));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const p of report.pages) {
    if (p.screenshot) await writeFile(join(dir, p.screenshot), TINY_PNG);
    if (p.snapshot) await writeFile(join(dir, p.snapshot), `- heading "${p.route}"\n`);
  }
  await writeFile(join(runsDir, 'latest.txt'), `${RUN_ID}\n`);
  return cwd;
}

/** `argv` run in `cwd`, with the run logs and the home folder of the test kept in folders of its own. */
async function outcomeOf(argv: string[], cwd: string) {
  const home = await makeTempDir('sj-outcome-home-');
  const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: join(home, 'logs'), HOME: home, XDG_CONFIG_HOME: home, PATH: process.env.PATH });
  const code = await runCli(argv, f.io);
  return { code, outcome: f.invocation.outcome, stderr: f.stderr() };
}

describe('the outcome of each command: a failing command line', () => {
  it('init: a framework that does not exist writes nothing', async () => {
    const { outcome } = await outcomeOf(['init', '--framework', 'bogus'], await project(false));

    expect(outcome).toEqual({ command: 'init', code: 2, hasConfig: null, configCreated: false, configExisted: false, framework: null, startURL: null, configAbove: false, ciReady: false });
  });

  it.each([
    { sub: 'from-chrome' as const, argv: ['auth', 'from-chrome', 'nobody'] },
    { sub: 'login' as const, argv: ['auth', 'login', 'nobody'] },
  ])('auth $sub: a name the config does not have saves nothing', async ({ sub, argv }) => {
    const { code, outcome } = await outcomeOf(argv, await project());

    expect(outcome).toEqual({ command: 'auth', code, hasConfig: true, sub, name: 'nobody', saved: false, specs: null });
    expect(code).toBe(2);
  });

  it.each([
    { command: 'crawl' as const, argv: ['crawl', 'http://127.0.0.1:1/'] },
    { command: 'run' as const, argv: ['run'] },
    { command: 'baseline' as const, argv: ['baseline'] },
  ])('$command: with no config there is no report', async ({ command, argv }) => {
    const { outcome } = await outcomeOf(argv, await project(false));

    // a crawl names itself in `via` (design 2: a crawl with no config is told to make one, a run is not told to crawl)
    expect(outcome).toEqual({ command, code: 2, hasConfig: false, ...(command === 'baseline' ? { entries: null } : {}), ...(command === 'crawl' ? EMPTY_FACTS.crawl : EMPTY_FACTS.run) });
    expect((outcome as { via: string }).via).toBe(command === 'crawl' ? 'crawl' : 'run');
  });

  it('impact: with no config it affects nothing', async () => {
    const { outcome } = await outcomeOf(['impact', '--base', 'HEAD'], await project(false));

    expect(outcome).toEqual({ command: 'impact', code: 2, hasConfig: false, affected: null, newRoutes: 0, newDynamic: 0, escalated: false });
  });

  it('routes: with no config it lists nothing', async () => {
    const { outcome } = await outcomeOf(['routes'], await project(false));

    expect(outcome).toEqual({ command: 'routes', code: 2, hasConfig: false, routes: null, withoutSpec: null });
  });

  it('report: a run that does not exist has no page to open', async () => {
    const { outcome } = await outcomeOf(['report', '--print', 'no-such-run'], await project());

    expect(outcome).toEqual({ command: 'report', code: 2, hasConfig: true, opened: false, reportPath: null });
  });

  it('runs: a limit that is not a number lists nothing', async () => {
    const { outcome } = await outcomeOf(['runs', '--limit', 'x'], await project());

    expect(outcome).toEqual({ command: 'runs', code: 2, hasConfig: null, runs: null, comparable: false, latestReport: null, unreadable: 0 });
  });

  it('logs: a log that does not exist is named and none is shown', async () => {
    const { outcome } = await outcomeOf(['logs', 'show', '20990101-000000-zzzz'], await project());

    expect(outcome).toEqual({ command: 'logs', code: 2, hasConfig: null, sub: 'show', logs: null });
  });

  it('review: an answer file that is not there is refused, and the run is named', async () => {
    const { outcome } = await outcomeOf(['review', '--ingest', '/nowhere/answer.json'], await project());

    expect(outcome).toMatchObject({ command: 'review', code: 2, mode: 'ingest', runRef: RUN_ID });
  });

  it('review: a run that does not exist leaves the run reference empty', async () => {
    const { outcome } = await outcomeOf(['review', 'no-such-run'], await project());

    expect(outcome).toEqual({ command: 'review', code: 2, hasConfig: true, mode: 'pack', runRef: null, specUpdates: 0 });
  });

  it('analyze: a run that does not exist leaves the run reference empty', async () => {
    const { outcome } = await outcomeOf(['analyze', 'no-such-run'], await project());

    expect(outcome).toEqual({ command: 'analyze', code: 2, hasConfig: true, mode: 'pack', runRef: null });
  });

  it('plan: --pack with --ingest is refused after the mode was read from the flags', async () => {
    const { outcome } = await outcomeOf(['plan', '--pack', '--ingest', '/x'], await project());

    expect(outcome).toEqual({ command: 'plan', code: 2, hasConfig: null, mode: 'ingest', drafted: 0, proposals: 0 });
  });

  it('spec: a run with no proposals file is refused', async () => {
    const { outcome } = await outcomeOf(['spec', 'accept', 'no-such-run', 'about', '--proposal', 'x'], await project());

    expect(outcome).toEqual({ command: 'spec', code: 2, hasConfig: true, sub: 'accept', proposals: null, accepted: false });
  });

  it('comment: a report file that is not there leaves no action', async () => {
    const { outcome } = await outcomeOf(['comment', '--report', 'nowhere.json'], await project());

    expect(outcome).toEqual({ command: 'comment', code: 2, hasConfig: null, action: null });
  });

  it('skills: an agent that does not exist installs nothing', async () => {
    const { outcome } = await outcomeOf(['skills', 'install', '--agent', 'bogus'], await project());

    expect(outcome).toEqual({ command: 'skills', code: 2, hasConfig: null, sub: 'install', changed: 0, missing: 0, outdated: 0, edited: 0, outdatedHome: 0, installed: 0, installedHome: 0, agentOnly: null });
  });
});

describe('the outcome of each command: a command line that succeeds', () => {
  it('init: writes a config and names the framework and the address its hint would crawl', async () => {
    const { code, outcome } = await outcomeOf(['init'], await project(false));

    expect(code).toBe(0);
    expect(outcome).toMatchObject({ command: 'init', code: 0, configCreated: true, configExisted: false, framework: 'generic', startURL: 'http://localhost:3000', configAbove: false });
  });

  it('init: a folder that has a config keeps it and names its framework', async () => {
    const { outcome } = await outcomeOf(['init'], await project());

    expect(outcome).toMatchObject({ command: 'init', code: 0, configCreated: false, configExisted: true, framework: 'generic', startURL: 'http://127.0.0.1:1', configAbove: false });
  });

  it('impact: counts the specs, the new routes and whether everything was escalated', async () => {
    const { outcome } = await outcomeOf(['impact', '--base', 'HEAD', '--json'], await project());

    expect(outcome).toMatchObject({ command: 'impact', code: 0, hasConfig: true, affected: 0, newRoutes: 0 });
    expect(typeof (outcome as { escalated: unknown }).escalated).toBe('boolean');
  });

  it('routes: counts the routes and those with no spec', async () => {
    const cwd = await project();
    writeFiles(cwd, { 'smokejumper/specs/specs.yaml': 'about:\n  route: /about\n  purpose: Who runs the shop.\n  status: approved\n' });

    const { outcome } = await outcomeOf(['routes', '--json'], cwd);

    expect(outcome).toMatchObject({ command: 'routes', code: 0, hasConfig: true, routes: 1, withoutSpec: 0 });
  });

  it('report: names the page it printed and did not open it', async () => {
    const cwd = await project();

    const { outcome } = await outcomeOf(['report', '--print'], cwd);

    expect(outcome).toEqual({ command: 'report', code: 0, hasConfig: true, opened: false, reportPath: join(cwd, '.smokejumper', 'runs', RUN_ID, 'report.html') });
  });

  it('runs: counts the runs listed', async () => {
    const { outcome } = await outcomeOf(['runs', '--json'], await project());

    // the run has a report.html, so `report` with no argument would open it; the run folder is read without a warning
    expect(outcome).toEqual({ command: 'runs', code: 0, hasConfig: true, runs: 1, comparable: false, latestReport: RUN_ID, unreadable: 0 });
  });

  it('logs: counts the logs listed, none of them when the folder is empty', async () => {
    const { outcome } = await outcomeOf(['logs'], await project());

    expect(outcome).toEqual({ command: 'logs', code: 0, hasConfig: null, sub: 'list', logs: 0 });
  });

  it('review: writes the pack of the run it names', async () => {
    const { code, outcome } = await outcomeOf(['review'], await project());

    expect(code).toBe(0);
    expect(outcome).toMatchObject({ command: 'review', code: 0, hasConfig: true, mode: 'pack', runRef: RUN_ID });
  });

  it('review: --not-run records why and names the run', async () => {
    const { outcome } = await outcomeOf(['review', '--not-run', 'declined'], await project());

    expect(outcome).toMatchObject({ command: 'review', code: 0, mode: 'not-run', runRef: RUN_ID });
  });

  it.each([
    { mode: 'pack' as const, extra: [] as string[] },
    { mode: 'print' as const, extra: ['--print'] },
  ])('analyze: $mode names the run it analyzed', async ({ mode, extra }) => {
    const { cwd } = await twoRuns();

    const { code, outcome } = await outcomeOf(['analyze', ...extra], cwd);

    expect(code).toBe(0);
    expect(outcome).toMatchObject({ command: 'analyze', code: 0, mode, runRef: 'pr-42/20261213-101500-a1b2' });
  });

  it('plan: a refresh pack with no spec to refresh drafts none', async () => {
    const { outcome } = await outcomeOf(['plan', '--refresh'], await project());

    expect(outcome).toEqual({ command: 'plan', code: 0, hasConfig: true, mode: 'refresh', drafted: 0, proposals: 0 });
  });

  it('skills: status counts the copies that are not current', async () => {
    const { outcome } = await outcomeOf(['skills', 'status'], await project());

    expect(outcome).toMatchObject({ command: 'skills', code: 0, sub: 'status' });
    expect((outcome as { changed: number }).changed).toBeGreaterThan(0);
  });

  it('skills: install writes the bundled copies and counts them', async () => {
    const { outcome } = await outcomeOf(['skills', 'install'], await project());

    expect(outcome).toMatchObject({ command: 'skills', code: 0, sub: 'install' });
    expect((outcome as { changed: number }).changed).toBeGreaterThan(0);
  });

  it('comment: names what GitHub did, created or updated', async () => {
    const cwd = await project();
    writeFiles(cwd, { 'report.json': JSON.stringify(richReport()) });
    const f = fakeIo(cwd, { GITHUB_TOKEN: 'ghs_outcomeTestToken0123456789' });
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input));
      const reply = (status: number, value: unknown): Response => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
      if (url.pathname === '/user') return reply(403, { message: 'Resource not accessible by integration' });
      if ((init?.method ?? 'GET') === 'POST') return reply(201, { id: 77, body: '', user: { login: 'github-actions[bot]' } });
      return reply(200, []);
    }) as typeof fetch;

    const code = await runComment({ report: 'report.json', repo: 'octo/shop', pr: '7', fetch: fetchImpl }, f.io);

    expect(code).toBe(0);
    expect(f.invocation.facts).toEqual({ action: 'created' });
  });

  it('run --changed with no spec affected: a report with a PASS and the run it wrote, with no browser', async () => {
    const repo = await realpath(await makeTempDir('sj-outcome-git-'));
    git(repo, 'init', '-q', '-b', 'main');
    writeFiles(repo, { 'smokejumper.config.yaml': CONFIG, 'smokejumper/specs/specs.yaml': 'about:\n  route: /about\n  purpose: Who runs the shop.\n  status: approved\n' });
    commitAll(repo, 'base');

    const { code, outcome } = await outcomeOf(['run', '--changed', '--base', 'HEAD'], repo);

    expect(code).toBe(0);
    expect(outcome).toMatchObject({ command: 'run', code: 0, hasConfig: true, verdict: 'PASS', findings: 0, gating: 0, drafts: 0, specs: 1, anonymous: false });
    expect((outcome as { runRef: string }).runRef).toMatch(/^\d{8}-\d{6}-/);
    expect((outcome as { reportPath: string }).reportPath).toBe(join(repo, '.smokejumper', 'runs', (outcome as { runRef: string }).runRef, 'report.html'));
  });
});

describe('runFactsOf: what a report that was made tells a next-step hint', () => {
  const report = (over: Partial<Report>): Report => reportOf('20261206-090000-abcd', [], over);
  const where = { runRef: 'nightly/20261206-090000-abcd', reportPath: '/p/report.html', specs: 4, anonymous: false };

  it('reads the verdict from the exit code and the counts from the summary, the warnings and the drafts', () => {
    const base = richReport();
    const made = report({
      summary: { ...base.summary, exitCode: 1, findings: 7, gating: 2 },
      warnings: ['one', 'two', 'three'],
      newRoutes: ['/a', '/b'],
      drafts: [{ route: '/a', file: 'a.md', drafted: 'skeleton' }],
    });

    expect(runFactsOf(made, where)).toEqual({
      verdict: 'FAIL', findings: 7, gating: 2, warnings: 3, drafts: 1, newRoutes: ['/a', '/b'], runRef: where.runRef, reportPath: where.reportPath, specs: 4, anonymous: false,
    });
  });

  it.each([
    { exitCode: 0 as const, verdict: 'PASS' },
    { exitCode: 1 as const, verdict: 'FAIL' },
    { exitCode: 2 as const, verdict: 'INCOMPLETE' },
    { exitCode: 3 as const, verdict: 'INCOMPLETE' },
  ])('exit $exitCode is $verdict', ({ exitCode, verdict }) => {
    const made = report({ summary: { ...richReport().summary, exitCode } });

    expect(runFactsOf(made, where).verdict).toBe(verdict);
  });

  it('counts no draft when the report has none, and copies the route list so the report is not shared', () => {
    const made = report({ newRoutes: ['/a'] });
    delete (made as { drafts?: unknown }).drafts;

    const facts = runFactsOf(made, { ...where, specs: null, anonymous: true });
    facts.newRoutes.push('/changed');

    expect(facts).toMatchObject({ drafts: 0, specs: null, anonymous: true });
    expect(made.newRoutes).toEqual(['/a']);
  });
});

describe('the outcome machinery', () => {
  it('names every command of the program, each with defaults', () => {
    const registered = buildProgram(fakeIo('/tmp').io, () => {}).commands.map((c) => c.name());

    expect([...COMMAND_NAMES].sort()).toEqual([...registered].sort());
    expect(Object.keys(EMPTY_FACTS).sort()).toEqual([...registered].sort());
    // positive control: the oracle is not empty
    expect(registered).toContain('baseline');
  });

  it('keeps the facts a command set and the exit code it ended with, and gives each outcome arrays of its own', () => {
    const invocation = newInvocation();
    setOutcome({ invocation }, 'runs', { runs: 3 });

    const first = finishOutcome(invocation, 'run', 1);
    (first as { newRoutes: string[] }).newRoutes.push('/leak');
    const second = finishOutcome(invocation, 'run', 0);

    expect(finishOutcome(invocation, 'runs', 0)).toMatchObject({ command: 'runs', code: 0, runs: 3 });
    expect((second as { newRoutes: string[] }).newRoutes).toEqual([]);
  });

  it('a command with no invocation on its io sets nothing and does not throw', () => {
    const io = {};
    setOutcome(io, 'runs', { runs: 1 });
    expect(io).toEqual({});
  });

  it('leaves no outcome for a usage error, which no action ran for', async () => {
    const f = fakeIo(await project());

    const code = await runCli(['run', '--no-such-flag'], f.io);

    expect(code).toBe(2);
    expect(f.invocation.outcome).toBeUndefined();
  });

  it('is the invocation the caller put on its io that holds the outcome', async () => {
    const f = fakeIo(await project());

    await runCli(['runs'], f.io);

    expect(f.invocation.outcome).toMatchObject({ command: 'runs', runs: 1 });
  });
});
