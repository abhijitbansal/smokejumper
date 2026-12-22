import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runSkillsInstall, runSkillsStatus, type SkillsDeps, type SkillsInstallOptions } from '../src/commands/skills';
import { fakeIo } from './fake-io';

// S1 of the 0.4.0 security review: a folder of the project that is a link must not be written, deleted or read through (D397 (2)).

interface Setup {
  project: string;
  home: string;
  outside: string;
  deps: SkillsDeps;
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

async function setup(): Promise<Setup> {
  const dir = await makeTempDir('sj-linked-');
  const sourceDir = join(dir, 'source');
  const commandsDir = join(dir, 'commands-src');
  await mkdir(join(sourceDir, 'smokejumper'), { recursive: true });
  await writeFile(join(sourceDir, 'smokejumper', 'SKILL.md'), '# s\n');
  await mkdir(commandsDir);
  for (const name of ['crawl', 'qa']) await writeFile(join(commandsDir, `${name}.md`), `${name} one\n`);
  const project = join(dir, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(dir, 'home'));
  await mkdir(join(dir, 'outside'));
  return { project, home: join(dir, 'home'), outside: join(dir, 'outside'), deps: { sourceDir, commandsDir, version: '0.4.0' } };
}

/** Every file and folder under `dir` with its text, for a before and after comparison. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of (await readdir(dir, { recursive: true, withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(entry.parentPath, entry.name);
    found[path.slice(dir.length)] = entry.isFile() ? await readFile(path, 'utf8') : '<folder>';
  }
  return found;
}

/** Makes `<project>/<folder>` a link to `outside`, creating the real parents first. */
async function link(s: Setup, folder: string): Promise<void> {
  await mkdir(dirname(join(s.project, folder)), { recursive: true });
  await symlink(s.outside, join(s.project, folder));
}

async function install(s: Setup, options: SkillsInstallOptions = {}) {
  const f = fakeIo(s.project, { HOME: s.home });
  const code = await runSkillsInstall(options, f.io, s.deps);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

async function status(s: Setup, options: { json?: boolean } = {}) {
  const f = fakeIo(s.project, { HOME: s.home });
  const code = await runSkillsStatus(options, f.io, s.deps);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const FOLDERS = ['.claude', '.claude/commands', '.claude/skills', '.agents', '.agents/skills'];
/** The skill and the commands are left alone where a link is above them. A skill says what to do (F15: the link leads outside the project here). */
const WAY_OUT = ': remove the link, or point it inside the project, to install here';
const LINE: Record<string, string> = {
  '.claude': `skipped .claude/skills/smokejumper (.claude is a link; nothing read or written)${WAY_OUT}\nskipped .claude/commands (.claude is a link; nothing read or written)\n`,
  '.claude/commands': 'skipped .claude/commands (.claude/commands is a link; nothing read or written)\n',
  '.claude/skills': `skipped .claude/skills/smokejumper (.claude/skills is a link; nothing read or written)${WAY_OUT}\n`,
  '.agents': `skipped .agents/skills/smokejumper (.agents is a link; nothing read or written)${WAY_OUT}\n`,
  '.agents/skills': `skipped .agents/skills/smokejumper (.agents/skills is a link; nothing read or written)${WAY_OUT}\n`,
};

describe('skills install, a folder of the project that is a link', () => {
  for (const folder of FOLDERS) {
    for (const force of [false, true]) {
      it(`writes nothing through ${folder}${force ? ' with --force' : ''}, says it is skipped, and goes on with the others`, async () => {
        const s = await setup();
        await writeFile(join(s.outside, 'theirs.md'), 'theirs\n');
        await link(s, folder);
        const before = await snapshot(s.outside);
        const r = await install(s, { force });
        expect(r.code).toBe(0);
        expect(r.stderr).toBe('');
        expect(await snapshot(s.outside)).toEqual(before);
        for (const line of LINE[folder]!.split('\n').filter(Boolean)) expect(r.stdout).toContain(`${line}\n`);
        // each of the other targets is still written
        const written = (path: string): Promise<string> => readFile(join(s.project, path), 'utf8');
        if (!['.claude', '.claude/skills'].includes(folder)) expect(await written('.claude/skills/smokejumper/SKILL.md')).toBe('# s\n');
        if (!['.claude', '.claude/commands'].includes(folder)) expect(await written('.claude/commands/smokejumper-qa.md')).toBe('qa one\n');
        if (!['.agents', '.agents/skills'].includes(folder)) expect(await written('.agents/skills/smokejumper/SKILL.md')).toBe('# s\n');
      });
    }
  }

  it('deletes nothing through a linked .claude/commands, even a file that its marker names with the true hash', async () => {
    const s = await setup();
    await writeFile(join(s.outside, 'smokejumper-old.md'), 'old\n');
    await writeFile(join(s.outside, '.smokejumper.json'), JSON.stringify({ version: '0.3.0', commands: { 'smokejumper-old.md': sha('old\n') } }));
    await link(s, '.claude/commands');
    const r = await install(s, { force: true });
    expect(r.code).toBe(0);
    expect(await readFile(join(s.outside, 'smokejumper-old.md'), 'utf8')).toBe('old\n');
    expect(await readdir(s.outside)).toEqual(['.smokejumper.json', 'smokejumper-old.md']);
  });

  it('reads nothing through the link either: a dry run still says skipped and names the link', async () => {
    const s = await setup();
    await link(s, '.claude/commands');
    const r = await install(s, { dryRun: true });
    expect(r.stdout).toContain('skipped .claude/commands (.claude/commands is a link; nothing read or written)\n');
    expect(r.stdout).toContain('would install .claude/skills/smokejumper\n');
  });

  it('follows a link in the home directory, as the user chose it (--global)', async () => {
    const s = await setup();
    await symlink(s.outside, join(s.home, '.claude'));
    const r = await install(s, { global: true });
    expect(r.code).toBe(0);
    expect(await readFile(join(s.outside, 'skills/smokejumper/SKILL.md'), 'utf8')).toBe('# s\n');
    expect(await readFile(join(s.outside, 'commands/smokejumper-qa.md'), 'utf8')).toBe('qa one\n');
    expect(r.stdout).not.toContain('is a link');
  });
});

describe('skills status, a folder of the project that is a link', () => {
  it('reads nothing through the link: copies in the target that match the bundle are not "current"', async () => {
    const s = await setup();
    await writeFile(join(s.outside, 'smokejumper-qa.md'), 'qa one\n');
    await writeFile(join(s.outside, 'smokejumper-crawl.md'), 'crawl one\n');
    await link(s, '.claude/commands');
    const r = await status(s);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('linked .claude/commands (.claude/commands is a link; not read)\n');
    expect(r.stdout).not.toContain('current .claude/commands');
  });

  it('says linked for a skill under a linked .claude, in the text and in --json, and exits 0', async () => {
    const s = await setup();
    await link(s, '.claude');
    const text = await status(s);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain('linked .claude/skills/smokejumper (.claude is a link; not read)\n');
    expect(text.stdout).toContain('missing .agents/skills/smokejumper\n');
    const json = JSON.parse((await status(s, { json: true })).stdout) as { skills: Array<{ path: string; state: string }> };
    expect(json.skills.find((row) => row.path === '.claude/skills/smokejumper')?.state).toBe('linked');
  });
});
