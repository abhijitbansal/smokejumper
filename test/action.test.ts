import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ACTION_FILE = join(root, 'action', 'action.yml');

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  shell?: string;
  env?: Record<string, string>;
  with?: Record<string, string | number | boolean>;
  'working-directory'?: string;
  'continue-on-error'?: boolean;
}
interface ActionInput {
  description?: string;
  required?: boolean;
  default?: unknown;
}
interface Action {
  name: string;
  description: string;
  inputs: Record<string, ActionInput>;
  runs: { using: string; steps: Step[] };
}

function loadAction(): { raw: string; action: Action } {
  const raw = readFileSync(ACTION_FILE, 'utf8');
  return { raw, action: parse(raw) as Action };
}

function step(action: Action, id: string): Step {
  const found = action.runs.steps.find((s) => s.id === id);
  if (!found) throw new Error(`action.yml has no step with id "${id}"`);
  return found;
}

/** Every `inputs.<name>` (or `inputs['<name>']`) in the action text, wherever it appears. */
function referencedInputs(raw: string): string[] {
  const names = [
    ...[...raw.matchAll(/\binputs\.([A-Za-z_][A-Za-z0-9_-]*)/g)].map((m) => m[1] as string),
    ...[...raw.matchAll(/\binputs\[\s*['"]([^'"]+)['"]\s*\]/g)].map((m) => m[1] as string),
  ];
  return [...new Set(names)].sort();
}

function undeclaredInputs(raw: string): string[] {
  const declared = Object.keys((parse(raw) as Action).inputs ?? {});
  return referencedInputs(raw).filter((name) => !declared.includes(name));
}

/**
 * Script-injection guard: a `${{ }}` expression inside a `run:` script is pasted into the
 * shell source before bash parses it, so a branch name or PR title can run commands.
 * Values must reach scripts through `env:`. Every expression found is a violation.
 */
function expressionsInRunScripts(steps: Step[]): string[] {
  const found: string[] = [];
  steps.forEach((s, i) => {
    if (typeof s.run !== 'string') return;
    for (const m of s.run.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) found.push(`${s.id ?? `step ${i + 1}`}: \${{${m[1]}}}`);
  });
  return found;
}

