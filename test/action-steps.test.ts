import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadAction, step, evaluateEnv, runScript, parseOutputs, CACHE_SHA, UPLOAD_ARTIFACT_SHA, type Ran } from './action-shared';

describe('steps (scripts executed with bash, no network beyond loopback)', () => {
  let dir: string;
  let bin: string;
  let work: string;
  let runnerTemp: string;
  let outputFile: string;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'smokejumper-action-')));
    bin = join(dir, 'bin');
    work = join(dir, 'work dir');
    runnerTemp = join(dir, 'runner-temp');
    for (const d of [bin, work, runnerTemp]) mkdirSync(d, { recursive: true });
    outputFile = join(dir, 'github-output');
    writeFileSync(outputFile, '');
    // A stand-in for `npx`: records its arguments and the API key it sees, writes a run dir
    // (like createRunDir + the report writer) when FAKE_RUN_ID is set, prints JSON on stdout
    // when FAKE_STDOUT is set, and exits with FAKE_EXIT.
    writeFileSync(
      join(bin, 'npx'),
      [
        '#!/usr/bin/env bash',
        // the install check (`npx --no-install smokejumper --version`) is answered on its own, so FAKE_ARGS keeps the arguments of the real command
        'if [ "${3:-}" = "--version" ]; then',
        '  echo "0.0.0-fake"',
        '  if [ "${FAKE_VERSION_EXIT:-0}" != 0 ]; then echo "npm error npx canceled due to missing packages (fake)" >&2; fi',
        '  exit "${FAKE_VERSION_EXIT:-0}"',
        'fi',
        'printf "%s\\n" "$@" > "$FAKE_ARGS"',
        'printf "%s" "${SMOKEJUMPER_API_KEY-<unset>}" > "$FAKE_KEY"',
        'printf "%s" "${GITHUB_TOKEN-<unset>}" > "$FAKE_TOKEN"',
        'printf "%s" "${SMOKEJUMPER_HEADERS-<unset>}" > "$FAKE_HEADERS"',
        'if [ -n "${FAKE_RUN_ID:-}" ]; then',
        '  runs="${FAKE_RUNS_DIR:-.smokejumper/runs}"',
        '  mkdir -p "$runs/$FAKE_RUN_ID"',
        '  printf "{\\"schemaVersion\\":1}\\n" > "$runs/$FAKE_RUN_ID/report.json"',
        '  printf "%s\\n" "$FAKE_RUN_ID" > "$runs/latest.txt"',
        'fi',
        // a latest.txt of the test's own making (a pointer the CLI would never write), over the one above
        'if [ -n "${FAKE_LATEST:-}" ]; then printf "%s\\n" "$FAKE_LATEST" > "${FAKE_RUNS_DIR:-.smokejumper/runs}/latest.txt"; fi',
        'if [ -n "${FAKE_STDOUT:-}" ]; then printf "{\\"schemaVersion\\":1}\\n"; fi',
        'echo "smokejumper (fake) exit ${FAKE_EXIT:-0}" >&2',
        'exit "${FAKE_EXIT:-0}"',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'npx'), 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
    return {
      PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: dir,
      GITHUB_OUTPUT: outputFile,
      RUNNER_TEMP: runnerTemp,
      FAKE_ARGS: join(dir, 'args'),
      FAKE_KEY: join(dir, 'key'),
      FAKE_TOKEN: join(dir, 'token'),
      FAKE_HEADERS: join(dir, 'headers'),
      ...extra,
    };
  }

  const INPUTS = {
    'base-url': 'http://127.0.0.1:3100',
    'start-command': '',
    'base-ref': 'main',
    mode: '',
    'api-key': '',
    judge: '',
    'github-token': 'ghs_fake',
    headers: '',
    'working-directory': '.',
    'specs-dir': 'smokejumper/specs',
    'runs-dir': '.smokejumper/runs',
    'wait-timeout': '300',
    'upload-traces': 'false',
    'retention-days': '7',
  };

  async function runStepScript(
    id: string,
    opts: { inputs?: Partial<typeof INPUTS>; steps?: Record<string, Record<string, string>>; extraEnv?: Record<string, string> } = {},
  ): Promise<Ran> {
    const { action } = loadAction();
    const s = step(action, id);
    const env = evaluateEnv(s.env, { inputs: { ...INPUTS, ...opts.inputs }, steps: opts.steps ?? {} });
    return runScript(s.run ?? '', { cwd: work, env: baseEnv({ ...env, ...opts.extraEnv }), scriptDir: dir });
  }

  const args = () => readFileSync(join(dir, 'args'), 'utf8').trimEnd().split('\n');

  describe('validate', () => {
    it('accepts mode changed and all, and an empty one, which leaves the scope to ci.scope', async () => {
      expect((await runStepScript('validate', { inputs: { mode: '' } })).code).toBe(0);
      expect((await runStepScript('validate', { inputs: { mode: 'changed' } })).code).toBe(0);
      expect((await runStepScript('validate', { inputs: { mode: 'all' } })).code).toBe(0);
    });

    it('rejects any other mode with exit 2, listing the accepted values', async () => {
      for (const mode of ['bogus', 'Changed', 'all ']) {
        const ran = await runStepScript('validate', { inputs: { mode } });
        expect(ran.code, `mode "${mode}"`).toBe(2);
        expect(ran.stdout).toContain('::error::');
        expect(ran.stdout).toContain('mode must be one of: changed, all');
      }
    });

    it('rejects a judge other than true, false or empty, a bad wait-timeout and a base-url that is not http(s)', async () => {
      const cases: Array<[Partial<typeof INPUTS>, string]> = [
        [{ judge: 'yes' }, 'judge must be one of: true, false'],
        [{ 'wait-timeout': 'soon' }, 'wait-timeout must be a whole number of seconds'],
        [{ 'wait-timeout': '-5' }, 'wait-timeout must be a whole number of seconds'],
        [{ 'base-url': '' }, 'base-url must be an http:// or https:// URL'],
        [{ 'base-url': 'ftp://example.com' }, 'base-url must be an http:// or https:// URL'],
        [{ 'base-url': 'https://example.com/a b' }, 'base-url must not contain spaces or control characters'],
        [{ 'upload-traces': 'yes' }, 'upload-traces must be one of: true, false'],
        [{ 'retention-days': 'week' }, 'retention-days must be a whole number of days from 1 to 90'],
        [{ 'retention-days': '0' }, 'retention-days must be a whole number of days from 1 to 90'],
        [{ 'retention-days': '91' }, 'retention-days must be a whole number of days from 1 to 90'],
        [{ 'retention-days': '' }, 'retention-days must be a whole number of days from 1 to 90'],
      ];
      for (const [inputs, message] of cases) {
        const ran = await runStepScript('validate', { inputs });
        expect(ran.code, JSON.stringify(inputs)).toBe(2);
        expect(ran.stdout, JSON.stringify(inputs)).toContain(message);
      }
    });

    it('accepts retention-days at 1 and 90 and upload-traces true', async () => {
      for (const inputs of [{ 'retention-days': '1' }, { 'retention-days': '90' }, { 'upload-traces': 'true' }]) {
        const ran = await runStepScript('validate', { inputs });
        expect(ran.code, JSON.stringify(inputs)).toBe(0);
      }
    });

    it('accepts no headers, and a block of Name: value lines with blank lines, CRLF endings and a colon inside a value', async () => {
      for (const headers of ['', 'x-vercel-protection-bypass: abc123', 'X-A: 1\r\n\r\nx_b:   two words \n\nX-C: https://h:80/p\n']) {
        const ran = await runStepScript('validate', { inputs: { headers } });
        expect(ran.code, JSON.stringify(headers)).toBe(0);
      }
    });

    it.each([
      ['a line without a colon', 'x-a: 1\nnot a header', 2],
      ['an empty value', 'x-a:   ', 1],
      ['a header name with a space', 'x a: 1', 1],
      ['an empty header name', ': value', 1],
    ])('rejects %s with exit 2, naming the line number and never the text', async (_name, headers, line) => {
      const ran = await runStepScript('validate', { inputs: { headers: `${headers}\nsecret-in-text: ` } });
      expect(ran.code).toBe(2);
      expect(ran.stdout).toContain(`::error::smokejumper: headers line ${line} must be "Name: value"`);
      expect(ran.stdout).not.toContain('not a header');
      expect(ran.stdout).not.toContain('secret-in-text');
    });

    it('never prints a header value, valid or not', async () => {
      const ran = await runStepScript('validate', { inputs: { headers: 'x-bypass: tok-5f1c9e\nbroken line tok-5f1c9e' } });
      expect(ran.code).toBe(2);
      expect(ran.stdout + ran.stderr).not.toContain('tok-5f1c9e');
    });

    it('prints a rejected value on one line, so it cannot start a workflow command', async () => {
      const ran = await runStepScript('validate', { inputs: { mode: 'x\n::warning::injected' } });
      expect(ran.code).toBe(2);
      expect(ran.stdout.split('\n').filter((l) => l.startsWith('::'))).toHaveLength(1);
    });
  });

  describe('run', () => {
    const RUN = ['--no-install', 'smokejumper', 'run', '--ci', '--base-url', 'http://127.0.0.1:3100', '--json'];

    it('runs `run --ci`, so the ci block of the config decides, and records the exit code without failing', async () => {
      const ran = await runStepScript('run', {
        inputs: { 'api-key': 'sk-test' },
        extraEnv: { GITHUB_BASE_REF: 'main', FAKE_EXIT: '1', FAKE_RUN_ID: '20261203-150000-ab12', FAKE_STDOUT: '1' },
      });
      expect(ran.code).toBe(0);
      // the base of the pull request is what run --ci takes by itself: no --base, --scope, --ai or --no-judge
      expect(args()).toEqual(RUN);
      expect(ran.stdout).not.toContain('::warning::');
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('sk-test');
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '1',
        'run-id': '20261203-150000-ab12',
        'artifact-name': 'smokejumper-20261203-150000-ab12',
        report: join(work, '.smokejumper/runs/20261203-150000-ab12/report.json'),
      });
    });

    it('the action accepts a run id that carries a computer name', async () => {
      const id = '20261219-221500-runner-7-a1b2';
      const ran = await runStepScript('run', { extraEnv: { FAKE_RUN_ID: id } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '0',
        'run-id': id,
        'artifact-name': `smokejumper-${id}`,
        report: join(work, `.smokejumper/runs/${id}/report.json`),
      });
    });

    it('finds a named run, whose latest.txt holds <name>/<id>, and names an artifact without a slash', async () => {
      const ref = 'pr-42/20261213-101500-a1b2';
      const ran = await runStepScript('run', { extraEnv: { FAKE_RUN_ID: ref } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '0',
        'run-id': ref,
        'artifact-name': 'smokejumper-pr-42-20261213-101500-a1b2',
        report: join(work, `.smokejumper/runs/${ref}/report.json`),
      });
    });

    it.each([
      ['a path out of the group', 'pr-42/../x'],
      ['three segments', 'pr-42/20261213-101500-a1b2/x'],
      ['an absolute path', '/etc'],
      ['a trailing slash', 'pr-42/'],
      ['a leading slash on the id', '/20261213-101500-a1b2'],
      ['a dot group', './x'],
      ['a space', 'pr 42/x'],
    ])('records no run id for a latest.txt that holds %s, however a report sits there', async (_what, latest) => {
      // a report where each hostile pointer would lead, so only the pointer check stands between it and an output
      for (const d of ['x', 'pr-42/x', 'pr-42/20261213-101500-a1b2']) {
        mkdirSync(join(work, '.smokejumper/runs', d), { recursive: true });
        writeFileSync(join(work, '.smokejumper/runs', d, 'report.json'), '{}\n');
      }
      const ran = await runStepScript('run', { extraEnv: { FAKE_LATEST: latest, FAKE_RUNS_DIR: '.smokejumper/runs' } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({ 'exit-code': '0' });
    });

    it('finds the run in the runs-dir input, not in a hardcoded folder', async () => {
      const ran = await runStepScript('run', {
        inputs: { 'runs-dir': 'out/runs' },
        extraEnv: { FAKE_RUN_ID: '20261204-100000-cd34', FAKE_RUNS_DIR: 'out/runs' },
      });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '0',
        'run-id': '20261204-100000-cd34',
        'artifact-name': 'smokejumper-20261204-100000-cd34',
        report: join(work, 'out/runs/20261204-100000-cd34/report.json'),
      });
    });

    it.each([
      [{ mode: 'all' }, ['--scope', 'all']],
      [{ mode: 'changed' }, ['--scope', 'changed']],
      [{ judge: 'true' }, ['--ai', 'on']],
      [{ judge: 'false' }, ['--no-judge']],
    ])('passes the flag that wins over the ci block for %o', async (inputs, flags) => {
      await runStepScript('run', { inputs, extraEnv: { GITHUB_BASE_REF: 'main', FAKE_RUN_ID: 'r1' } });
      expect(args()).toEqual([...RUN, ...flags]);
    });

    it('sets no key when api-key is empty', async () => {
      const ran = await runStepScript('run', { inputs: { mode: 'all', judge: 'true' }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('<unset>');
      expect(parseOutputs(outputFile)['exit-code']).toBe('0');
    });

    it('keeps a SMOKEJUMPER_API_KEY from the job env when api-key is empty', async () => {
      await runStepScript('run', { extraEnv: { SMOKEJUMPER_API_KEY: 'from-job-env', FAKE_RUN_ID: 'r1' } });
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('from-job-env');
    });

    it('warns when there is no base to compare with, and passes none', async () => {
      const ran = await runStepScript('run', { inputs: { 'base-ref': '' }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(args()).toEqual(RUN);
      expect(ran.stdout).toContain('::warning::smokejumper: base-ref is empty');
    });

    it('does not warn about the base when mode is all', async () => {
      const ran = await runStepScript('run', { inputs: { 'base-ref': '', mode: 'all' }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.stdout).not.toContain('::warning::');
    });

    it('hands the headers input to smokejumper in SMOKEJUMPER_HEADERS, never as an argument', async () => {
      const headers = 'x-vercel-protection-bypass: tok-5f1c9e\r\nx-other: 2';
      const ran = await runStepScript('run', { inputs: { headers }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(readFileSync(join(dir, 'headers'), 'utf8')).toBe(headers);
      expect(args().join('\n')).not.toContain('tok-5f1c9e');
      expect(ran.stdout + ran.stderr).not.toContain('tok-5f1c9e');
    });

    it('sets no SMOKEJUMPER_HEADERS when headers is empty, and keeps one from the job env', async () => {
      await runStepScript('run', { extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(readFileSync(join(dir, 'headers'), 'utf8')).toBe('<unset>');
      await runStepScript('run', { extraEnv: { SMOKEJUMPER_HEADERS: 'x-from-job: 1', FAKE_RUN_ID: 'r1' } });
      expect(readFileSync(join(dir, 'headers'), 'utf8')).toBe('x-from-job: 1');
    });

    it.each([
      ['a branch name gets origin/', 'main', 'origin/main'],
      ['a branch with a slash gets origin/', 'release/1.0', 'origin/release/1.0'],
      ['a ref that already starts with origin/ is used as given', 'origin/main', 'origin/main'],
      ['a full 40-digit commit SHA is used as given', '0123456789abcdef0123456789abcdef01234567', '0123456789abcdef0123456789abcdef01234567'],
      ['a full 64-digit SHA-256 commit id is used as given', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'],
      // short hex words stay branch names: a branch may be called deadbeef
      ['a short hex word is a branch name', 'deadbeef', 'origin/deadbeef'],
      ['a 40-digit hex word with an uppercase letter is a branch name', '0123456789ABCDEF0123456789abcdef01234567', 'origin/0123456789ABCDEF0123456789abcdef01234567'],
      ['a 41-digit hex word is a branch name', '0123456789abcdef0123456789abcdef012345670', 'origin/0123456789abcdef0123456789abcdef012345670'],
    ])('passes the --base ref the diff is taken against: %s', async (_name, baseRef, expected) => {
      const ran = await runStepScript('run', { inputs: { 'base-ref': baseRef }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(args()).toEqual([...RUN, '--base', expected]);
    });

    it('passes a hostile base-ref as one argument, never as shell code', async () => {
      const hostile = 'x"; touch pwned; echo "$(touch pwned2)';
      await runStepScript('run', { inputs: { 'base-ref': hostile }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(args()).toContain(`origin/${hostile}`);
      expect(() => readFileSync(join(work, 'pwned'))).toThrow();
      expect(() => readFileSync(join(work, 'pwned2'))).toThrow();
    });

    it('records exit 2 with an error naming the missing install, and runs nothing, when smokejumper is not installed (final review C1)', async () => {
      const ran = await runStepScript('run', { extraEnv: { FAKE_VERSION_EXIT: '1', FAKE_RUN_ID: 'r1', FAKE_EXIT: '1' } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({ 'exit-code': '2' });
      const errors = ran.stdout.split('\n').filter((l) => l.startsWith('::error::'));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/smokejumper is not installed/);
      expect(errors[0]).toContain('npm i -D smokejumper');
      expect(errors[0]).not.toMatch(/gating findings/);
      expect(existsSync(join(dir, 'args'))).toBe(false);
      expect(existsSync(join(work, '.smokejumper'))).toBe(false);
    });

    it('does not run the install check as the real command, and passes it when the CLI answers', async () => {
      const ran = await runStepScript('run', { extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(ran.stdout).not.toContain('::error::');
      expect(args()).toContain('run');
      expect(parseOutputs(outputFile)['exit-code']).toBe('0');
    });

    it('records exit 2 and no report when smokejumper fails before it writes one', async () => {
      const ran = await runStepScript('run', { extraEnv: { FAKE_EXIT: '2' } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({ 'exit-code': '2' });
    });

    it('ignores a run directory left from an earlier run', async () => {
      const stale = join(work, '.smokejumper/runs/old-run');
      mkdirSync(stale, { recursive: true });
      writeFileSync(join(stale, 'report.json'), '{}\n');
      writeFileSync(join(work, '.smokejumper/runs/latest.txt'), 'old-run\n');
      await runStepScript('run', { extraEnv: { FAKE_EXIT: '2' } });
      expect(parseOutputs(outputFile)).toEqual({ 'exit-code': '2' });
    });

    it('falls back to the --json output when the run directory is elsewhere (a custom runsDir)', async () => {
      await runStepScript('run', { extraEnv: { FAKE_STDOUT: '1' } });
      const outputs = parseOutputs(outputFile);
      expect(outputs).toEqual({ 'exit-code': '0', report: join(runnerTemp, 'smokejumper-report.json') });
      expect(readFileSync(outputs.report as string, 'utf8')).toBe('{"schemaVersion":1}\n');
    });

    it('tells the cache save step whether a cache directory exists', async () => {
      mkdirSync(join(work, '.smokejumper/cache'), { recursive: true });
      await runStepScript('run', { extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(parseOutputs(outputFile)['cache-dir']).toBe('present');
    });
  });

  describe('start and stop (the start-command input)', () => {
    // A server that lives in a child of the start shell (the command has two parts, so bash cannot exec it away)
    // and logs one line, like `npm start`, whose node process is a child of npm.
    const SERVER = [
      "const http = require('node:http');",
      "const server = http.createServer((_req, res) => res.end('up'));",
      "server.listen(0, '127.0.0.1', () => {",
      "  require('node:fs').writeFileSync('port.txt', String(server.address().port));",
      "  console.log('listening on ' + server.address().port);",
      '});',
    ].join('\n');
    const COMMAND = '"$NODE" server.js; echo app-exited';

    /** True when a connection to the port is accepted, false when it is refused. */
    const reachable = (port: number): Promise<boolean> =>
      new Promise((resolve) => {
        const socket = connect(port, '127.0.0.1');
        socket.once('connect', () => (socket.destroy(), resolve(true)));
        socket.once('error', () => resolve(false));
      });

    /** True while a process with this id exists (signal 0 only checks). */
    const isRunning = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    /** Polls until `done` holds, at most `attempts` times (every 50 ms): the app and its shutdown are asynchronous. */
    async function until(done: () => boolean | Promise<boolean>, what: string, attempts = 200): Promise<void> {
      for (let i = 0; i < attempts; i++) {
        if (await done()) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`timed out waiting for ${what}`);
    }

    const portFile = () => join(work, 'port.txt');
    const startApp = () =>
      runStepScript('start', { inputs: { 'start-command': COMMAND }, extraEnv: { NODE: process.execPath } });

    let started: Record<string, string> | undefined;
    afterEach(async () => {
      // never leave a server behind when a test failed half way
      const pid = started?.pid;
      started = undefined;
      if (pid !== undefined) await runStepScript('stop', { steps: { start: { pid } } });
    });

    it('starts the command in the background, returns at once, and reports its process id and log file', async () => {
      writeFileSync(join(work, 'server.js'), SERVER);
      const ran = await startApp();
      expect(ran.code).toBe(0);
      started = parseOutputs(outputFile);
      expect(Object.keys(started).sort()).toEqual(['log', 'pid']);
      expect(started.pid).toMatch(/^\d+$/);
      expect(started.log).toBe(join(runnerTemp, 'smokejumper-app.log'));
      await until(() => existsSync(portFile()), 'the app to listen');
      const port = Number(readFileSync(portFile(), 'utf8'));
      expect(await reachable(port)).toBe(true);
      await until(() => readFileSync(started?.log as string, 'utf8').includes(`listening on ${port}`), 'the app log line');
      // nothing of the app's output reaches the step's own stdout, so the runner's log stays quiet
      expect(ran.stdout + ran.stderr).not.toContain('listening');
    });

    it('stops the command and its child processes, so the port is free after the stop step', async () => {
      writeFileSync(join(work, 'server.js'), SERVER);
      await startApp();
      started = parseOutputs(outputFile);
      await until(() => existsSync(portFile()), 'the app to listen');
      const port = Number(readFileSync(portFile(), 'utf8'));
      expect(await reachable(port)).toBe(true);
      const stopped = await runStepScript('stop', { steps: { start: { pid: started.pid as string } } });
      expect(stopped.code).toBe(0);
      await until(async () => !(await reachable(port)), 'the port to close');
      await until(() => !isRunning(Number(started?.pid)), 'the start shell to end');
      // `echo app-exited` never ran: the start shell was stopped with the server, not left to finish after it
      expect(readFileSync(started.log as string, 'utf8')).not.toContain('app-exited');
    });

    it('does nothing for an empty start-command and records no process id', async () => {
      for (const command of ['', '   ']) {
        const ran = await runStepScript('start', { inputs: { 'start-command': command } });
        expect(ran.code).toBe(0);
        expect(parseOutputs(outputFile)).toEqual({});
      }
    });

    it('stop does nothing without a process id and ignores one that is not a number or no longer runs', async () => {
      for (const pid of ['', 'abc', '1; touch pwned', '999999']) {
        const ran = await runStepScript('stop', { steps: { start: { pid } } });
        expect(ran.code, `pid "${pid}"`).toBe(0);
      }
      expect(() => readFileSync(join(work, 'pwned'))).toThrow();
    });

    it('prints the start log from the wait step when the app never answers, so a crashed start is visible', async () => {
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const closedPort = (closed.address() as AddressInfo).port;
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      const log = join(runnerTemp, 'app.log');
      writeFileSync(log, 'Error: boot failed: missing DATABASE_URL\n');
      const ran = await runStepScript('wait', {
        inputs: { 'base-url': `http://127.0.0.1:${closedPort}/`, 'wait-timeout': '0' },
        steps: { start: { pid: '4242', log } },
      });
      expect(ran.code).toBe(2);
      expect(ran.stdout).toContain('did not answer 2xx or 3xx within 0 s (last status: no answer)');
      expect(ran.stdout).toContain('boot failed: missing DATABASE_URL');
    });

    it('prints no app log from the wait step when no start-command was used', async () => {
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const closedPort = (closed.address() as AddressInfo).port;
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      const ran = await runStepScript('wait', { inputs: { 'base-url': `http://127.0.0.1:${closedPort}/`, 'wait-timeout': '0' } });
      expect(ran.code).toBe(2);
      expect(ran.stdout).not.toContain('app log');
    });
  });

  describe('wait', () => {
    let server: Server;
    let port: number;
    let status = 200;

    beforeAll(async () => {
      server = createServer((_req, res) => {
        res.statusCode = status;
        if (status >= 300 && status < 400) res.setHeader('location', '/elsewhere');
        res.end('ok');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as AddressInfo).port;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('returns once base-url answers 2xx or 3xx', async () => {
      for (const code of [200, 204, 302]) {
        status = code;
        const ran = await runStepScript('wait', { inputs: { 'base-url': `http://127.0.0.1:${port}/` } });
        expect(ran.code, `status ${code}`).toBe(0);
        expect(ran.stdout).toContain(`answered ${code}`);
      }
    });

    it('fails with exit 2 and the last status when base-url keeps answering 5xx', async () => {
      status = 503;
      const ran = await runStepScript('wait', { inputs: { 'base-url': `http://127.0.0.1:${port}/`, 'wait-timeout': '0' } });
      expect(ran.code).toBe(2);
      expect(ran.stdout).toContain('::error::');
      expect(ran.stdout).toContain('did not answer 2xx or 3xx within 0 s (last status: 503)');
    });

    describe('a protected preview (the headers input)', () => {
      let guarded: Server;
      let guardedPort: number;
      const seen: Array<Record<string, string | string[] | undefined>> = [];

      beforeAll(async () => {
        guarded = createServer((req, res) => {
          seen.push(req.headers);
          res.statusCode = req.headers['x-bypass'] === 'tok-5f1c9e' && req.headers['x-second'] === 'two words' ? 200 : 401;
          res.end('ok');
        });
        await new Promise<void>((resolve) => guarded.listen(0, '127.0.0.1', resolve));
        guardedPort = (guarded.address() as AddressInfo).port;
      });
      afterAll(async () => {
        await new Promise<void>((resolve) => guarded.close(() => resolve()));
      });

      const wait = (headers: string, extraEnv: Record<string, string> = {}) =>
        runStepScript('wait', { inputs: { 'base-url': `http://127.0.0.1:${guardedPort}/`, 'wait-timeout': '0', headers }, extraEnv });

      it('sends every header line to the preview, so a 401 without them becomes a 200 with them', async () => {
        const without = await wait('');
        expect(without.code).toBe(2);
        expect(without.stdout).toContain('(last status: 401)');
        seen.length = 0;
        const ran = await wait('X-Bypass: tok-5f1c9e\r\n\r\nX-Second:   two words  \n');
        expect(ran.code).toBe(0);
        expect(ran.stdout).toContain('answered 200');
        expect(seen.at(-1)?.['x-bypass']).toBe('tok-5f1c9e');
        expect(seen.at(-1)?.['x-second']).toBe('two words');
      });

      it('keeps the header values out of the log and the process arguments, and removes its temporary file', async () => {
        const tmp = join(dir, 'tmp');
        mkdirSync(tmp);
        const ran = await wait('X-Bypass: tok-5f1c9e\nX-Second: two words', { TMPDIR: tmp });
        expect(ran.code).toBe(0);
        expect(ran.stdout + ran.stderr).not.toContain('tok-5f1c9e');
        expect(readdirSync(tmp)).toEqual([]);
        const script = loadAction().action.runs.steps.find((s) => s.id === 'wait')?.run ?? '';
        expect(script).not.toMatch(/--header\s+"\$/); // never a header value on the curl command line
        expect(script).toContain('--header "@$header_file"');
      });
    });

    it('fails with exit 2 when nothing listens at base-url', async () => {
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const closedPort = (closed.address() as AddressInfo).port;
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      const ran = await runStepScript('wait', { inputs: { 'base-url': `http://127.0.0.1:${closedPort}/`, 'wait-timeout': '0' } });
      expect(ran.code).toBe(2);
      expect(ran.stdout).toContain('(last status: no answer)');
    });
  });

  describe('cache, upload and comment', () => {
    it('restores and saves .smokejumper/cache under a key from the specs (and any committed cache)', () => {
      const { action } = loadAction();
      const restore = step(action, 'cache');
      expect(restore.uses).toBe(`actions/cache/restore@${CACHE_SHA}`);
      expect(restore.with?.path).toBe('${{ inputs.working-directory }}/.smokejumper/cache');
      expect(restore.with?.key).toBe(
        "smokejumper-${{ runner.os }}-${{ hashFiles(format('{0}/{1}/**', inputs.working-directory, inputs.specs-dir), format('{0}/.smokejumper/cache/**', inputs.working-directory)) }}",
      );
      const save = step(action, 'cache-save');
      expect(save.uses).toBe(`actions/cache/save@${CACHE_SHA}`);
      expect(save.with?.path).toBe(restore.with?.path);
      expect(save.with?.key).toBe('${{ steps.cache.outputs.cache-primary-key }}');
      expect(save.if).toBe(
        "always() && steps.run.outputs.cache-dir == 'present' && steps.cache.outputs.cache-hit != 'true'",
      );
    });

    it('uploads only this run directory, even when an earlier step failed, and never the whole runs directory', () => {
      const { action } = loadAction();
      const upload = step(action, 'upload');
      expect(upload.uses).toBe(`actions/upload-artifact@${UPLOAD_ARTIFACT_SHA}`);
      // no run-id means this run wrote nothing: uploading `<runs-dir>//` would send every earlier run
      expect(upload.if).toBe("always() && steps.run.outputs.run-id != ''");
      const lines = String(upload.with?.path).split('\n').filter((l) => l.trim() !== '');
      expect(lines[0]).toBe('${{ inputs.working-directory }}/${{ inputs.runs-dir }}/${{ steps.run.outputs.run-id }}/');
      expect(String(upload.with?.['include-hidden-files'])).toBe('true');
      // the artifact name has no `/`, which a named run's id (`<name>/<id>`) has
      expect(upload.with?.name).toBe('${{ steps.run.outputs.artifact-name }}');
      expect(upload.with?.['retention-days']).toBe('${{ inputs.retention-days }}');
    });

    it('leaves the traces out of the upload unless upload-traces is true', () => {
      const { action } = loadAction();
      const lines = String(step(action, 'upload').with?.path).split('\n').filter((l) => l.trim() !== '');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toBe(
        "${{ inputs.upload-traces != 'true' && format('!{0}/{1}/{2}/traces/**', inputs.working-directory, inputs.runs-dir, steps.run.outputs.run-id) || '' }}",
      );
    });

    it('every smokejumper command in a script runs with npx --no-install, so it never downloads a package by that name', () => {
      const { action } = loadAction();
      const scripts = action.runs.steps.map((s) => s.run ?? '').join('\n');
      expect(scripts).not.toMatch(/npx\s+smokejumper/);
      // the install check, the run and the comment
      expect(scripts.match(/npx --no-install smokejumper/g)).toHaveLength(3);
    });

    it('puts summary.md of the run on the page of the job, on every event, so a pull request from a fork has a readable result', async () => {
      const { action } = loadAction();
      const summary = step(action, 'summary');
      expect(summary.if).toBe("always() && steps.run.outputs.report != ''");
      const page = join(dir, 'job-summary');
      const ran = async (report: string) => {
        writeFileSync(page, 'before\n');
        const env = { ...baseEnv({ GITHUB_STEP_SUMMARY: page }), ...evaluateEnv(summary.env, { steps: { run: { report } } }) };
        const r = await runScript(summary.run ?? '', { cwd: work, env, scriptDir: dir });
        return [r.code, readFileSync(page, 'utf8')];
      };

      writeFileSync(join(work, 'summary.md'), '## smokejumper: PASS\n');
      expect(await ran(join(work, 'report.json'))).toEqual([0, 'before\n## smokejumper: PASS\n']);
      // a report that --json printed has no folder of a run beside it
      expect(await ran(join(runnerTemp, 'smokejumper-report.json'))).toEqual([0, 'before\n']);
    });

    it('comments on pull requests only, with the token from github-token, without failing the job, and not at all with an empty token', async () => {
      const { action } = loadAction();
      const comment = step(action, 'comment');
      expect(comment.if).toBe("always() && github.event_name == 'pull_request' && inputs.github-token != '' && steps.run.outputs.report != ''");
      expect(comment['continue-on-error']).toBe(true);
      expect(comment.env).toEqual({ GITHUB_TOKEN: '${{ inputs.github-token }}', SJ_REPORT: '${{ steps.run.outputs.report }}' });
      const report = join(work, '.smokejumper/runs/r1/report.json');
      const ran = await runStepScript('comment', { steps: { run: { report } } });
      expect(ran.code).toBe(0);
      expect(args()).toEqual(['--no-install', 'smokejumper', 'comment', '--report', report]);
      expect(readFileSync(join(dir, 'token'), 'utf8')).toBe('ghs_fake');
    });
  });

  describe('exit', () => {
    it('runs whenever smokejumper ran and exits with its saved code', async () => {
      const { action } = loadAction();
      const exit = step(action, 'exit');
      expect(exit.if).toBe("always() && steps.run.outputs.exit-code != ''");
      expect(exit.env).toEqual({ SJ_EXIT_CODE: '${{ steps.run.outputs.exit-code }}' });
      for (const code of ['0', '1', '2', '3']) {
        const ran = await runStepScript('exit', { steps: { run: { 'exit-code': code } } });
        expect(ran.code, `saved code ${code}`).toBe(Number(code));
      }
    });

    it('exits 2 when no usable code was saved', async () => {
      for (const code of ['', 'x', '1; touch pwned']) {
        const ran = await runStepScript('exit', { steps: { run: { 'exit-code': code } } });
        expect(ran.code, `saved code "${code}"`).toBe(2);
      }
      expect(() => readFileSync(join(work, 'pwned'))).toThrow();
    });
  });
});
