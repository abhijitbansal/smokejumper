// FLAG_REFERENCE: the report may keep only what a row allows of a flag, so every option of `run`, `crawl` and `baseline` and every
// global option has a row and a row names an option that exists. The options are read from the real program, never from the table.
// `givenFlags` lists what the user typed and not what Commander defaulted.
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { prepareCrawl } from '../src/commands/crawl';
import { prepareRun } from '../src/commands/run';
import { FLAG_REFERENCE } from '../src/flag-reference';
import { givenFlags, type GivenFlag } from '../src/given-flags';
import { buildProgram } from '../src/program';
import { fakeIo } from './fake-io';
import { writeFiles } from './git-repo';
import { configYaml } from './helpers';

const program = buildProgram(fakeIo('/tmp').io, () => {});
const command = (name: string): Command => {
  const found = program.commands.find((c) => c.name() === name);
  if (found === undefined) throw new Error(`no command ${name}`);
  return found;
};

/** `--version` and `--help` end the command before a run starts, and Commander adds the second to every command. */
const ENDS_THE_COMMAND = new Set(['--version', '--help']);
const longOf = (c: Command): string[] => c.options.map((o) => o.long ?? o.flags).filter((f) => !ENDS_THE_COMMAND.has(f));
const argumentsOf = (c: Command): string[] => c.registeredArguments.map((a) => `<${a.name()}>`);

/** every option of the program and of the three commands that make a run, and the arguments of those commands */
const EXPECTED = [...new Set([...longOf(program), ...['run', 'crawl', 'baseline'].flatMap((n) => [...longOf(command(n)), ...argumentsOf(command(n))])])];

describe('FLAG_REFERENCE', () => {
  it('has a row for every option of run, crawl and baseline, the global ones and the address of crawl', () => {
    const rows = new Set(FLAG_REFERENCE.map((r) => r.flag));

    expect(EXPECTED.filter((flag) => !rows.has(flag))).toEqual([]);
  });

  it('has no row for a flag that no command has', () => {
    expect(FLAG_REFERENCE.map((r) => r.flag).filter((flag) => !EXPECTED.includes(flag))).toEqual([]);
  });

  it('has one row per flag', () => {
    const flags = FLAG_REFERENCE.map((r) => r.flag);

    expect(flags.filter((f, i) => flags.indexOf(f) !== i)).toEqual([]);
    // positive control: the oracle is not empty, and it holds the flags the design names
    expect(EXPECTED).toEqual(expect.arrayContaining(['--config', '--cwd', '--base-url', '<url>', '--crawl', '--no-model']));
  });

  it('keeps nothing of a path or an address but its origin, and only that a config or a folder was named', () => {
    const row = (flag: string) => FLAG_REFERENCE.find((r) => r.flag === flag);

    expect(row('--config')).toMatchObject({ report: 'set', elsewhere: 'none' });
    expect(row('--cwd')).toMatchObject({ report: 'set', elsewhere: 'none' });
    expect(row('--base-url')).toMatchObject({ report: 'origin' });
    expect(row('<url>')).toMatchObject({ report: 'origin' });
    expect(row('--crawl')).toMatchObject({ report: 'origin' });
  });

  it('lets a crawl of another site store only flags that name nothing of the project', () => {
    const same = FLAG_REFERENCE.filter((r) => r.elsewhere === 'same').map((r) => r.flag);

    expect(same).toEqual(['--quiet', '--verbose', '--dev-server', '--lighthouse', '--json', '--no-model', '--no-judge', '<url>', '--max-pages', '--viewports', '--ignore-robots']);
  });
});

/** The flags the real program gives an action for `argv`: the hook runs just before the action, after Commander has parsed. */
async function given(argv: string[]): Promise<GivenFlag[]> {
  let seen: GivenFlag[] | undefined;
  const real = buildProgram(fakeIo('/tmp/nowhere-sj-flags').io, () => {});
  real.hook('preAction', (_this, action) => {
    seen = givenFlags(action);
    // the command is not run: a config is no part of this test
    throw new Error('stop');
  });
  await expect(real.parseAsync(argv, { from: 'user' })).rejects.toThrow('stop');
  return seen ?? [];
}

describe('givenFlags', () => {
  it('lists the flags typed, with their values, and not the defaults of Commander', async () => {
    const flags = await given(['--cwd', '/work/app', 'run', '--base-url', 'http://localhost:3000', '--no-model', '--tag', 'a', '--tag', 'b', '--dev-server']);

    expect(flags).toEqual([
      { flag: '--tag', value: ['a', 'b'] },
      { flag: '--base-url', value: 'http://localhost:3000' },
      { flag: '--dev-server', value: true },
      { flag: '--no-model', value: true },
      { flag: '--cwd', value: '/work/app' },
    ]);
  });

  it('lists nothing for a command line with no flag (control: --no-model and --no-judge default to true and are not listed)', async () => {
    expect(await given(['run'])).toEqual([]);
  });

  it('lists the address of crawl first, then its options', async () => {
    const flags = await given(['crawl', 'https://example.com/shop', '--max-pages', '5', '--quiet']);

    expect(flags).toEqual([
      { flag: '<url>', value: 'https://example.com/shop' },
      { flag: '--max-pages', value: '5' },
      { flag: '--quiet', value: true },
    ]);
  });

  it('lists the value of baseline --crawl and a switch of its own', async () => {
    expect(await given(['baseline', '--crawl', 'https://example.com', '--project', '--prune'])).toEqual([
      { flag: '--crawl', value: 'https://example.com' },
      { flag: '--project', value: true },
      { flag: '--prune', value: true },
    ]);
  });
});

describe('ExecuteArgs.flags', () => {
  const CONFIG = configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' });
  const SPEC = 'about:\n  route: /about\n  purpose: Who runs the shop.\n  status: approved\n';
  const TYPED: GivenFlag[] = [{ flag: '--spec', value: 'about' }, { flag: '--quiet', value: true }];

  async function project(): Promise<string> {
    const cwd = await makeTempDir('sj-flags-');
    writeFiles(cwd, { 'smokejumper.config.yaml': CONFIG, 'smokejumper/specs/specs.yaml': SPEC });
    return cwd;
  }

  it('carries the flags of a run exactly as they were given', async () => {
    const prepared = await prepareRun({ spec: 'about', quiet: true }, fakeIo(await project()).io, undefined, TYPED);

    expect(prepared).toMatchObject({ mode: 'run', flags: TYPED });
  });

  it('carries the flags of a crawl, the address included', async () => {
    const typed: GivenFlag[] = [{ flag: '<url>', value: 'http://127.0.0.1:2/' }, { flag: '--max-pages', value: '3' }];

    const prepared = await prepareCrawl('http://127.0.0.1:2/', { maxPages: '3' }, fakeIo(await project()).io, undefined, typed);

    expect(prepared).toMatchObject({ mode: 'crawl', flags: typed });
  });

  it('carries none when the command was called with none (control: a run without them has no flags key)', async () => {
    const prepared = await prepareRun({}, fakeIo(await project()).io);

    expect(prepared).toMatchObject({ mode: 'run' });
    expect(prepared).not.toHaveProperty('flags');
  });
});
