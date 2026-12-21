// What `buildRunReport` and its helpers do on a terminal (D340): the banner, the logger without its `info` lines, the live area
// stopped before the lines that follow, and the Lighthouse line. `session.test.ts` pins the session with a hand-made body and
// `cli.browser.test.ts` runs on a pipe, so neither reaches this wiring. A run with nothing to test (`--changed` found no affected
// spec) starts no browser, which keeps these unit tests.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Logger, RunEvent } from '@smokejumper/core';
import { resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { bannerDetail, buildRunReport, lighthouseProgress, runLogger, type ExecuteArgs } from '../src/commands/shared';
import { withSession, type SessionDeps } from '../src/session';
import type { UiMode } from '../src/ui/mode';
import { styleFor } from '../src/ui/style';
import { cliVersion } from '../src/version';
import { fakeIo } from './fake-io';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
import { richReport } from './report-fixture';

scrubGitEnv();

const RICH: UiMode = { layout: 'rich', color: false, unicode: true, links: false };
const RICH_COLOR: UiMode = { layout: 'rich', color: true, unicode: true, links: false };
const PLAIN: UiMode = { layout: 'plain', color: false, unicode: false, links: false };
const ERASE_2 = '\u001b[2A\r\u001b[0J';

let home: string;
beforeAll(async () => {
  home = await realpath(await makeTempDir('sj-shared-rich-home-'));
});

/** A project folder that is a clean git repository with one commit on `main`. */
async function cleanRepo(): Promise<{ repo: string; commit7: string }> {
  const repo = await realpath(await makeTempDir('sj-shared-rich-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFiles(repo, { 'tracked.txt': 'one\n' });
  commitAll(repo, 'base');
  return { repo, commit7: git(repo, 'rev-parse', 'HEAD').trim().slice(0, 7) };
}

/** a terminal (or a pipe) on stderr, and a ticker the test counts instead of a timer */
async function setup(layout: 'rich' | 'plain') {
  const { repo, commit7 } = await cleanRepo();
  const logDir = join(await makeTempDir('sj-shared-rich-log-'), 'logs');
  const fake = fakeIo(repo, { CI: '', SMOKEJUMPER_LOG_DIR: logDir, SMOKEJUMPER_APP_VERSION: '2.4.1', NO_COLOR: '1', PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home });
  if (layout === 'rich') {
    fake.io.stderrIsTTY = true;
    fake.io.stderrColumns = () => 100;
    fake.io.stderrRows = () => 30;
  }
  const ticker = { started: 0, stopped: 0 };
  const deps: SessionDeps = {
    ticker: {
      start: () => {
        ticker.started++;
        return () => void ticker.stopped++;
      },
    },
  };
  const config = resolveConfig({ baseURL: 'http://localhost:3000' }, repo, null);
  return { fake, deps, ticker, config, commit7 };
}

const passStart = (label: string): RunEvent => ({ type: 'pass-start', label, route: '/a', url: 'http://localhost/a', width: 375, kind: 'page', scheduled: 2 });

/** `buildRunReport` of a run with nothing to test, in a session of its own. `before` runs first, inside the session; `seen` is stderr when the report is built. */
async function buildNothingToRun(
  layout: 'rich' | 'plain',
  over: Partial<ExecuteArgs> = {},
  before: (s: Parameters<Parameters<typeof withSession>[3]>[0]) => void = () => {},
  prepare: (repo: string) => void = () => {},
) {
  const { fake, deps, ticker, config, commit7 } = await setup(layout);
  prepare(config.root);
  const impact = { ...richReport().impact!, affected: [], reason: {}, newRoutes: [] };
  let seen = '';
  let tickerAtReturn = { started: 0, stopped: 0 };
  let built: Awaited<ReturnType<typeof buildRunReport>> | undefined;
  await withSession(fake.io, {}, 'run', async (session) => {
    before(session);
    built = await buildRunReport(
      {
        io: session.io, opts: {}, config, mode: 'run', baseURL: config.baseURL, reachableURL: config.baseURL, specs: [], targets: [],
        changed: { base: 'origin/main', impact }, session, ...over,
      },
      { useBaseline: false },
    );
    seen = fake.stderr();
    tickerAtReturn = { ...ticker };
    return 0;
  }, deps);
  const logDir = fake.io.env['SMOKEJUMPER_LOG_DIR']!;
  const logged = readdirSync(logDir).flatMap((name) => readFileSync(join(logDir, name), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>));
  return { stderr: fake.stderr(), seen, tickerAtReturn, commit7, report: built!.report, logged };
}

describe('buildRunReport on a terminal', () => {
  it('opens with one banner: the tool and command, the target with its size, and the commit', async () => {
    const { stderr, commit7 } = await buildNothingToRun('rich');

    expect(stderr).toBe(`▲ smokejumper ${cliVersion()}  run\n  http://localhost:3000  0 specs\n  commit ${commit7} on main\n`);
  });

  it('names the command that made the run, a baseline here', async () => {
    const { stderr } = await buildNothingToRun('rich', { command: 'baseline' });

    expect(stderr.split('\n')[0]).toBe(`▲ smokejumper ${cliVersion()}  baseline`);
  });

  it('leaves the live area erased when it returns, and its ticker stopped once', async () => {
    // a pass started before the report is built: the area is up
    const { seen, tickerAtReturn } = await buildNothingToRun('rich', {}, (s) => s.onEvent(passStart('/a@375')));

    expect(seen.endsWith(ERASE_2)).toBe(true);
    expect(tickerAtReturn).toEqual({ started: 1, stopped: 1 });
    // control: the area was drawn before it was erased
    expect(seen).toContain('⠋ [░░░░░░░░░░░░░░░░░░░░] 0/2');
  });

  it('on a pipe prints no banner and no escape', async () => {
    const { stderr } = await buildNothingToRun('plain');

    expect(stderr).toBe('');
  });
});

// A crawl of another site, and a crawl with no config, are not runs of the project folder: the folder's commit, branch and dirty
// count are not theirs, and the branch name must not travel in a report about another site (D346 (8), whole-plan review S-W2).
describe('buildRunReport and the git state of the folder', () => {
  const dirty = (repo: string): void => writeFileSync(join(repo, 'uncommitted.txt'), 'x\n');
  const gitOfRunLine = (logged: Array<Record<string, unknown>>): unknown => logged.find((line) => line['event'] === 'run');

  it('records the commit, the branch and the dirty count of the project folder for a run of the project (control)', async () => {
    const { report, stderr, logged, commit7 } = await buildNothingToRun('plain', {}, () => {}, dirty);

    expect(report.run.git).toMatchObject({ branch: 'main', dirty: true, changedFiles: 1 });
    expect(report.run.git?.commit.startsWith(commit7)).toBe(true);
    expect(report.run).not.toHaveProperty('gitReason');
    expect(stderr).toBe('warning: 1 file is not committed; the report is marked dirty\n');
    expect(gitOfRunLine(logged)).toMatchObject({ git: { branch: 'main', dirty: true } });
  });

  it.each([
    ['a crawl of another site', { anonymous: true }],
    ['a crawl with no config', { noConfig: true }],
  ] satisfies Array<[string, Partial<ExecuteArgs>]>)('does not read the folder for %s: no git in the report, the log, the banner or the stderr', async (_name, over) => {
    const { report, stderr, logged } = await buildNothingToRun('rich', over, () => {}, dirty);

    expect(report.run).not.toHaveProperty('git');
    expect(report.run).not.toHaveProperty('gitReason');
    expect(gitOfRunLine(logged)).toMatchObject({ event: 'run', git: null });
    expect(gitOfRunLine(logged)).not.toHaveProperty('gitReason');
    expect(stderr).not.toContain('main');
    expect(stderr).not.toContain('commit');
    expect(stderr).not.toContain('not committed');
    // the banner is still there: only the commit line is not
    expect(stderr).toBe(`▲ smokejumper ${cliVersion()}  run\n  http://localhost:3000  0 specs\n`);
  });
});

describe('bannerDetail', () => {
  it.each([
    [{ mode: 'run', targets: [1] }, '1 spec'],
    [{ mode: 'run', targets: [1, 2, 3] }, '3 specs'],
    [{ mode: 'run', targets: [] }, '0 specs'],
    [{ mode: 'crawl', targets: [], crawl: { maxPages: 50, viewports: [375, 768, 1280] } }, 'up to 50 pages at 3 screen sizes'],
    [{ mode: 'crawl', targets: [], crawl: { maxPages: 1, viewports: [375] } }, 'up to 1 page at 1 screen size'],
    [{ mode: 'crawl', targets: [] }, 'up to 0 pages at 0 screen sizes'],
  ] as const)('bannerDetail(%j) is %j', (args, expected) => {
    expect(bannerDetail(args)).toBe(expected);
  });

  it('a crawl says nothing of its specs', () => {
    expect(bannerDetail({ mode: 'crawl', targets: [1, 2], crawl: { maxPages: 5, viewports: [375] } })).toBe('up to 5 pages at 1 screen size');
  });
});

describe('runLogger', () => {
  /** the logger's four levels, called with one text each, and what reached `io.err` */
  function printed(log: Logger, io: ReturnType<typeof fakeIo>): string[] {
    log.info('i');
    log.warn('w');
    log.error('e');
    log.debug('d');
    return io.stderr().split('\n').filter((line) => line !== '');
  }

  it('on a terminal prints no info line (the session draws it), and the rest as before', () => {
    const fake = fakeIo('/work/project', { CI: '' });
    const lines = printed(runLogger(fake.io, { verbose: true }, { mode: RICH }), fake);

    expect(lines).toEqual(['warning: w', 'error: e', 'debug: d']);
  });

  it('on a pipe prints the info line', () => {
    const fake = fakeIo('/work/project', { CI: '' });
    const lines = printed(runLogger(fake.io, { verbose: true }, { mode: PLAIN }), fake);

    expect(lines).toEqual(['i', 'warning: w', 'error: e', 'debug: d']);
  });

  it('with no session prints the info line', () => {
    const fake = fakeIo('/work/project', { CI: '' });

    expect(printed(runLogger(fake.io, {}), fake)).toEqual(['i', 'warning: w', 'error: e']);
  });

  it('with --quiet prints nothing, on a terminal too', () => {
    const fake = fakeIo('/work/project', { CI: '' });

    expect(printed(runLogger(fake.io, { quiet: true, verbose: true }, { mode: RICH }), fake)).toEqual([]);
  });
});

describe('lighthouseProgress', () => {
  function target(mode: UiMode) {
    const fake = fakeIo('/work/project', { CI: '' });
    const infos: string[] = [];
    const log: Logger = { debug: () => {}, info: (m) => void infos.push(m), warn: () => {}, error: () => {} };
    const session = { mode, style: styleFor(mode, () => 100), io: fake.io };
    return { fake, infos, log, session };
  }

  it('on a terminal writes a dim line through the session and no info line', () => {
    const { fake, infos, log, session } = target(RICH_COLOR);

    lighthouseProgress(session, log, '/checkout');

    expect(fake.stderr()).toBe('\u001b[2mlighthouse: /checkout\u001b[22m\n');
    expect(infos).toEqual([]);
  });

  it('on a terminal keeps a credential in the route out of the line', () => {
    const { fake, log, session } = target(RICH);

    lighthouseProgress(session, log, 'http://user:hunter2@host/x');

    expect(fake.stderr()).toContain('lighthouse: ');
    expect(fake.stderr()).not.toContain('hunter2');
  });

  it.each([['a pipe', PLAIN], ['no session', undefined]] as const)('on %s it is the logger\'s info line and writes nothing itself', (_name, mode) => {
    const { fake, infos, log, session } = target(mode ?? PLAIN);

    lighthouseProgress(mode === undefined ? undefined : session, log, '/checkout');

    expect(infos).toEqual(['lighthouse: /checkout']);
    expect(fake.stderr()).toBe('');
  });
});