/** Evaluates the `${{ inputs.x }}` and `${{ steps.id.outputs.x }}` expressions of a step's env the way the runner would. */
function evaluateEnv(
  env: Record<string, string> | undefined,
  ctx: { inputs?: Record<string, string>; steps?: Record<string, Record<string, string>> },
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    out[key] = String(value).replace(/\$\{\{\s*([\s\S]+?)\s*\}\}/g, (_m, expr: string) => {
      const input = /^inputs\.([\w-]+)$/.exec(expr);
      if (input) return ctx.inputs?.[input[1] as string] ?? '';
      const output = /^steps\.([\w-]+)\.outputs\.([\w-]+)$/.exec(expr);
      if (output) return ctx.steps?.[output[1] as string]?.[output[2] as string] ?? '';
      throw new Error(`the test cannot evaluate \${{ ${expr} }} in env.${key}`);
    });
  }
  return out;
}

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a step's script the way GitHub runs `shell: bash` (bash --noprofile --norc -eo pipefail). */
function runScript(script: string, opts: { cwd: string; env: Record<string, string>; scriptDir: string }): Promise<Ran> {
  const file = join(opts.scriptDir, `step-${Math.random().toString(36).slice(2)}.sh`);
  writeFileSync(file, script);
  return new Promise((resolve) => {
    execFile(
      'bash',
      ['--noprofile', '--norc', '-eo', 'pipefail', file],
      { cwd: opts.cwd, env: opts.env, timeout: 20_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

function parseOutputs(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

const ACCEPTED_INPUTS = [
  'api-key',
  'base-ref',
  'base-url',
  'github-token',
  'headers',
  'judge',
  'mode',
  'retention-days',
  'runs-dir',
  'specs-dir',
  'upload-traces',
  'wait-timeout',
  'working-directory',
];

// The commits that the v4 tags of these actions pointed at when they were pinned (looked up with `gh api repos/<repo>/git/ref/tags/v4`).
const CACHE_SHA = '0057852bfaa89a56745cba8c7296529d2fc39830';
const UPLOAD_ARTIFACT_SHA = 'ea165f8d65b6e75b540449e92b4886f43607fa02';
const SHA_PINNED_USES = /^actions\/[\w/-]+@[0-9a-f]{40}$/;

/** `uses:` values that name an action by a tag or branch instead of a full commit SHA. */
function unpinnedUses(steps: Step[]): string[] {
  return steps.map((s) => s.uses).filter((u): u is string => u !== undefined && !SHA_PINNED_USES.test(u));
}

describe('action.yml shape', () => {
  it('is a composite action', () => {
    const { action } = loadAction();
    expect(action.name).toBe('smokejumper');
    expect(action.description.length).toBeGreaterThan(0);
    expect(action.runs.using).toBe('composite');
  });

  it('declares exactly the inputs, with the required flag and defaults as specified', () => {
    const { action } = loadAction();
    expect(Object.keys(action.inputs).sort()).toEqual(ACCEPTED_INPUTS);
    for (const [name, input] of Object.entries(action.inputs)) {
      expect(input.description, `inputs.${name}.description`).toMatch(/\S/);
      if (input.default !== undefined) expect(typeof input.default, `inputs.${name}.default is a string`).toBe('string');
    }
    expect(action.inputs['base-url']).toMatchObject({ required: true });
    expect(action.inputs['base-url']?.default).toBeUndefined();
    const defaults = Object.fromEntries(Object.entries(action.inputs).map(([k, v]) => [k, v.default]));
    expect(defaults).toEqual({
      'base-url': undefined,
      'base-ref': '${{ github.base_ref }}',
      mode: 'changed',
      'api-key': undefined,
      judge: 'false',
      'github-token': '${{ github.token }}',
      headers: undefined,
      'working-directory': '.',
      'specs-dir': 'smokejumper/specs',
      'runs-dir': '.smokejumper/runs',
      'wait-timeout': '300',
      'upload-traces': 'false',
      'retention-days': '7',
    });
    for (const name of ACCEPTED_INPUTS.filter((n) => n !== 'base-url')) {
      expect(action.inputs[name]?.required, `inputs.${name}.required`).not.toBe(true);
    }
  });

  it('declares every inputs.X it references, and references every input it declares', () => {
    const { raw } = loadAction();
    expect(undeclaredInputs(raw)).toEqual([]);
    expect(referencedInputs(raw)).toEqual(ACCEPTED_INPUTS);
  });

  it('the undeclared-input check fires on a step that uses an input nobody declared', () => {
    const bad = [
      'inputs:',
      '  base-url: { description: x, required: true }',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - uses: actions/upload-artifact@v4',
      "      with: { name: \"${{ inputs.artifact-name }}\", path: \"${{ inputs['base-url'] }}\" }",
      '    - if: inputs.verbose == true',
      '      run: echo hi',
      '      shell: bash',
    ].join('\n');
    expect(undeclaredInputs(bad)).toEqual(['artifact-name', 'verbose']);
  });

  it('runs steps in order: validate, restore the cache, install, wait, run, save, upload, comment, exit', () => {
    const { action } = loadAction();
    expect(action.runs.steps.map((s) => s.id)).toEqual([
      'validate',
      'cache',
      'browser',
      'wait',
      'run',
      'cache-save',
      'upload',
      'comment',
      'exit',
    ]);
    for (const s of action.runs.steps) {
      expect(s.name, `step ${s.id} has a name`).toMatch(/\S/);
      if (s.run !== undefined) expect(s.shell, `step ${s.id} declares shell: bash`).toBe('bash');
    }
  });

  it('pins every actions/* step to a full commit SHA, with the tag it was taken from in a comment', () => {
    const { raw, action } = loadAction();
    expect(unpinnedUses(action.runs.steps)).toEqual([]);
    const usesLines = raw.split('\n').filter((l) => /^\s*(- )?uses:/.test(l));
    expect(usesLines.map((l) => l.trim().replace(/^- /, ''))).toEqual([
      `uses: actions/cache/restore@${CACHE_SHA} # v4`,
      `uses: actions/cache/save@${CACHE_SHA} # v4`,
      `uses: actions/upload-artifact@${UPLOAD_ARTIFACT_SHA} # v4`,
    ]);
  });

  it('the pin check fires on a tag, a branch and a short SHA', () => {
    const steps = [
      { uses: 'actions/cache/restore@v4' },
      { uses: 'actions/upload-artifact@main' },
      { uses: 'actions/cache/save@0057852' },
      { uses: `actions/cache/save@${CACHE_SHA}` },
      { run: 'echo hi' },
    ] as Step[];
    expect(unpinnedUses(steps)).toEqual(['actions/cache/restore@v4', 'actions/upload-artifact@main', 'actions/cache/save@0057852']);
  });

  it('runs project commands from working-directory', () => {
    const { action } = loadAction();
    for (const id of ['browser', 'run', 'comment']) {
      expect(step(action, id)['working-directory'], id).toBe('${{ inputs.working-directory }}');
    }
    expect(step(action, 'browser').run?.trim()).toBe('npx playwright install --with-deps chromium');
  });
});

/** The text of every GitHub `> [!WARNING]` alert box in a Markdown file (the quoted lines after the marker). */
function warningBoxes(markdown: string): string[] {
  const boxes: string[] = [];
  let current: string[] | null = null;
  for (const line of markdown.split('\n')) {
    if (/^>\s*\[!WARNING\]\s*$/.test(line)) {
      current = [];
      boxes.push('');
    } else if (current !== null && line.startsWith('>')) {
      current.push(line.replace(/^>\s?/, ''));
      boxes[boxes.length - 1] = current.join(' ');
    } else {
      current = null;
    }
  }
  return boxes;
}

describe('pull_request_target warning', () => {
  it.each([
    ['docs/action.md', join(root, 'docs', 'action.md')],
    ['action/README.md', join(root, 'action', 'README.md')],
  ])('%s has a warning box that forbids pull_request_target with code from a fork', (_name, file) => {
    const box = warningBoxes(readFileSync(file, 'utf8')).find((b) => b.includes('pull_request_target'));
    expect(box, 'a > [!WARNING] box that names pull_request_target').toBeDefined();
    expect(box).toMatch(/never|do not|don't/i);
    expect(box).toMatch(/fork/i);
    expect(box).toMatch(/secrets|write token|GITHUB_TOKEN/i);
  });

  it('the box finder fires on a plain paragraph and on a warning box about something else', () => {
    expect(warningBoxes('Never use pull_request_target with a fork.\n\n> **Note**\n> pull_request_target\n')).toEqual([]);
    const other = '> [!WARNING]\n> Keep your API key secret.\n\ntext after\n';
    expect(warningBoxes(other).find((b) => b.includes('pull_request_target'))).toBeUndefined();
    expect(warningBoxes('> [!WARNING]\n> Never run pull_request_target\n> with fork code.\n')).toEqual(['Never run pull_request_target with fork code.']);
  });
});

describe('script-injection guard', () => {
  it('no run script interpolates an expression; every value arrives through env', () => {
    const { action } = loadAction();
    expect(expressionsInRunScripts(action.runs.steps)).toEqual([]);
    const runSteps = action.runs.steps.filter((s) => s.run !== undefined);
    expect(runSteps.length).toBeGreaterThanOrEqual(5);
  });

  it('fires on a synthetic step that pastes inputs.* or github.event.* into its script', () => {
    const synthetic = parse(
      [
        'runs:',
        '  using: composite',
        '  steps:',
        '    - id: bad-input',
        '      shell: bash',
        '      run: curl "${{ inputs.base-url }}"',
        '    - id: bad-event',
        '      shell: bash',
        '      run: |',
        '        echo "checking"',
        '        echo ${{ github.event.pull_request.title }}',
        '    - id: good',
        '      shell: bash',
        '      env:',
        '        SJ_BASE_URL: ${{ inputs.base-url }}',
        '        SJ_TITLE: ${{ github.event.pull_request.title }}',
        '      run: curl "$SJ_BASE_URL" && echo "$SJ_TITLE" "${args[@]}"',
      ].join('\n'),
    ) as Action;
    expect(expressionsInRunScripts(synthetic.runs.steps)).toEqual([
      'bad-input: ${{ inputs.base-url }}',
      'bad-event: ${{ github.event.pull_request.title }}',
    ]);
  });
});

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
    'base-ref': 'main',
    mode: 'changed',
    'api-key': '',
    judge: 'false',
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
    it('accepts mode changed and all', async () => {
      expect((await runStepScript('validate', { inputs: { mode: 'changed' } })).code).toBe(0);
      expect((await runStepScript('validate', { inputs: { mode: 'all' } })).code).toBe(0);
    });

    it('rejects any other mode with exit 2, listing the accepted values', async () => {
      for (const mode of ['bogus', 'Changed', '', 'all ']) {
        const ran = await runStepScript('validate', { inputs: { mode } });
        expect(ran.code, `mode "${mode}"`).toBe(2);
        expect(ran.stdout).toContain('::error::');
        expect(ran.stdout).toContain('mode must be one of: changed, all');
      }
    });

    it('rejects a judge other than true or false, a bad wait-timeout and a base-url that is not http(s)', async () => {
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
    it('runs changed specs against origin/<base-ref> with the judge off and records the exit code without failing', async () => {
      const ran = await runStepScript('run', {
        inputs: { 'api-key': 'sk-test' },
        extraEnv: { FAKE_EXIT: '1', FAKE_RUN_ID: '20261203-150000-ab12', FAKE_STDOUT: '1' },
      });
      expect(ran.code).toBe(0);
      expect(args()).toEqual([
        '--no-install',
        'smokejumper',
        'run',
        '--base-url',
        'http://127.0.0.1:3100',
        '--json',
        '--changed',
        '--base',
        'origin/main',
        '--no-judge',
      ]);
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('sk-test');
      expect(parseOutputs(outputFile)).toEqual({
        'exit-code': '1',
        'run-id': '20261203-150000-ab12',
        report: join(work, '.smokejumper/runs/20261203-150000-ab12/report.json'),
      });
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
        report: join(work, 'out/runs/20261204-100000-cd34/report.json'),
      });
    });

    it('runs every spec with the judge on for mode all and judge true, and sets no key when api-key is empty', async () => {
      const ran = await runStepScript('run', { inputs: { mode: 'all', judge: 'true' }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(args()).toEqual(['--no-install', 'smokejumper', 'run', '--base-url', 'http://127.0.0.1:3100', '--json']);
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('<unset>');
      expect(parseOutputs(outputFile)['exit-code']).toBe('0');
    });

    it('keeps a SMOKEJUMPER_API_KEY from the job env when api-key is empty', async () => {
      await runStepScript('run', { extraEnv: { SMOKEJUMPER_API_KEY: 'from-job-env', FAKE_RUN_ID: 'r1' } });
      expect(readFileSync(join(dir, 'key'), 'utf8')).toBe('from-job-env');
    });

    it('falls back to every spec, with a warning, when mode is changed and base-ref is empty', async () => {
      const ran = await runStepScript('run', { inputs: { 'base-ref': '' }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(ran.code).toBe(0);
      expect(args()).toEqual(['--no-install', 'smokejumper', 'run', '--base-url', 'http://127.0.0.1:3100', '--json', '--no-judge']);
      expect(ran.stdout).toContain('::warning::');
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

    it('passes a hostile base-ref as one argument, never as shell code', async () => {
      const hostile = 'x"; touch pwned; echo "$(touch pwned2)';
      await runStepScript('run', { inputs: { 'base-ref': hostile }, extraEnv: { FAKE_RUN_ID: 'r1' } });
      expect(args()).toContain(`origin/${hostile}`);
      expect(() => readFileSync(join(work, 'pwned'))).toThrow();
      expect(() => readFileSync(join(work, 'pwned2'))).toThrow();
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
      expect(upload.with?.name).toBe('smokejumper-${{ steps.run.outputs.run-id }}');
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
      expect(scripts.match(/npx --no-install smokejumper/g)).toHaveLength(2);
    });

    it('comments on pull requests only, with the token from github-token, without failing the job', async () => {
      const { action } = loadAction();
      const comment = step(action, 'comment');
      expect(comment.if).toBe("always() && github.event_name == 'pull_request' && steps.run.outputs.report != ''");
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
