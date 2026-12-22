// The run log of the working commands (D344): what each command hands to its log. `session.test.ts` pins the log itself; this file
// pins the commands, which a log that is never given a config or a result cannot show.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUN_ID_PATTERN, type Report } from '@smokejumper/core';
import { resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { authSetup } from '../src/auth/setup';
import { prepareCrawl } from '../src/commands/crawl';
import type { PlanPack } from '../src/commands/plan-answer';
import { runPlanIngest } from '../src/commands/plan-ingest';
import { planSetup } from '../src/commands/plan-pages';
import { runsDirOf } from '../src/commands/run-ref';
import { prepareRun } from '../src/commands/run';
import { buildRunReport, logResult, type ExecuteArgs } from '../src/commands/shared';
import { runCli } from '../src/program';
import { withSession, type Session } from '../src/session';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';
import { passReport, richReport, sheetReport } from './report-fixture';

const SPEC = '---\nroute: /page\npurpose: test\nstatus: approved\n---\n';

const projectWith = (extra: object) =>
  tempProject({
    'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: 'http://localhost:3000', framework: 'generic', auth: { user: { storageState: '.auth/user.json' } }, ...extra })};\n`,
    'smokejumper/specs/page.md': SPEC,
  });

/** a log folder that does not exist yet: a command that writes nothing leaves it missing */
const missingLogDir = async (): Promise<string> => join(await makeTempDir('sj-wiring-'), 'logs');

/** a plan pack that names the project, so `plan --ingest` gets as far as its config; `configPath` of another project makes the ingest refuse it */
async function packFor(cwd: string, configPath = join(cwd, 'smokejumper.config.mjs')): Promise<string> {
  const planDir = join(cwd, '.smokejumper', 'runs', '20261211-090000-abcd', 'plan');
  await mkdir(planDir, { recursive: true });
  const answerPath = join(planDir, 'answer.json');
  const pack: PlanPack = {
    schemaVersion: 1, runDir: join(planDir, '..'), configPath, specsDir: join(cwd, 'smokejumper', 'specs'),
    baseURL: 'http://localhost:3000', routes: [], answerPath, ingestCommand: `smokejumper plan --ingest '${answerPath}'`,
  };
  await writeFile(join(planDir, 'pack.json'), JSON.stringify(pack));
  await writeFile(answerPath, JSON.stringify({ drafter: { model: 'm', harness: 'h' }, drafts: [] }));
  return answerPath;
}

describe('logs.keep 0 on an exit before the run folder (D344)', () => {
  // each of these reads the config, then exits 2 before `buildRunReport`
  it.each([
    ['run --base-url that is no http(s) URL', ['run', '--base-url', 'ftp://example.test'], 'is not an http(s) URL'],
    ['run --spec that matches no spec', ['run', '--spec', 'nope'], 'matches no spec'],
    ['crawl --auth that names no auth', ['crawl', 'http://localhost:3000/', '--auth', 'nope'], 'unknown auth'],
  ])('%s makes no log folder and no file with keep 0', async (_name, argv, message) => {
    const logDir = await missingLogDir();
    const f = fakeIo(await projectWith({ logs: { keep: 0 } }), { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(argv, f.io)).toBe(2);

    expect(f.stderr()).toContain(message);
    expect(f.stderr()).not.toContain('run log is off');
    expect(existsSync(logDir)).toBe(false);
  });

  it.each([
    ['run --base-url that is no http(s) URL', ['run', '--base-url', 'ftp://example.test']],
    ['run --spec that matches no spec', ['run', '--spec', 'nope']],
    ['crawl --auth that names no auth', ['crawl', 'http://localhost:3000/', '--auth', 'nope']],
  ])('control: %s writes one log with the default keep', async (_name, argv) => {
    const logDir = await missingLogDir();
    const f = fakeIo(await projectWith({}), { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(argv, f.io)).toBe(2);

    const [file, ...rest] = readdirSync(logDir);
    expect(rest).toEqual([]);
    const lines = readFileSync(join(logDir, file as string), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string });
    expect(lines.map((l) => l.event)).toEqual(['start', 'config', 'error', 'end']);
  });

  it('a crawl of another site uses the default keep, as the config says, and the refusal is logged', async () => {
    const logDir = await missingLogDir();
    const f = fakeIo(await projectWith({ logs: { keep: 0 } }), { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(['crawl', 'http://other.example:3001/', '--auth', 'user'], f.io)).toBe(2);

    expect(f.stderr()).toContain('--auth is refused');
    const [file, ...rest] = readdirSync(logDir);
    expect(rest).toEqual([]);
    const lines = readFileSync(join(logDir, file as string), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string });
    expect(lines.map((l) => l.event)).toEqual(['start', 'config', 'error', 'end']);
  });
});

// The commands below pass their session on to a function whose `session` is optional: drop it at the call and the code still builds,
// the config reaches no log, and `logs.keep` is ignored. Each row goes through `runCli`, so the call site is what it pins.
describe('every command that reads the config gives it its session, at the call (D344)', () => {
  const ROWS: Array<[string, (cwd: string) => Promise<string[]>, string]> = [
    ['plan', async () => ['plan'], 'give a route or URL to plan'],
    ['plan --ingest', async (cwd) => ['plan', '--ingest', await packFor(cwd, join(cwd, 'elsewhere.config.mjs'))], 'this pack was built for'],
    ['auth login', async () => ['auth', 'login', 'nope'], 'unknown auth state "nope"'],
    ['auth from-chrome', async () => ['auth', 'from-chrome', 'nope'], 'unknown auth state "nope"'],
    ['baseline --spec', async () => ['baseline', '--spec', 'nope'], 'matches no spec'],
  ];

  it.each(ROWS)('%s makes no log folder and no file with keep 0', async (_name, argvOf, message) => {
    const logDir = await missingLogDir();
    const cwd = await projectWith({ logs: { keep: 0 } });
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(await argvOf(cwd), f.io)).toBe(2);

    expect(f.stderr()).toContain(message);
    expect(f.stderr()).not.toContain('run log is off');
    expect(existsSync(logDir)).toBe(false);
  });

  it.each(ROWS)('control: %s writes one log with the default keep', async (_name, argvOf, message) => {
    const logDir = await missingLogDir();
    const cwd = await projectWith({});
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(await argvOf(cwd), f.io)).toBe(2);

    expect(f.stderr()).toContain(message);
    expect(linesOf(logDir).lines.map((l) => l['event'])).toEqual(['start', 'config', 'error', 'end']);
  });

  // `baseline --crawl` of another site stops at `prepareCrawl`'s result with no browser; the origin of the crawl URL is in its notice and
  // its error line, so a header value that is the host name shows whether the config reached the log. The default keep applies to it.
  it('baseline --crawl keeps a config header value out of the log', async () => {
    const SECRET = 'secret-host.example';
    const logDir = await missingLogDir();
    const f = fakeIo(await projectWith({ http: { headers: { 'x-preview': SECRET } } }), { SMOKEJUMPER_LOG_DIR: logDir });

    expect(await runCli(['baseline', '--crawl', `http://${SECRET}:3001/`], f.io)).toBe(2);

    // the lines do quote the value (control: the mark stands where the host was), and neither the terminal nor the file holds it
    expect(f.stderr()).toContain("http://REDACTED:3001 is not this project's baseURL");
    expect(f.stderr()).toContain("would record another site's findings");
    expect(f.stderr()).not.toContain(SECRET);
    const { lines } = linesOf(logDir);
    expect(lines.map((l) => l['event'])).toEqual(['start', 'config', 'error', 'end']);
    expect(JSON.stringify(lines)).not.toContain(SECRET);
    expect(lines.find((l) => l['event'] === 'error')?.['text']).toContain("would record another site's findings");
  });
});

