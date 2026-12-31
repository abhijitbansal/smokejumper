import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { register, runSkillsInstall, runSkillsStatus, type SkillsDeps, type SkillsInstallOptions } from '../src/commands/skills';
import { runCli } from '../src/program';
import { fakeIo, programWith } from './fake-io';

interface Setup {
  sourceDir: string;
  project: string;
  home: string;
  deps: SkillsDeps;
}

/** A source folder holding one skill, a project with an empty `.git/` folder, and a separate home directory. */
async function setup(): Promise<Setup> {
  const dir = await makeTempDir('sj-skills-cmd-');
  const sourceDir = join(dir, 'source');
  const project = join(dir, 'project');
  const home = join(dir, 'home');
  await mkdir(join(sourceDir, 'smokejumper'), { recursive: true });
  await writeFile(join(sourceDir, 'smokejumper', 'SKILL.md'), '# s\n');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(home);
  return { sourceDir, project, home, deps: { sourceDir, version: '0.2.0' } };
}

async function setSource(s: Setup, text: string): Promise<void> {
  await writeFile(join(s.sourceDir, 'smokejumper', 'SKILL.md'), text);
}

async function install(s: Setup, options: SkillsInstallOptions = {}, deps: SkillsDeps = s.deps, cwd = s.project) {
  const f = fakeIo(cwd, { HOME: s.home });
  const code = await runSkillsInstall(options, f.io, deps);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

async function status(s: Setup, options: { json?: boolean } = {}, deps: SkillsDeps = s.deps, env: Record<string, string | undefined> = { HOME: s.home }) {
  const f = fakeIo(s.project, env);
  const code = await runSkillsStatus(options, f.io, deps);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const BOTH = 'installed .agents/skills/smokejumper\ninstalled .claude/skills/smokejumper\n';

describe('skills install', () => {
  it('prints one line per agent folder and exits 0', async () => {
    const s = await setup();
    const r = await install(s);
    expect(r).toEqual({ code: 0, stdout: BOTH, stderr: '' });
    expect(await readFile(join(s.project, '.claude/skills/smokejumper/SKILL.md'), 'utf8')).toBe('# s\n');
    expect(await readFile(join(s.project, '.agents/skills/smokejumper/SKILL.md'), 'utf8')).toBe('# s\n');
  });

  it('--agent claude writes only .claude/skills', async () => {
    const s = await setup();
    const r = await install(s, { agent: 'claude' });
    expect(r.stdout).toBe('installed .claude/skills/smokejumper\n');
    expect(existsSync(join(s.project, '.claude/skills/smokejumper/SKILL.md'))).toBe(true);
    expect(existsSync(join(s.project, '.agents'))).toBe(false);
  });

  it('--agent agents writes only .agents/skills', async () => {
    const s = await setup();
    const r = await install(s, { agent: 'agents' });
    expect(r.stdout).toBe('installed .agents/skills/smokejumper\n');
    expect(existsSync(join(s.project, '.claude'))).toBe(false);
  });

  it('rejects an unknown --agent with the accepted values and writes nothing', async () => {
    const s = await setup();
    const r = await install(s, { agent: 'cursor' });
    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: --agent must be one of claude, agents, all (got "cursor")\n' });
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('from a subfolder writes at the git root', async () => {
    const s = await setup();
    await mkdir(join(s.project, 'apps/web'), { recursive: true });
    const r = await install(s, { cwd: 'apps/web' });
    expect(r.stdout).toBe(BOTH);
    expect(existsSync(join(s.project, '.claude/skills/smokejumper/SKILL.md'))).toBe(true);
    expect(existsSync(join(s.project, 'apps/web/.claude'))).toBe(false);
  });

  it('outside a repository writes into the working directory', async () => {
    const s = await setup();
    const bare = await makeTempDir('sj-skills-bare-');
    const r = await install(s, {}, s.deps, bare);
    expect(r.stdout).toBe(BOTH);
    expect(await readFile(join(bare, '.claude/skills/smokejumper/SKILL.md'), 'utf8')).toBe('# s\n');
    expect(await readFile(join(bare, '.agents/skills/smokejumper/SKILL.md'), 'utf8')).toBe('# s\n');
  });

  it('--global writes under HOME and prints absolute paths', async () => {
    const s = await setup();
    const r = await install(s, { global: true });
    expect(r.stdout).toBe(`installed ${s.home}/.agents/skills/smokejumper\ninstalled ${s.home}/.claude/skills/smokejumper\n`);
    expect(await readFile(join(s.home, '.claude/skills/smokejumper/SKILL.md'), 'utf8')).toBe('# s\n');
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('--global exits 2 when HOME is not set, and when it is empty', async () => {
    const s = await setup();
    for (const env of [{}, { HOME: '' }]) {
      const f = fakeIo(s.project, env);
      expect(await runSkillsInstall({ global: true }, f.io, s.deps)).toBe(2);
      expect(f.stdout()).toBe('');
      expect(f.stderr()).toBe('error: --global needs the home directory, and HOME is not set\n');
    }
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('--global reads USERPROFILE on Windows, and says so when it is missing', async () => {
    const s = await setup();
    const missing = fakeIo(s.project, { HOME: s.home });
    expect(await runSkillsInstall({ global: true }, { ...missing.io, platform: 'win32' }, s.deps)).toBe(2);
    expect(missing.stderr()).toBe('error: --global needs the home directory, and USERPROFILE is not set\n');
    expect(existsSync(join(s.home, '.claude'))).toBe(false);

    const set = fakeIo(s.project, { USERPROFILE: s.home });
    expect(await runSkillsInstall({ global: true }, { ...set.io, platform: 'win32' }, s.deps)).toBe(0);
    expect(existsSync(join(s.home, '.claude/skills/smokejumper/SKILL.md'))).toBe(true);
  });

  it('lists the edited files of a skipped skill and still exits 0', async () => {
    const s = await setup();
    await install(s);
    await writeFile(join(s.project, '.claude/skills/smokejumper/SKILL.md'), 'mine\n');
    await setSource(s, '# s2\n');
    const r = await install(s, {}, { ...s.deps, version: '0.3.0' });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('updated .agents/skills/smokejumper\nskipped .claude/skills/smokejumper (modified; --force to replace): SKILL.md\n');
    expect(await readFile(join(s.project, '.claude/skills/smokejumper/SKILL.md'), 'utf8')).toBe('mine\n');
  });

  it('--force replaces an edited file', async () => {
    const s = await setup();
    await install(s);
    await writeFile(join(s.project, '.claude/skills/smokejumper/SKILL.md'), 'mine\n');
    const r = await install(s, { force: true });
    expect(r.stdout).toBe('unchanged .agents/skills/smokejumper\nupdated .claude/skills/smokejumper\n');
    expect(await readFile(join(s.project, '.claude/skills/smokejumper/SKILL.md'), 'utf8')).toBe('# s\n');
  });

  it('says unchanged for a second run', async () => {
    const s = await setup();
    await install(s);
    const r = await install(s);
    expect(r.stdout).toBe('unchanged .agents/skills/smokejumper\nunchanged .claude/skills/smokejumper\n');
  });

  it('--dry-run says would install and writes nothing', async () => {
    const s = await setup();
    const r = await install(s, { dryRun: true });
    expect(r.stdout).toBe('would install .agents/skills/smokejumper\nwould install .claude/skills/smokejumper\n');
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('--dry-run says would update for an older copy and leaves it as it was', async () => {
    const s = await setup();
    await install(s, {}, { ...s.deps, version: '0.1.0' });
    await setSource(s, '# s2\n');
    const r = await install(s, { dryRun: true });
    expect(r.stdout).toBe('would update .agents/skills/smokejumper\nwould update .claude/skills/smokejumper\n');
    expect(await readFile(join(s.project, '.claude/skills/smokejumper/SKILL.md'), 'utf8')).toBe('# s\n');
  });

  it.each([false, true])('never writes through a link to another folder, with force %s', async (force) => {
    const s = await setup();
    const elsewhere = join(await makeTempDir('sj-skills-link-'), 'theirs');
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, 'SKILL.md'), 'theirs\n');
    await mkdir(join(s.project, '.claude/skills'), { recursive: true });
    await symlink(elsewhere, join(s.project, '.claude/skills/smokejumper'), 'dir');
    const r = await install(s, { force });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('installed .agents/skills/smokejumper\nskipped .claude/skills/smokejumper (a link to another folder; not written)\n');
    expect(await readdir(elsewhere)).toEqual(['SKILL.md']);
    expect(await readFile(join(elsewhere, 'SKILL.md'), 'utf8')).toBe('theirs\n');
  });

  it('skips a plain file where a skill folder belongs, without telling the user to force it', async () => {
    const s = await setup();
    await mkdir(join(s.project, '.claude/skills'), { recursive: true });
    await writeFile(join(s.project, '.claude/skills/smokejumper'), 'a file\n');
    const r = await install(s, { force: true });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('installed .agents/skills/smokejumper\nskipped .claude/skills/smokejumper (not a folder; not written)\n');
    expect(await readFile(join(s.project, '.claude/skills/smokejumper'), 'utf8')).toBe('a file\n');
  });

  it('names an old smokejumper-review folder as obsolete and leaves it', async () => {
    const s = await setup();
    await mkdir(join(s.project, '.claude/skills/smokejumper-review'), { recursive: true });
    await writeFile(join(s.project, '.claude/skills/smokejumper-review/SKILL.md'), 'old\n');
    const r = await install(s);
    expect(r.stdout.trimEnd().split('\n')).toEqual([
      'installed .agents/skills/smokejumper',
      'installed .claude/skills/smokejumper',
      'obsolete .claude/skills/smokejumper-review (merged into smokejumper; delete it yourself)',
    ]);
    expect(await readFile(join(s.project, '.claude/skills/smokejumper-review/SKILL.md'), 'utf8')).toBe('old\n');
  });

  it('exits 2 when the package has no skills', async () => {
    const s = await setup();
    const sourceDir = join(s.sourceDir, 'missing');
    const r = await install(s, {}, { sourceDir, version: '0.2.0' });
    expect(r).toEqual({ code: 2, stdout: '', stderr: `error: no bundled skills at ${sourceDir}\n` });
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('exits 2 for a working directory that does not exist, and for one that is a file', async () => {
    const s = await setup();
    const missing = await install(s, { cwd: 'nope' });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toBe(`error: directory not found: ${join(s.project, 'nope')}\n`);
    await writeFile(join(s.project, 'file.txt'), 'x');
    const file = await install(s, { cwd: 'file.txt' });
    expect(file.code).toBe(2);
    expect(file.stderr).toBe(`error: not a directory: ${join(s.project, 'file.txt')}\n`);
  });

  it('exits 2 with the cause when a file cannot be written', async () => {
    const s = await setup();
    await writeFile(join(s.project, '.claude'), 'not a folder\n');
    const r = await install(s, { agent: 'claude' });
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/^error: cannot write .*SKILL\.md: ENOTDIR\n$/);
  });
});

describe('skills status', () => {
  it('prints a line per project folder', async () => {
    const s = await setup();
    const none = await status(s);
    expect(none).toEqual({ code: 0, stdout: 'missing .agents/skills/smokejumper\nmissing .claude/skills/smokejumper\n', stderr: '' });

    await install(s, {}, { ...s.deps, version: '0.1.0' });
    expect((await status(s)).stdout).toBe('current .agents/skills/smokejumper\ncurrent .claude/skills/smokejumper\n');

    await setSource(s, '# s2\n');
    const old = await status(s);
    expect(old.code).toBe(0);
    expect(old.stdout).toBe('outdated .agents/skills/smokejumper (0.1.0 < 0.2.0)\noutdated .claude/skills/smokejumper (0.1.0 < 0.2.0)\n');
  });

  it('prints modified for an edited copy, and exits 0', async () => {
    const s = await setup();
    await install(s);
    await writeFile(join(s.project, '.claude/skills/smokejumper/SKILL.md'), 'mine\n');
    const r = await status(s);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('current .agents/skills/smokejumper\nmodified .claude/skills/smokejumper\n');
  });

  it.each([
    ['0.2.0', '0.2.0', '(0.2.0, another build)'],
    ['0.3.0', '0.2.0', '(0.3.0 != 0.2.0)'],
    ['0.9.0', '0.10.0', '(0.9.0 < 0.10.0)'],
  ])('words the version detail for installed %s and bundled %s', async (installed, bundled, detail) => {
    const s = await setup();
    await install(s, { agent: 'claude' }, { ...s.deps, version: installed });
    await setSource(s, '# s2\n');
    const r = await status(s, {}, { ...s.deps, version: bundled });
    expect(r.stdout).toBe(`missing .agents/skills/smokejumper\noutdated .claude/skills/smokejumper ${detail}\n`);
  });

  it('lists a home copy only when it exists', async () => {
    const s = await setup();
    expect((await status(s)).stdout).toBe('missing .agents/skills/smokejumper\nmissing .claude/skills/smokejumper\n');

    await install(s, { agent: 'claude', global: true });
    const r = await status(s);
    expect(r.stdout).toBe(`missing .agents/skills/smokejumper\nmissing .claude/skills/smokejumper\ncurrent ${s.home}/.claude/skills/smokejumper\n`);
  });

  it('lists no home rows without a home variable', async () => {
    const s = await setup();
    await install(s, { agent: 'claude', global: true });
    const r = await status(s, {}, s.deps, {});
    expect(r.stdout).toBe('missing .agents/skills/smokejumper\nmissing .claude/skills/smokejumper\n');
  });

  it('lists a copy once when the home directory is the project root', async () => {
    const s = await setup();
    await install(s, { agent: 'claude' });
    const r = await status(s, {}, s.deps, { HOME: s.project });
    expect(r.stdout).toBe('missing .agents/skills/smokejumper\ncurrent .claude/skills/smokejumper\n');
  });

  it('names an old smokejumper-review folder as obsolete after the skill lines', async () => {
    const s = await setup();
    await mkdir(join(s.project, '.agents/skills/smokejumper-review'), { recursive: true });
    const r = await status(s);
    expect(r.stdout).toBe(
      'missing .agents/skills/smokejumper\nmissing .claude/skills/smokejumper\nobsolete .agents/skills/smokejumper-review (merged into smokejumper; delete it yourself)\n',
    );
  });

  it('--json prints one document', async () => {
    const s = await setup();
    const r = await status(s, { json: true });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toEqual({
      version: '0.2.0',
      skills: [
        { skill: 'smokejumper', agent: 'agents', scope: 'project', path: '.agents/skills/smokejumper', state: 'missing', installedVersion: null },
        { skill: 'smokejumper', agent: 'claude', scope: 'project', path: '.claude/skills/smokejumper', state: 'missing', installedVersion: null },
      ],
      obsolete: [],
      commands: [], // 0.4: the commands of the package; this source folder has none
      agents: [], // 0.8: the same for its agent
    });
  });

  it('--json carries the home copy, the installed version and the obsolete folders', async () => {
    const s = await setup();
    await install(s, { agent: 'claude', global: true }, { ...s.deps, version: '0.1.0' });
    await mkdir(join(s.project, '.claude/skills/smokejumper-review'), { recursive: true });
    const doc = JSON.parse((await status(s, { json: true })).stdout) as { skills: unknown[]; obsolete: unknown[] };
    expect(doc.skills.at(-1)).toEqual({
      skill: 'smokejumper',
      agent: 'claude',
      scope: 'home',
      path: `${s.home}/.claude/skills/smokejumper`,
      state: 'current',
      installedVersion: '0.1.0',
    });
    expect(doc.obsolete).toEqual(['.claude/skills/smokejumper-review']);
  });

  it('exits 2 when the package has no skills', async () => {
    const s = await setup();
    const sourceDir = join(s.sourceDir, 'missing');
    const r = await status(s, {}, { sourceDir, version: '0.2.0' });
    expect(r).toEqual({ code: 2, stdout: '', stderr: `error: no bundled skills at ${sourceDir}\n` });
  });
});

describe('the registered commands', () => {
  it('pass their flags on', async () => {
    const s = await setup();
    const f = fakeIo(s.project, { HOME: s.home });
    const code = await programWith((program, io, setCode) => register(program, io, setCode, s.deps), f.io).run([
      'skills', 'install', '--agent', 'claude', '--dry-run', '--cwd', s.project,
    ]);
    expect(code).toBe(0);
    expect(f.stdout()).toBe('would install .claude/skills/smokejumper\n');
    expect(f.stderr()).toBe('');
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('pass --json to status', async () => {
    const s = await setup();
    const f = fakeIo(s.project, { HOME: s.home });
    const code = await programWith((program, io, setCode) => register(program, io, setCode, s.deps), f.io).run(['skills', 'status', '--json']);
    expect(code).toBe(0);
    expect(JSON.parse(f.stdout()).version).toBe('0.2.0');
  });
});

describe('runCli on the skills command', () => {
  it('lists the options of the subcommand after an unknown flag', async () => {
    const s = await setup();
    const f = fakeIo(s.project);
    expect(await runCli(['skills', 'install', '--bogus'], f.io)).toBe(2);
    expect(f.stderr()).toContain("error: unknown option '--bogus'\n");
    expect(f.stderr()).toContain(
      'accepted options for skills install: --agent <name>, --global, --force, --dry-run, -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose\n',
    );
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('lists the subcommands after an unknown one', async () => {
    const s = await setup();
    const f = fakeIo(s.project);
    expect(await runCli(['skills', 'frob'], f.io)).toBe(2);
    expect(f.stderr()).toBe(
      "error: unknown command 'frob'\naccepted options for skills: -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose\naccepted commands for skills: install, status\n",
    );
  });

  it('prints the group help for a bare skills', async () => {
    const s = await setup();
    const f = fakeIo(s.project);
    expect(await runCli(['skills'], f.io)).toBe(0);
    expect(f.stderr().startsWith('Usage: smokejumper skills [options] [command]\n')).toBe(true);
    expect(f.stdout()).toBe('');
  });

  it('still names only the top-level command for an unknown flag of a plain command', async () => {
    const s = await setup();
    const f = fakeIo(s.project);
    expect(await runCli(['init', '--bogus'], f.io)).toBe(2);
    expect(f.stderr()).toContain('accepted options for init: --framework <name>, --print-config, --ci, --on <pull_request|push>, -V, --version');
    expect(f.stderr()).not.toContain('accepted commands');
  });
});
