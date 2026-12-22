import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCrawl } from '../src/commands/crawl';
import { runPlan } from '../src/commands/plan';
import { runRun } from '../src/commands/run';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

// Two specs for the same route and url would test one page twice and merge their findings under one fingerprint
// (packages/spec/src/load.ts, assertNoDuplicateTargets). The spec package tests the throw; these pin what the user
// sees through run, crawl and plan: exit 2 and both file names on stderr, before any browser starts.

// Nothing listens on port 1 of the loopback, so a command that gets past the duplicate check stops at once with
// "cannot reach" and never starts a browser.
const BASE_URL = 'http://127.0.0.1:1';
const CONFIG = configYaml({ baseURL: BASE_URL, framework: 'generic' });
const spec = (route: string): string => `---\nroute: ${route}\npurpose: Check ${route}.\nstatus: approved\n---\n`;

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function project(specs: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sj-dup-'));
  dirs.push(dir);
  const files: Record<string, string> = { 'smokejumper.config.yaml': CONFIG, ...specs };
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  return dir;
}

const COMMANDS = {
  run: (io: ReturnType<typeof fakeIo>['io']) => runRun({}, io),
  crawl: (io: ReturnType<typeof fakeIo>['io']) => runCrawl(`${BASE_URL}/`, {}, io),
  plan: (io: ReturnType<typeof fakeIo>['io']) => runPlan(['/x'], {}, io),
} as const;

async function invoke(command: keyof typeof COMMANDS, dir: string) {
  const f = fakeIo(dir);
  const code = await COMMANDS[command](f.io);
  return { code, stderr: f.stderr(), stdout: f.stdout() };
}

describe('two specs for the same page', () => {
  it.each(Object.keys(COMMANDS) as Array<keyof typeof COMMANDS>)('%s exits 2 and names both spec files', async (command) => {
    const dir = await project({ 'smokejumper/specs/first.md': spec('/x'), 'smokejumper/specs/second.md': spec('/x') });
    const r = await invoke(command, dir);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('smokejumper/specs/first.md');
    expect(r.stderr).toContain('smokejumper/specs/second.md');
    expect(r.stderr).toContain('both target route /x');
    // the check, not a later step, stopped the command
    expect(r.stderr).not.toContain('cannot reach');
  });

  it.each(Object.keys(COMMANDS) as Array<keyof typeof COMMANDS>)('%s gets past the check for two specs on different routes (control)', async (command) => {
    const dir = await project({ 'smokejumper/specs/first.md': spec('/x'), 'smokejumper/specs/second.md': spec('/y') });
    const r = await invoke(command, dir);
    expect(r.code).toBe(2);
    expect(r.stderr).not.toContain('both target route');
    expect(r.stderr).toContain('cannot reach http://127.0.0.1:1');
  });
});
