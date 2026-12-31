import { spawn } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inject } from 'vitest';
import { stringify } from 'yaml';
import { makeTempDir } from '../../../test/helpers/tmp';

export const cliDir = join(dirname(fileURLToPath(import.meta.url)), '..');
export const cliBin = join(cliDir, 'dist', 'cli.js');
/** The folder of this repository: the child's git finds no repository above it, so a folder below it reads as no repository (D346). A call that wants none passes `GIT_CEILING_DIRECTORIES: ''` in `opts.env`. */
const repositoryRoot = join(cliDir, '..', '..');

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * On a GitHub runner a test inherits the files of its own job. A command that is told of them writes its outputs into that job, and
 * refuses a project in the temp folder, which is outside the workspace. A test of them names its own.
 */
export const OFF_THE_RUNNER: Readonly<Record<string, string>> = { GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', GITHUB_WORKSPACE: '' };

export function runCli(args: string[], opts: { cwd: string; env?: Record<string, string> }): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliBin, ...args], {
      cwd: opts.cwd,
      // the `unit` project has no global setup, so it provides neither; a test overrides the port with '' or a bad value in `opts.env`
      // CI first, so the next-step hints (design 2) never land in a test that pins the stderr, on the Mac as on GitHub; a test of the hints passes `CI: ''` in `opts.env`
      env: { ...process.env, ...OFF_THE_RUNNER, CI: 'true', GIT_CEILING_DIRECTORIES: repositoryRoot, SMOKEJUMPER_BROWSER_WS: inject('wsEndpoint'), ...(inject('cdpPort') ? { SMOKEJUMPER_BROWSER_CDP_PORT: String(inject('cdpPort')) } : {}), ...opts.env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d));
    child.stderr.on('data', (d: Buffer) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

export async function tempProject(files: Record<string, string> = {}): Promise<string> {
  const dir = await realpath(await makeTempDir('sj-cli-'));
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  return dir;
}

/**
 * The text of a `smokejumper.config.yaml` with these settings. A text is written as it is, so `${NAME}` in one is read from the
 * environment of the command, and a literal `${` is written `$${`.
 */
export const configYaml = (settings: Record<string, unknown>): string => stringify(settings, { aliasDuplicateObjects: false });

export async function latestRun(cwd: string, runsDir = '.smokejumper/runs'): Promise<{ id: string; dir: string; report: any }> {
  const base = join(cwd, runsDir);
  const id = (await readFile(join(base, 'latest.txt'), 'utf8')).trim();
  const dir = join(base, id);
  return { id, dir, report: JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) };
}

/** Pages of one site that a test loads together need titles of their own: `page-basics` reports a title that routes share. */
export const page = (body: string, head = '', title = 'Test'): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${head}</head><body><main><h1>Test page</h1>${body}</main></body></html>`;

export const CLEAN_PAGE = page('<p>Nothing wrong here.</p>');
export const BUGGY_PAGE = page(
  '<table style="width:900px"><tr><td>wide</td></tr></table><form><input id="email" name="email" type="email"></form>',
);
