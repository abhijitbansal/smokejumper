import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const ACTION_FILE = join(root, 'action', 'action.yml');

export interface Step {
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

export interface ActionInput {
  description?: string;
  required?: boolean;
  default?: unknown;
}

export interface Action {
  name: string;
  description: string;
  inputs: Record<string, ActionInput>;
  runs: { using: string; steps: Step[] };
}

export function loadAction(): { raw: string; action: Action } {
  const raw = readFileSync(ACTION_FILE, 'utf8');
  return { raw, action: parse(raw) as Action };
}

export function step(action: Action, id: string): Step {
  const found = action.runs.steps.find((s) => s.id === id);
  if (!found) throw new Error(`action.yml has no step with id "${id}"`);
  return found;
}

/** Every `inputs.<name>` (or `inputs['<name>']`) in the action text, wherever it appears. */
export function referencedInputs(raw: string): string[] {
  const names = [
    ...[...raw.matchAll(/\binputs\.([A-Za-z_][A-Za-z0-9_-]*)/g)].map((m) => m[1] as string),
    ...[...raw.matchAll(/\binputs\[\s*['"]([^'"]+)['"]\s*\]/g)].map((m) => m[1] as string),
  ];
  return [...new Set(names)].sort();
}

export function undeclaredInputs(raw: string): string[] {
  const declared = Object.keys((parse(raw) as Action).inputs ?? {});
  return referencedInputs(raw).filter((name) => !declared.includes(name));
}

/**
 * Script-injection guard: a `${{ }}` expression inside a `run:` script is pasted into the
 * shell source before bash parses it, so a branch name or PR title can run commands.
 * Values must reach scripts through `env:`. Every expression found is a violation.
 */
export function expressionsInRunScripts(steps: Step[]): string[] {
  const found: string[] = [];
  steps.forEach((s, i) => {
    if (typeof s.run !== 'string') return;
    for (const m of s.run.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) found.push(`${s.id ?? `step ${i + 1}`}: \${{${m[1]}}}`);
  });
  return found;
}

/** Evaluates the `${{ inputs.x }}` and `${{ steps.id.outputs.x }}` expressions of a step's env the way the runner would. */
export function evaluateEnv(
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

export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a step's script the way GitHub runs `shell: bash` (bash --noprofile --norc -eo pipefail). */
export function runScript(script: string, opts: { cwd: string; env: Record<string, string>; scriptDir: string }): Promise<Ran> {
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

export function parseOutputs(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

export const ACCEPTED_INPUTS = [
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
  'start-command',
  'upload-signed-in',
  'upload-traces',
  'wait-timeout',
  'working-directory',
];

/** The Playwright version the CLI depends on (D6 pins it exactly): the action installs the same Chromium build. */
export const CLI_PLAYWRIGHT_VERSION = (JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')) as { dependencies: Record<string, string> })
  .dependencies.playwright as string;

// The commits that the v4 tags of these actions pointed at when they were pinned (looked up with `gh api repos/<repo>/git/ref/tags/v4`).
export const CACHE_SHA = '0057852bfaa89a56745cba8c7296529d2fc39830';

export const UPLOAD_ARTIFACT_SHA = 'ea165f8d65b6e75b540449e92b4886f43607fa02';

export const SHA_PINNED_USES = /^actions\/[\w/-]+@[0-9a-f]{40}$/;

/** `uses:` values that name an action by a tag or branch instead of a full commit SHA. */
export function unpinnedUses(steps: Step[]): string[] {
  return steps.map((s) => s.uses).filter((u): u is string => u !== undefined && !SHA_PINNED_USES.test(u));
}

/** The text of every GitHub `> [!WARNING]` alert box in a Markdown file (the quoted lines after the marker). */
export function warningBoxes(markdown: string): string[] {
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
