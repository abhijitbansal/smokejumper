import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadAction, step, evaluateEnv, runScript, parseOutputs, CACHE_SHA, UPLOAD_ARTIFACT_SHA, type Ran } from './action-shared';

describe('steps (scripts executed with bash, no network)', () => {
  let dir: string;
  let bin: string;
  let cli: string;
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
    // A stand-in for the CLI that the step `cli` found: it records its arguments and the secrets it sees, writes the outputs that
    // `smokejumper ci` writes (FAKE_OUTPUTS, or those of a run named FAKE_RUN_ID), and exits with FAKE_EXIT.
    cli = join(bin, 'smokejumper');
    writeFileSync(
      cli,
      [
        '#!/usr/bin/env bash',
        'if [ "$1 ${2:-}" = "ci --print" ]; then',
        '  if [ -n "${FAKE_PRINT_EXIT:-}" ]; then echo "error: the config is broken (fake)" >&2; exit "$FAKE_PRINT_EXIT"; fi',
        '  printf "specs-path=%s\\ncache-path=%s\\nruns-path=%s\\n" "${FAKE_SPECS_PATH:-smokejumper/specs}" ".smokejumper/cache" "${FAKE_RUNS_DIR:-.smokejumper/runs}" >> "$GITHUB_OUTPUT"',
        '  exit 0',
        'fi',
        'printf "%s\\n" "$@" > "$FAKE_ARGS"',
        'printf "%s" "${SMOKEJUMPER_API_KEY-<unset>}" > "$FAKE_KEY"',
        'printf "%s" "${GITHUB_TOKEN-<unset>}" > "$FAKE_TOKEN"',
        'printf "%s" "${SMOKEJUMPER_HEADERS-<unset>}" > "$FAKE_HEADERS"',
        'if [ -n "${FAKE_RUN_ID:-}" ]; then',
        '  runs="${FAKE_RUNS_DIR:-.smokejumper/runs}"',
        '  printf "exit-code=%s\\nverdict=%s\\nrun-id=%s\\nreport=%s\\nrun-path=%s\\nartifact-name=%s\\n" "${FAKE_EXIT:-0}" "${FAKE_EXIT:-0}" "$FAKE_RUN_ID" "$PWD/$runs/$FAKE_RUN_ID/report.json" "$runs/$FAKE_RUN_ID" "smokejumper-${FAKE_RUN_ID//\\//-}" >> "$GITHUB_OUTPUT"',
        'fi',
        // a pointer of the runs folder that this run did not write
        'if [ -n "${FAKE_LATEST:-}" ]; then printf "%s\\n" "$FAKE_LATEST" > "${FAKE_RUNS_DIR:-.smokejumper/runs}/latest.txt"; fi',
        'echo "smokejumper (fake) exit ${FAKE_EXIT:-0}" >&2',
        'exit "${FAKE_EXIT:-0}"',
        '',
      ].join('\n'),
    );
    chmodSync(cli, 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
    return {
      PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: dir,
      GITHUB_OUTPUT: outputFile,
      GITHUB_WORKSPACE: work,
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
    'specs-dir': '',
    'runs-dir': '',
    'wait-timeout': '',
    'upload-traces': 'false',
    'retention-days': '7',
  };

  async function runStepScript(
    id: string,
    opts: { cwd?: string; inputs?: Partial<typeof INPUTS>; steps?: Record<string, Record<string, string>>; extraEnv?: Record<string, string> } = {},
  ): Promise<Ran> {
    const { action } = loadAction();
    const s = step(action, id);
    const env = evaluateEnv(s.env, { inputs: { ...INPUTS, ...opts.inputs }, steps: opts.steps ?? {} });
    return runScript(s.run ?? '', { cwd: opts.cwd ?? work, env: baseEnv({ ...env, ...opts.extraEnv }), scriptDir: dir });
  }

  /** The steps `plan` and `run`, as the runner does them: each has an output file of its own, and a failed plan ends the job. */
  async function runCi(_id: 'run', opts: Parameters<typeof runStepScript>[1] = {}): Promise<Ran> {
    const planOutput = join(dir, 'plan-output');
    writeFileSync(planOutput, '');
    const steps = { cli: { bin: cli } };
    const plan = await runStepScript('plan', { ...opts, steps, extraEnv: { ...opts.extraEnv, GITHUB_OUTPUT: planOutput } });
    if (plan.code !== 0) return plan;
    const run = await runStepScript('run', { ...opts, steps: { ...steps, plan: parseOutputs(planOutput) } });
    return { code: run.code, stdout: plan.stdout + run.stdout, stderr: plan.stderr + run.stderr };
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

    it('accepts no input at all: the config says what the job does', async () => {
      expect((await runStepScript('validate', { inputs: { 'base-url': '', 'wait-timeout': '' } })).code).toBe(0);
    });

    it('rejects a judge other than true, false or empty, a bad wait-timeout and a base-url that is not http(s)', async () => {
      const cases: Array<[Partial<typeof INPUTS>, string]> = [
        [{ judge: 'yes' }, 'judge must be one of: true, false'],
        [{ 'wait-timeout': 'soon' }, 'wait-timeout must be a whole number of seconds'],
        [{ 'wait-timeout': '-5' }, 'wait-timeout must be a whole number of seconds'],
        [{ 'wait-timeout': '0' }, 'wait-timeout must be a whole number of seconds from 1 to 3600'],
        [{ 'wait-timeout': '3601' }, 'wait-timeout must be a whole number of seconds from 1 to 3600'],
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

    it('accepts wait-timeout at 1 and 3600, retention-days at 1 and 90 and upload-traces true', async () => {
      for (const inputs of [{ 'wait-timeout': '1' }, { 'wait-timeout': '3600' }, { 'retention-days': '1' }, { 'retention-days': '90' }, { 'upload-traces': 'true' }]) {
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
    const RUN = ['ci', '--base-url', 'http://127.0.0.1:3100'];

    it('runs `ci`, so the ci block of the config decides, and records the exit code without failing', async () => {
      const ran = await runCi('run', {
        inputs: { 'api-key': 'sk-test' },
        extraEnv: { GITHUB_BASE_REF: 'main', FAKE_EXIT: '1', FAKE_RUN_ID: '20261203-150000-ab12' },
      });
      expect(ran.code).toBe(0);
      // the base of the pull request is what ci takes by itself: no --base, --scope, --ai or --no-judge
      expect(args()).toEqual(RUN);
      expect(ran.stdout).not.toContain('::warning::');
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('sk-test');
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '1',
        verdict: '1',
        'run-id': '20261203-150000-ab12',
        'run-path': `.smokejumper/runs/20261203-150000-ab12`,
        'artifact-name': 'smokejumper-20261203-150000-ab12',
        report: join(work, `.smokejumper/runs/20261203-150000-ab12/report.json`),
      });
    });

    it('the action accepts a run id that carries a computer name', async () => {
      const id = '20261219-221500-runner-7-a1b2';
      const ran = await runCi('run', { extraEnv: { FAKE_RUN_ID: id } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '0',
        verdict: '0',
        'run-id': id,
        'run-path': `.smokejumper/runs/${id}`,
        'artifact-name': `smokejumper-${id}`,
        report: join(work, `.smokejumper/runs/${id}/report.json`),
      });
    });

    it('hands on a named run, <name>/<id>, with an artifact name without a slash', async () => {
      const ref = 'pr-42/20261213-101500-a1b2';
      const ran = await runCi('run', { extraEnv: { FAKE_RUN_ID: ref } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '0',
        verdict: '0',
        'run-id': ref,
        'run-path': `.smokejumper/runs/${ref}`,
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
      const ran = await runCi('run', { extraEnv: { FAKE_LATEST: latest, FAKE_RUNS_DIR: '.smokejumper/runs' } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({ 'exit-code': '0' });
    });

    it('finds the run in the runs folder of the config, not in a hardcoded one', async () => {
      const ran = await runCi('run', {
        extraEnv: { FAKE_RUN_ID: '20261204-100000-cd34', FAKE_RUNS_DIR: 'out/runs' },
      });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '0',
        verdict: '0',
        'run-id': '20261204-100000-cd34',
        'run-path': `out/runs/20261204-100000-cd34`,
        'artifact-name': 'smokejumper-20261204-100000-cd34',
        report: join(work, `out/runs/20261204-100000-cd34/report.json`),
      });
    });

    it.each([
      [{ mode: 'all' }, ['--scope', 'all']],
      [{ mode: 'changed' }, ['--scope', 'changed']],
      [{ judge: 'true' }, ['--ai', 'on']],
      [{ judge: 'false' }, ['--no-judge']],
    ])('passes the flag that wins over the ci block for %o', async (inputs, flags) => {
      await runCi('run', { inputs, extraEnv: { GITHUB_BASE_REF: 'main', FAKE_RUN_ID: 'r1' } });
      expect(args()).toEqual([...RUN, ...flags]);
    });

    it('sets no key when api-key is empty', async () => {
      const ran = await runCi('run', { inputs: { mode: 'all', judge: 'true' }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('<unset>');
      expect(parseOutputs(outputFile)['exit-code']).toBe('0');
    });

    it('keeps a SMOKEJUMPER_API_KEY from the job env when api-key is empty', async () => {
      await runCi('run', { extraEnv: { SMOKEJUMPER_API_KEY: 'from-job-env', FAKE_RUN_ID: 'r1' } });
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('from-job-env');
    });

    // the CLI says itself what no base means, and only where it matters
    it('passes no base when there is none to compare with', async () => {
      const ran = await runCi('run', { inputs: { 'base-ref': '' }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(args()).toEqual(RUN);
      expect(ran.stdout).not.toContain('::warning::');
    });

    it('does not warn about the base when mode is all', async () => {
      const ran = await runCi('run', { inputs: { 'base-ref': '', mode: 'all' }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.stdout).not.toContain('::warning::');
    });

    it('hands the headers input to smokejumper in SMOKEJUMPER_HEADERS, never as an argument', async () => {
      const headers = 'x-vercel-protection-bypass: tok-5f1c9e\r\nx-other: 2';
      const ran = await runCi('run', { inputs: { headers }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(readFileSync(join(dir, 'headers'), 'utf8')).toBe(headers);
      expect(args().join('\n')).not.toContain('tok-5f1c9e');
      expect(ran.stdout + ran.stderr).not.toContain('tok-5f1c9e');
    });

    it('sets no SMOKEJUMPER_HEADERS when headers is empty, and keeps one from the job env', async () => {
      await runCi('run', { extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(readFileSync(join(dir, 'headers'), 'utf8')).toBe('<unset>');
      await runCi('run', { extraEnv: { SMOKEJUMPER_HEADERS: 'x-from-job: 1', FAKE_RUN_ID: 'r1' } });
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
      const ran = await runCi('run', { inputs: { 'base-ref': baseRef }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(args()).toEqual([...RUN, '--base', expected]);
    });

    it('passes a hostile base-ref as one argument, never as shell code', async () => {
      const hostile = 'x"; touch pwned; echo "$(touch pwned2)';
      await runCi('run', { inputs: { 'base-ref': hostile }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(args()).toContain(`origin/${hostile}`);
      expect(() => readFileSync(join(work, 'pwned'))).toThrow();
      expect(() => readFileSync(join(work, 'pwned2'))).toThrow();
    });

    it('records exit 2 and no report when smokejumper fails before it writes one', async () => {
      const ran = await runCi('run', { extraEnv: { FAKE_EXIT: '2' } });
      expect(ran.code).toBe(0);
      expect(parseOutputs(outputFile)).toEqual({ 'exit-code': '2' });
    });

    it('ignores a run directory left from an earlier run', async () => {
      const stale = join(work, '.smokejumper/runs/old-run');
      mkdirSync(stale, { recursive: true });
      writeFileSync(join(stale, 'report.json'), '{}\n');
      writeFileSync(join(work, '.smokejumper/runs/latest.txt'), 'old-run\n');
      await runCi('run', { extraEnv: { FAKE_EXIT: '2' } });
      expect(parseOutputs(outputFile)).toEqual({ 'exit-code': '2' });
    });

    it.each([
      ['start-command', '--start', 'npm start'],
      ['wait-timeout', '--wait', '600'],
    ])('passes %s as %s, and nothing when it is empty', async (input, flag, value) => {
      await runCi('run', { inputs: { [input]: value }, extraEnv: { GITHUB_BASE_REF: 'main' } });
      expect(args()).toEqual([...RUN, flag, value]);
      await runCi('run', { inputs: { [input]: '' }, extraEnv: { GITHUB_BASE_REF: 'main' } });
      expect(args()).toEqual(RUN);
    });

    it('passes no argument at all when no input is set', async () => {
      await runCi('run', { inputs: { 'base-url': '', 'start-command': '  ' }, extraEnv: { GITHUB_BASE_REF: 'main' } });
      expect(args()).toEqual(['ci']);
    });

    it('passes a hostile start-command of several lines as one argument, never as code of the step', async () => {
      const hostile = 'x"; touch pwned; echo "$(touch pwned2)\nsecond line';
      await runCi('run', { inputs: { 'start-command': hostile }, extraEnv: { GITHUB_BASE_REF: 'main' } });
      expect(args()).toEqual([...RUN, '--start', ...hostile.split('\n')]);
      expect(() => readFileSync(join(work, 'pwned'))).toThrow();
      expect(() => readFileSync(join(work, 'pwned2'))).toThrow();
    });

    it('ends before anything is installed when the settings cannot be used', async () => {
      const ran = await runCi('run', { extraEnv: { FAKE_PRINT_EXIT: '2' } });
      expect(ran.code).toBe(2);
      expect(ran.stderr).toContain('the config is broken (fake)');
      expect(ran.stdout).toContain('::error::smokejumper: the settings of this job cannot be used');
      expect(() => args()).toThrow();
    });

    it.each([
      ['specs-dir', 'e2e', 'smokejumper/specs'],
      ['runs-dir', 'out/runs', '.smokejumper/runs'],
    ])('warns that %s is not the folder of the config, which is used', async (input, given, used) => {
      const ran = await runCi('run', { inputs: { [input]: given } });
      expect(ran.code).toBe(0);
      expect(ran.stdout).toContain(`::warning::smokejumper: ${input} is ${given}, and the config says ${used}, which is used`);
    });

    it('does not warn about folders that are those of the config, however they are written', async () => {
      const ran = await runCi('run', { inputs: { 'specs-dir': './smokejumper/specs/', 'runs-dir': '.smokejumper/runs' } });
      expect(ran.stdout).not.toContain('::warning::');
    });

    // the inputs are read from working-directory, the paths of the CLI from the workspace
    it('compares the folders of a site below the workspace from the right place, also when the workspace is reached by a link', async () => {
      const site = join(work, 'site');
      mkdirSync(join(site, 'smokejumper/specs'), { recursive: true });
      const link = join(dir, 'link');
      symlinkSync(work, link);
      for (const workspace of [work, link]) {
        const same = await runCi('run', { cwd: site, inputs: { 'specs-dir': 'smokejumper/specs' }, extraEnv: { FAKE_SPECS_PATH: 'site/smokejumper/specs', GITHUB_WORKSPACE: workspace } });
        expect(same.stdout, workspace).not.toContain('::warning::');
      }
      const other = await runCi('run', { cwd: site, inputs: { 'specs-dir': 'smokejumper/specs' }, extraEnv: { FAKE_SPECS_PATH: 'smokejumper/specs' } });
      expect(other.stdout).toContain('::warning::smokejumper: specs-dir is smokejumper/specs, and the config says smokejumper/specs');
    });

    it('tells the cache save step whether a cache directory exists', async () => {
      mkdirSync(join(work, '.smokejumper/cache'), { recursive: true });
      await runCi('run', { extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(parseOutputs(outputFile)['cache-dir']).toBe('present');
    });
  });

  describe('cache, upload and comment', () => {
    it('restores and saves .smokejumper/cache under a key from the specs (and any committed cache)', () => {
      const { action } = loadAction();
      const restore = step(action, 'cache');
      expect(restore.uses).toBe(`actions/cache/restore@${CACHE_SHA}`);
      // the folders of the config, relative to the workspace, wherever the config is
      expect(restore.with?.path).toBe('${{ steps.plan.outputs.cache-path }}');
      expect(restore.with?.key).toBe(
        "smokejumper-${{ runner.os }}-${{ hashFiles(format('{0}/**', steps.plan.outputs.specs-path), format('{0}/**', steps.plan.outputs.cache-path)) }}",
      );
      const save = step(action, 'cache-save');
      expect(save.uses).toBe(`actions/cache/save@${CACHE_SHA}`);
      expect(save.with?.path).toBe(restore.with?.path);
      expect(save.with?.key).toBe('${{ steps.cache.outputs.cache-primary-key }}');
      expect(save.if).toBe(
        "always() && steps.run.outputs.cache-dir == 'present' && steps.cache.outputs.cache-hit != 'true'",
      );
    });

    it('uploads only the runs of this job, even when an earlier step failed, and never the whole runs directory', () => {
      const { action } = loadAction();
      const upload = step(action, 'upload');
      expect(upload.uses).toBe(`actions/upload-artifact@${UPLOAD_ARTIFACT_SHA}`);
      // no artifact name means this job wrote no run
      expect(upload.if).toBe("always() && steps.run.outputs.artifact-name != ''");
      const lines = String(upload.with?.path).split('\n').filter((l) => l.trim() !== '');
      // an empty path is an empty line, never the folder above
      expect(lines.slice(0, 2)).toEqual([
        "${{ steps.run.outputs.run-path != '' && format('{0}/', steps.run.outputs.run-path) || '' }}",
        "${{ steps.run.outputs.crawl-run-path != '' && format('{0}/', steps.run.outputs.crawl-run-path) || '' }}",
      ]);
      expect(String(upload.with?.['include-hidden-files'])).toBe('true');
      // the artifact name has no `/`, which a named run's id (`<name>/<id>`) has
      expect(upload.with?.name).toBe('${{ steps.run.outputs.artifact-name }}');
      expect(upload.with?.['retention-days']).toBe('${{ inputs.retention-days }}');
    });

    it('leaves the traces of both runs out of the upload unless upload-traces is true', () => {
      const { action } = loadAction();
      const lines = String(step(action, 'upload').with?.path).split('\n').filter((l) => l.trim() !== '');
      expect(lines.slice(2)).toEqual([
        "${{ inputs.upload-traces != 'true' && steps.run.outputs.run-path != '' && format('!{0}/traces/**', steps.run.outputs.run-path) || '' }}",
        "${{ inputs.upload-traces != 'true' && steps.run.outputs.crawl-run-path != '' && format('!{0}/traces/**', steps.run.outputs.crawl-run-path) || '' }}",
      ]);
    });

    it('every smokejumper command in a script is the CLI that the step `cli` found, so none is downloaded by that name', () => {
      const { action } = loadAction();
      const scripts = action.runs.steps.map((s) => s.run ?? '').join('\n');
      expect(scripts).not.toMatch(/npx[^\n]*smokejumper/);
      for (const id of ['plan', 'run', 'comment']) {
        expect(step(action, id).env?.SJ_BIN, id).toBe('${{ steps.cli.outputs.bin }}');
        expect(step(action, id).run, id).toMatch(/"\$SJ_BIN" (ci|comment) /);
      }
      // the one install names the exact version
      expect(scripts.match(/npm install[^\n]*/g)).toEqual([expect.stringMatching(/ "smokejumper@\$SJ_VERSION"/)]);
    });

    it('comments on pull requests only, with the token from github-token, without failing the job, and not at all with an empty token', async () => {
      const { action } = loadAction();
      const comment = step(action, 'comment');
      expect(comment.if).toBe("always() && github.event_name == 'pull_request' && inputs.github-token != '' && steps.run.outputs.artifact-name != ''");
      expect(comment['continue-on-error']).toBe(true);
      expect(comment.env).toEqual({
        GITHUB_TOKEN: '${{ inputs.github-token }}',
        SJ_BIN: '${{ steps.cli.outputs.bin }}',
        SJ_REPORT: '${{ steps.run.outputs.report }}',
        SJ_CRAWL_REPORT: '${{ steps.run.outputs.crawl-report }}',
        SJ_MISSING: '${{ steps.run.outputs.missing }}',
      });
      const report = join(work, '.smokejumper/runs/r1/report.json');
      const ran = await runStepScript('comment', { steps: { cli: { bin: cli }, run: { report } } });
      expect(ran.code).toBe(0);
      expect(args()).toEqual(['comment', '--report', report]);
      expect(readFileSync(join(dir, 'token'), 'utf8')).toBe('ghs_fake');
    });

    it.each([
      ['both runs', { report: '/w/a/report.json', 'crawl-report': '/w/b/report.json' }, ['--report', '/w/a/report.json', '--report', '/w/b/report.json']],
      ['the crawl, when the specs wrote no report', { 'crawl-report': '/w/b/report.json', missing: 'specs' }, ['--report', '/w/b/report.json', '--missing', 'specs']],
      ['the specs, when the crawl wrote no report', { report: '/w/a/report.json', missing: 'crawl' }, ['--report', '/w/a/report.json', '--missing', 'crawl']],
    ])('comments on %s', async (_what, run: Record<string, string>, expected) => {
      expect((await runStepScript('comment', { steps: { cli: { bin: cli }, run } })).code).toBe(0);
      expect(args()).toEqual(['comment', ...expected]);
    });
  });

  describe('exit', () => {
    it('runs whenever smokejumper ran and exits with its saved code', async () => {
      const { action } = loadAction();
      const exit = step(action, 'exit');
      expect(exit.if).toBe("always() && steps.run.outputs.exit-code != ''");
      expect(exit.env).toEqual({ SJ_EXIT_CODE: '${{ steps.run.outputs.exit-code }}', SJ_VERDICT: '${{ steps.run.outputs.verdict }}' });
      for (const code of ['0', '1', '2', '3']) {
        const ran = await runStepScript('exit', { steps: { run: { 'exit-code': code, verdict: code } } });
        expect(ran.code, `saved code ${code}`).toBe(Number(code));
      }
    });

    it.each([
      ['1', '::notice::smokejumper: report only (ci.gate is off): with the gate on, this job would have failed with exit code 1\n'],
      ['0', ''],
    ])('a job that passes says what the runs said when that is worse: verdict "%s"', async (verdict, said) => {
      const ran = await runStepScript('exit', { steps: { run: { 'exit-code': '0', verdict } } });
      expect(ran).toEqual({ code: 0, stdout: said, stderr: '' });
    });

    it('fails a job whose command ended with 0 and wrote no result', async () => {
      const ran = await runStepScript('exit', { steps: { run: { 'exit-code': '0', verdict: '' } } });
      expect([ran.code, ran.stdout]).toEqual([2, '::error::smokejumper: it ended without a result (see the Run smokejumper step)\n']);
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