// A command hands its config to the log, so a value of it that an error line quotes later is kept out of the file. `session.test.ts`
// pins that the log removes what it is given; this pins that each entry point that reads a config gives it.
describe('each command that reads the config hands its secrets to the log (D344)', () => {
  const CONFIG_SECRET = 'config-header-value-4711';
  const ENV_SECRET = 'env-header-value-0815';

  /** the one log file of `enter`, which then prints an error line that quotes both values, as an upstream error that echoes a header would */
  async function logOf(enter: (session: Session, cwd: string) => Promise<unknown>): Promise<string> {
    const cwd = await projectWith({ http: { headers: { 'x-preview': CONFIG_SECRET } } });
    const logDir = await makeTempDir('sj-wiring-');
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: logDir, SMOKEJUMPER_HEADERS: `x-env: ${ENV_SECRET}` });
    await withSession(f.io, {}, 'run', async (session) => {
      await enter(session, cwd);
      session.io.err(`error: upstream echoed ${CONFIG_SECRET} and ${ENV_SECRET}\n`);
      return 2;
    });
    const [file, ...rest] = readdirSync(logDir);
    expect(rest).toEqual([]);
    return readFileSync(join(logDir, file as string), 'utf8');
  }

  it('control: a command that gives nothing leaves both values in the file', async () => {
    const text = await logOf(async () => undefined);
    expect(text).toContain(CONFIG_SECRET);
    expect(text).toContain(ENV_SECRET);
  });

  it.each([
    ['run', (s: Session) => prepareRun({}, s.io, s)],
    ['crawl', (s: Session) => prepareCrawl('http://localhost:3000/', {}, s.io, s)],
    ['plan', (s: Session) => planSetup(s.io, { all: true }, false, s)],
    ['plan --ingest', async (s: Session, cwd: string) => runPlanIngest(await packFor(cwd), {}, s.io, s)],
    ['auth', (s: Session) => authSetup('user', {}, s.io, s)],
    ['review and analyze', (s: Session) => runsDirOf(s.io, {}, s)],
  ])('%s keeps the config header and the SMOKEJUMPER_HEADERS value out of the log', async (_name, enter) => {
    const text = await logOf(enter);
    expect(text).not.toContain(CONFIG_SECRET);
    expect(text).not.toContain(ENV_SECRET);
    // the line was logged, with the values taken out
    expect(text).toContain('upstream echoed REDACTED and REDACTED');
  });
});

