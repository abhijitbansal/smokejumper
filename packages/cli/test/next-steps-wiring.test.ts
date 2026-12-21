// How the next steps reach the person (design 2): after the command, on stderr, once; never on stdout; none in CI, with --json or
// --quiet, or after a usage error. Run through `runCli` with real commands that need no browser (`history`, `compare`, `runs`).
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { overflow, writeDays, type Day } from './compare-world';
import { shWords } from './next-steps-shell';

const THREE_DAYS: Day[] = [
  { day: 3, findings: [overflow(1)] },
  { day: 5, findings: [overflow(2)] },
  { day: 9, findings: [overflow(2), overflow(3)] },
];

async function cli(cwd: string, argv: string[], env: Record<string, string | undefined> = {}) {
  const f = fakeIo(cwd, { CI: '', ...env });
  const code = await runCli(argv, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const HISTORY_HINTS = [
  'next: LCP, CLS and transfer of one route, run by run: npx smokejumper history --route <route>',
  'next: see what changed between two of these runs: npx smokejumper compare',
  '',
].join('\n');

describe('the next steps of a command run through runCli', () => {
  it('print on stderr after the command, once each, and leave stdout as the command wrote it', async () => {
    const { cwd } = await writeDays(THREE_DAYS);

    const person = await cli(cwd, ['history']);
    const runner = await cli(cwd, ['history'], { CI: 'true' });

    expect(person.code).toBe(0);
    expect(person.stderr).toBe(HISTORY_HINTS);
    // the hints are not part of what the command wrote: stdout is the same with and without them
    expect(person.stdout).toBe(runner.stdout);
    expect(person.stdout.length).toBeGreaterThan(0);
    expect(person.stdout).not.toContain('next:');
  });

  it.each([
    ['CI set', ['history'], { CI: 'true' }],
    ['CI=1', ['history'], { CI: '1' }],
    ['--quiet', ['history', '--quiet'], {}],
    ['--json', ['history', '--json'], {}],
  ])('print nothing with %s (control: the same line prints them with CI empty)', async (_label, argv, env) => {
    const { cwd } = await writeDays(THREE_DAYS);

    const without = await cli(cwd, argv, env);
    const control = await cli(cwd, ['history'], { CI: '' });

    expect(without.code).toBe(0);
    expect(without.stderr).toBe('');
    expect(control.stderr).toBe(HISTORY_HINTS);
  });

  it('treat CI=0 and CI=false as not CI', async () => {
    const { cwd } = await writeDays(THREE_DAYS);

    for (const ci of ['0', 'false']) expect((await cli(cwd, ['history'], { CI: ci })).stderr).toBe(HISTORY_HINTS);
  });

  it('leave to the command the hints it has printed itself: a run marks them shown, and runCli adds none (control: unmarked prints them)', async () => {
    const { cwd } = await writeDays(THREE_DAYS);
    const marked = fakeIo(cwd, { CI: '' });
    marked.invocation.hintsShown = true;
    const unmarked = fakeIo(cwd, { CI: '' });

    await runCli(['history'], marked.io);
    await runCli(['history'], unmarked.io);

    expect(marked.stderr()).toBe('');
    expect(unmarked.stderr()).toBe(HISTORY_HINTS);
  });

  it('print nothing after a usage error (exit 2), whose message already names the fix', async () => {
    const { cwd } = await writeDays(THREE_DAYS);

    const r = await cli(cwd, ['history', '--limit', 'x']);

    expect(r.code).toBe(2);
    expect(r.stderr).not.toContain('next:');
  });

  it('print nothing after an unknown flag (commander error), and after --help', async () => {
    const { cwd } = await writeDays(THREE_DAYS);

    const flag = await cli(cwd, ['history', '--nope']);
    const help = await cli(cwd, ['history', '--help']);

    expect(flag.code).toBe(2);
    expect(flag.stderr).not.toContain('next:');
    expect(help.stderr).not.toContain('next:');
  });

  it('name the folder and the config the person gave, quoted for a shell, in every hint with a command', async () => {
    const { cwd } = await writeDays(THREE_DAYS);
    const parent = await makeTempDir('sj-wiring-parent-');
    const odd = join(parent, "it's a $(dir)");
    await mkdir(odd);
    await cp(cwd, odd, { recursive: true });

    const r = await cli(parent, ['history', '--cwd', odd]);

    const commands = r.stderr.split('\n').filter((l) => l !== '').map((l) => l.slice(l.indexOf(': npx ') + 2));
    expect(commands).toHaveLength(2);
    for (const command of commands) {
      // read back by a real shell: the folder comes out as the one argument that was typed
      const words = shWords(command.replace(/^npx smokejumper /, '').replace('<route>', 'ROUTE'));
      expect(words.at(-1)).toBe(odd);
      expect(words.at(-2)).toBe('--cwd');
    }
  });

  it('keep the config of the person out of a hint that never had one to carry (control: no --config, no --config in the command)', async () => {
    const { cwd } = await writeDays(THREE_DAYS);

    const r = await cli(cwd, ['history']);

    expect(r.stderr).not.toContain('--config');
    expect(r.stderr).not.toContain('--cwd');
  });

  it('end a plain compare with the report: line on stdout, and put the hint on stderr after it', async () => {
    const { cwd } = await writeDays(THREE_DAYS);

    const r = await cli(cwd, ['compare']);

    expect(r.stdout.trimEnd().split('\n').at(-1)).toMatch(/^report: /);
    expect(r.stderr).toBe('next: see the trend over more runs: npx smokejumper history\n');
  });
});