/** the lines of the one log file of `dir`, parsed */
function linesOf(dir: string): { file: string; lines: Array<Record<string, unknown>> } {
  const [file, ...rest] = readdirSync(dir);
  expect(rest).toEqual([]);
  const lines = readFileSync(join(dir, file as string), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  return { file: file as string, lines };
}

describe('the findings, warnings and result of a built report reach the log', () => {
  /** `logResult` of `report` inside a real session, and what the file then holds */
  async function logged(report: Report): Promise<Array<Record<string, unknown>>> {
    const logDir = await makeTempDir('sj-wiring-');
    const f = fakeIo('/work/project', { SMOKEJUMPER_LOG_DIR: logDir });
    await withSession(f.io, {}, 'run', async (session) => {
      logResult(session, report, '/work/project/.smokejumper/runs/20261219-101500-0a1b');
      return report.summary.exitCode;
    });
    return linesOf(logDir).lines;
  }

  it('logs one finding line for each finding, the warning and the result of a failing run with an app version', async () => {
    const base = sheetReport();
    const report: Report = { ...base, run: { ...base.run, app: { version: '2.4.1', source: 'env' } }, warnings: ['page /a is slow'] };

    const lines = await logged(report);

    expect(lines.map((l) => l['event'])).toEqual(['start', ...Array<string>(10).fill('finding'), 'warning', 'result', 'end']);
    const findings = lines.filter((l) => l['event'] === 'finding');
    expect(findings.map((l) => l['id'])).toEqual(report.findings.map((f) => f.id));
    // one rule id from `details.ruleId`, none where a finding has none
    expect(findings.at(-1)).toMatchObject({ source: 'perf', severity: 'medium', gating: false, status: 'new', route: '/shop/route-1', viewports: [1440], ruleId: 'budget-lcp' });
    expect(findings[0]).not.toHaveProperty('ruleId');
    expect(lines.find((l) => l['event'] === 'warning')).toMatchObject({ text: 'page /a is slow' });
    expect(lines.find((l) => l['event'] === 'result')).toEqual({
      log: 'smokejumper', v: 1, t: expect.any(String), event: 'result', verdict: 'FAIL', exitCode: 1, findings: 10, gating: 5,
      report: '/work/project/.smokejumper/runs/20261219-101500-0a1b/report.html', app: { version: '2.4.1', source: 'env' },
    });
  });

  it.each<[0 | 1 | 2 | 3, string]>([
    [0, 'PASS'],
    [1, 'FAIL'],
    [2, 'INCOMPLETE'],
    [3, 'INCOMPLETE'],
  ])('maps exit code %i to the verdict %s and writes no app when the run has none', async (exitCode, verdict) => {
    const base = passReport();
    const lines = await logged({ ...base, summary: { ...base.summary, exitCode } });

    const result = lines.find((l) => l['event'] === 'result');
    expect(result).toMatchObject({ verdict, exitCode });
    expect(result).not.toHaveProperty('app');
  });

  it('logs a report warning without the terminal controls a page can put in it', async () => {
    const report: Report = { ...richReport(), warnings: ['check overflow failed during run: \u202egnp.exe \u009b2J'] };

    const lines = await logged(report);

    expect(lines.filter((l) => l['event'] === 'warning').map((l) => l['text'])).toEqual(['check overflow failed during run: gnp.exe  2J']);
  });
});

describe('buildRunReport writes the log of a run (no page to visit)', () => {
  // the run carries the computer's short name by default (D339), so the id is of either shape
  const RUN_ID_FORMAT = RUN_ID_PATTERN;

  /** A run with nothing to test: `--changed` found no affected spec, so no browser starts. */
  async function nothingToRun(configExtra: object, over: Partial<ExecuteArgs> = {}): Promise<{ logDir: string; report: Report; runDir: string }> {
    const cwd = await realpath(await makeTempDir('sj-wiring-run-'));
    const logDir = join(await makeTempDir('sj-wiring-'), 'logs');
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: logDir, SMOKEJUMPER_APP_VERSION: '2.4.1' });
    const config = resolveConfig({ baseURL: 'http://localhost:3000', ...configExtra }, cwd, null);
    const impact = { ...richReport().impact!, affected: [], reason: {}, newRoutes: [] };
    let built: { report: Report; runDir: string } | undefined;
    await withSession(f.io, {}, 'run', async (session) => {
      built = await buildRunReport(
        {
          io: session.io, opts: {}, config, mode: 'run', baseURL: config.baseURL, reachableURL: config.baseURL, specs: [], targets: [],
          changed: { base: 'origin/main', impact }, notices: ['run: a notice of the test'], session, ...over,
        },
        { useBaseline: false },
      );
      return 0;
    });
    return { logDir, ...(built as { report: Report; runDir: string }) };
  }

  it('names the file by the run folder, logs the run, each warning and the result, and ends', async () => {
    const { logDir, report, runDir } = await nothingToRun({});

    const { file, lines } = linesOf(logDir);

    expect(file).toBe(`${report.run.id}.jsonl`);
    expect(report.run.id).toMatch(RUN_ID_FORMAT);
    expect(lines.map((l) => l['event'])).toEqual(['start', 'run', 'warning', 'result', 'end']);
    expect(lines[1]).toMatchObject({ runId: report.run.id, runDir, mode: 'run', baseURL: 'http://localhost:3000' });
    expect(lines[1]?.['runRef']).toEqual(expect.any(String));
    expect(lines[2]).toMatchObject({ text: 'run: a notice of the test' });
    expect(lines[3]).toMatchObject({ verdict: 'PASS', exitCode: 0, findings: 0, gating: 0, report: join(runDir, 'report.html'), app: { version: '2.4.1', source: 'env' } });
    expect(lines[4]).toMatchObject({ exitCode: 0 });
  });

  it('writes nothing with logs.keep 0, and the run folder is made all the same', async () => {
    const { logDir, runDir } = await nothingToRun({ logs: { keep: 0 } });

    expect(existsSync(logDir)).toBe(false);
    expect(existsSync(join(runDir, 'report.json'))).toBe(true);
  });

  it('a crawl of another site (anonymous) uses the default keep whatever the config says', async () => {
    const { logDir } = await nothingToRun({ logs: { keep: 0 } }, { anonymous: true });

    expect(linesOf(logDir).lines.map((l) => l['event'])).toEqual(['start', 'run', 'warning', 'result', 'end']);
  });
});
