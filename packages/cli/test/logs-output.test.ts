import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { register as registerLogs } from '../src/commands/logs';
import { orderPasses } from '../src/log/read';
import { runCli } from '../src/program';
import { fakeIo, programWith } from './fake-io';
import { T0, START, RUN, passEnd, lines, SHOW_ID, SHOW_LINES, logFolder, runLogs, LIST_FILES, raw0 } from './logs-shared';

describe('smokejumper logs holds its output and its time to the size of the log, not to what one value makes of it', () => {
  /** a log line written by hand: logLine cuts a text at 500 characters, and a log that was edited is not cut */
  const raw = (at: number, event: Record<string, unknown>): string =>
    `${JSON.stringify({ log: 'smokejumper', v: 1, t: new Date(T0 + at * 1000).toISOString(), ...event })}\n`;
  const CUT = `/${'a'.repeat(198)}…`;

  it('show cuts a long route to 200 characters, so the table is not rows times the longest route', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => raw(i + 1, { ...passEnd('/p', 375, 5), route: `/${'a'.repeat(100_000)}` }));
    const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), ...rows, raw(50, { ...passEnd('/short', 1440, 7) })] });
    const r = await runLogs(['show'], dir);
    expect(r.code).toBe(0);
    const table = r.out.split('\n').filter((l) => /^\d\d:\d\d:\d\d /.test(l));
    expect(table).toHaveLength(41);
    expect(table[0]).toBe(`22:15:01  ${CUT}  375    page  0         0.0s`);
    expect(table[40]).toBe(`22:15:50  /short${' '.repeat(200 - '/short'.length)}  1440   page  0         0.0s`);
    expect(r.out.length).toBeLessThan(41 * 260);
  });

  it('a route of exactly 200 characters is printed whole and one of 201 is cut', async () => {
    const at200 = `/${'b'.repeat(199)}`;
    const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), raw(1, { ...passEnd('/x', 375, 5), route: at200 }), raw(2, { ...passEnd('/x', 375, 5), route: `${at200}c` })] });
    const r = await runLogs(['show'], dir);
    expect(r.out).toContain(`22:15:01  ${at200}  375`);
    expect(r.out).toContain(`22:15:02  /${'b'.repeat(198)}…  375`);
  });

  it('list cuts a long command and target to 200 characters', async () => {
    const files = Object.fromEntries(
      ['20261219-000001-0001', '20261219-000002-0002', '20261219-000003-0003'].map((id) => [
        id,
        [raw(0, { ...START, command: `r${'u'.repeat(9000)}` }), raw(0, { ...RUN, baseURL: `http://h/${'p'.repeat(9000)}` }), raw(1, { event: 'end', exitCode: 0, ms: 800, passes: 1 })],
      ]),
    );
    const { dir } = await logFolder(files);
    const r = await runLogs(['list'], dir);
    expect(r.code).toBe(0);
    const rows = r.out.split('\n').filter((l) => l !== '');
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row.length).toBeLessThan(200 + 330);
    expect(rows[1]).toContain(`${`r${'u'.repeat(198)}…`}  0     0.8s  1       http://h/${'p'.repeat(190)}…`);
  });

  it('show prints a log of 300000 rows (the widths are not found by spreading the rows into one call)', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), '{"event":"pass-end"}\n'.repeat(300_000)] });
    const r = await runLogs(['show'], dir);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out.split('\n').filter((l) => l.startsWith('-  '))).toHaveLength(300_000);
  });

  it('a record nested deeper than 3 levels is skipped and counted, in show and show --json', async () => {
    const nest = (depth: number): string => `${'['.repeat(depth)}${']'.repeat(depth)}`;
    const warning = (text: string, deep: string): string => `{"log":"smokejumper","v":1,"event":"warning","text":"${text}","deep":${deep}}\n`;
    const { dir } = await logFolder({
      [SHOW_ID]: [
        raw(0, START),
        // the record is level 1: an array in an object in an array is level 3 and is read, one more is not
        warning('within', '{"a":[1]}'),
        warning('over', '[[[1]]]'),
        warning('bomb', nest(3000)),
        raw(1, passEnd('/a', 375, 5)),
      ],
    });
    const json = await runLogs(['show', '--json'], dir);
    expect(json.code).toBe(0);
    expect(json.err).toBe(`warning: 2 lines of ${SHOW_ID} could not be read\n`);
    expect(json.out.length).toBeLessThan(5000);
    const data = JSON.parse(json.out) as { warnings: Array<{ text: string; deep: unknown }>; passes: unknown[] };
    expect(data.warnings.map((w) => w.text)).toEqual(['within']);
    expect(data.warnings[0]?.deep).toEqual({ a: [1] });
    expect(data.passes).toHaveLength(1);
    const text = await runLogs(['show'], dir);
    expect(text.out).toContain('1 warnings, 0 errors');
  });

  it('a bracket inside a string does not count as nesting', async () => {
    const line = `{"log":"smokejumper","v":1,"event":"warning","text":"${'[{'.repeat(50)}\\"${']'.repeat(10)}"}\n`;
    const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), line] });
    const r = await runLogs(['show', '--json'], dir);
    expect(r.err).toBe('');
    expect((JSON.parse(r.out) as { warnings: unknown[] }).warnings).toHaveLength(1);
  });

  it('--route does not match a route longer than 500 characters (the longest the writer writes), and matches one of exactly 500', async () => {
    const at500 = `/${'a'.repeat(499)}`;
    const { dir } = await logFolder({
      [SHOW_ID]: [raw(0, START), raw(1, { ...passEnd('/x', 375, 5), route: at500 }), raw(2, { ...passEnd('/x', 375, 5), route: `${at500}a` }), raw(3, passEnd('/short', 375, 5))],
    });
    const routeLengths = async (glob: string): Promise<number[]> => {
      const r = await runLogs(['show', '--json', '--route', glob], dir);
      return (JSON.parse(r.out) as { passes: Array<{ route: string }> }).passes.map((p) => p.route.length);
    };
    expect(await routeLengths('/**')).toEqual([500, 6]);
    // control: without the flag all three passes are there
    const all = await runLogs(['show', '--json'], dir);
    expect((JSON.parse(all.out) as { passes: unknown[] }).passes).toHaveLength(3);
  });

  describe('--route is a glob the matcher can answer in bounded time (exit 2 before any log is read)', () => {
    const REFUSED = (glob: string): string => `error: --route allows at most 2 runs of * (** is one run) and none of ( ) { } [ ] \\ (got "${glob}")\n`;
    // each shape was measured on a route of a hundred characters or fewer to take seconds to hours: stars that can each give back, groups, alternations
    it.each([
      ['three runs of **', '/**a**a**b'],
      ['one ** and three single *', '/**/a*a*a*b'],
      ['three single * with ?', '/?*?*?*c'],
      ['an extglob that repeats', '*(a*)b'],
      ['a group that repeats', '(a|aa)+b'],
      ['braces that repeat', '{a,aa}{a,aa}{a,aa}b'],
      ['a bracket class that repeats (32 s on 4 repeats)', '[a]+[a]+[a]+[a]+b'],
      ['a backslash, which hides a character from the check', 'a\\+b'],
    ])('refuses %s: %s', async (_name, glob) => {
      const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
      const r = await runLogs(['show', '--route', glob], dir);
      expect(r.code).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).toBe(REFUSED(glob));
    });

    it('refuses a glob over 200 characters', async () => {
      const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
      const r = await runLogs(['show', '--route', `/${'a'.repeat(200)}`], dir);
      expect(r.code).toBe(2);
      expect(r.err).toBe('error: --route must be at most 200 characters (got 201)\n');
    });

    it('is read before the log folder is looked at, as every flag is', async () => {
      const root = await makeTempDir('sj-logs-');
      const r = await runLogs(['show', '--route', '/**a**a**b'], join(root, 'not-there'));
      expect(r.code).toBe(2);
      expect(r.err).toBe(REFUSED('/**a**a**b'));
    });

    it('prints the glob as plain text in the refusal', async () => {
      const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
      const r = await runLogs(['show', '--route', '(\u001b[31m\u009b\u202e'], dir);
      expect(r.code).toBe(2);
      expect(r.err).not.toMatch(/[\u001b\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    });

    it('still filters with a glob of two runs of * (the control of the refusals), over many long routes', async () => {
      const long = `/${'a'.repeat(499)}`;
      const rows = Array.from({ length: 300 }, (_, i) => raw(i + 1, { ...passEnd('/x', 375, 5), route: long }));
      const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), ...rows, raw(400, passEnd('/p/1', 375, 5))] });
      const routes = async (glob: string): Promise<string[]> => {
        const r = await runLogs(['show', '--json', '--route', glob], dir);
        expect(r.code).toBe(0);
        return (JSON.parse(r.out) as { passes: Array<{ route: string }> }).passes.map((p) => p.route);
      };
      // two runs, a literal that is in every long route and a letter that is in none: all of the work, no match
      expect(await routes('/*a*b')).toEqual([]);
      expect(await routes('**/p/*')).toEqual(['/p/1']);
      expect(await routes('/**a*')).toHaveLength(300);
    });

    it('orderPasses itself refuses such a glob, so a caller that skipped the check cannot hang', () => {
      expect(() => orderPasses([{ event: 'pass-end', route: '/a' }], { route: '/**a**a**b' })).toThrow(/--route allows at most 2 runs/);
    });
  });
});

describe('smokejumper logs writes a table in pieces and keeps the columns of a number a number', () => {
  const WIDE = 'w'.repeat(300);

  /** runLogs, also recording the length of each piece written to stdout */
  async function runLogsChunks(args: string[], dir: string) {
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    const pieces: number[] = [];
    const io = {
      ...f.io,
      out: (t: string): void => {
        pieces.push(t.length);
        f.io.out(t);
      },
    };
    const code = await programWith(registerLogs, io).run(['logs', ...args]);
    return { code, out: f.stdout(), err: f.stderr(), pieces };
  }

  it('a row with a 300-character value in every column, among 20000 empty rows, makes no row wider than the cells and no piece larger than 200 KB', async () => {
    const wide = `${JSON.stringify({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:01.000Z', event: 'pass-end', route: `/${WIDE}`, width: WIDE, kind: WIDE, findings: WIDE, ms: 5 })}\n`;
    const rows = 20_000;
    const { dir } = await logFolder({ [SHOW_ID]: [wide, '{"event":"pass-end"}\n'.repeat(rows)] });
    const r = await runLogsChunks(['show'], dir);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    // the wide row: the route is cut at 200, the kind at 16, a width and a finding count that are not numbers are `-`
    expect(r.out).toContain(`22:15:01  /${'w'.repeat(198)}…  -${' '.repeat(4)}  ${'w'.repeat(15)}…  -${' '.repeat(7)}  0.0s\n`);
    // each of the 20001 rows is 8 + 200 + 5 + 16 + 8 + a duration, joined by five gaps of two: under 260 characters
    expect(r.out.length).toBeLessThan((rows + 1) * 260);
    expect(r.pieces.reduce((widest, n) => Math.max(widest, n), 0)).toBeLessThan(200_000);
    expect(r.pieces.length).toBeGreaterThan(10);
  });

  describe('backpressure: the next piece waits until the reader has taken the last one', () => {
    /** A reader that takes what is written only when asked to drain, and never lets a write start while a drain is under way. */
    async function runSlowReader(args: string[], dir: string, withDrain: boolean) {
      const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
      let waiting = 0;
      let peakWaiting = 0;
      let drains = 0;
      let draining = false;
      let writesWhileDraining = 0;
      const io = {
        ...f.io,
        out: (t: string): void => {
          if (draining) writesWhileDraining += 1;
          waiting += t.length;
          peakWaiting = Math.max(peakWaiting, waiting);
          f.io.out(t);
        },
        ...(withDrain
          ? {
              drained: async (): Promise<void> => {
                drains += 1;
                draining = true;
                // the reader takes its time: a macrotask later, everything that was waiting is gone
                await new Promise<void>((resolve) => setImmediate(resolve));
                waiting = 0;
                draining = false;
              },
            }
          : {}),
      };
      const code = await programWith(registerLogs, io).run(['logs', ...args]);
      return { code, out: f.stdout(), err: f.stderr(), peakWaiting, drains, writesWhileDraining };
    }

    const manyRows = async () => {
      const wide = `${JSON.stringify({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:01.000Z', event: 'pass-end', route: `/${WIDE}`, width: 375, kind: 'page', findings: 1, ms: 5 })}\n`;
      return (await logFolder({ [SHOW_ID]: [wide, '{"event":"pass-end"}\n'.repeat(20_000)] })).dir;
    };

    it('logs show waits after each piece, so at most one piece is waiting, and prints the same text as without a reader that waits', async () => {
      const dir = await manyRows();
      const slow = await runSlowReader(['show'], dir, true);
      const free = await runSlowReader(['show'], dir, false);
      expect(slow.code).toBe(0);
      expect(slow.writesWhileDraining).toBe(0);
      // 20001 rows in pieces of 500 is 41 pieces after the head; each is waited for
      expect(slow.drains).toBeGreaterThanOrEqual(41);
      expect(slow.peakWaiting).toBeLessThan(200_000);
      expect(slow.out).toBe(free.out);
      // control: with no waiting, everything that was written is waiting at once, and it is far more than a piece
      expect(free.peakWaiting).toBe(free.out.length);
      expect(free.peakWaiting).toBeGreaterThan(1_000_000);
    });

    it('logs list waits after each piece too (a list of 1200 logs is three pieces)', async () => {
      const files = Object.fromEntries(
        Array.from({ length: 1200 }, (_, i) => [`20261219-${String(1000000 + i).slice(1)}-0001`, [raw0(0, { ...START, command: 'run' }), raw0(1, { event: 'end', exitCode: 0, ms: 800, passes: 1 })]]),
      );
      const { dir } = await logFolder(files);
      const slow = await runSlowReader(['list', '--limit', '1000'], dir, true);
      expect(slow.code).toBe(0);
      expect(slow.writesWhileDraining).toBe(0);
      expect(slow.drains).toBeGreaterThanOrEqual(2);
    });
  });

  it('a width and a finding count that are text print as - and a number prints as it is', async () => {
    const { dir } = await logFolder({
      [SHOW_ID]: [
        raw0(1, { ...passEnd('/a', 375, 5), width: '375', findings: '3' }),
        raw0(2, passEnd('/b', 1440, 5, { findings: 2 })),
      ],
    });
    const r = await runLogs(['show'], dir);
    const rows = r.out.split('\n').filter((l) => /^\d\d:\d\d:\d\d /.test(l));
    expect(rows).toEqual([
      '22:15:01  /a     -      page  -         0.0s',
      '22:15:02  /b     1440   page  2         0.0s',
    ]);
  });

  it('list and show print the same text when written in pieces (a list of 1200 logs crosses a piece)', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 1200 }, (_, i) => [`20261219-${String(1000000 + i).slice(1)}-0001`, [raw0(0, { ...START, command: 'run' }), raw0(1, { event: 'end', exitCode: 0, ms: 800, passes: 1 })]]),
    );
    const { dir } = await logFolder(files);
    const r = await runLogsChunks(['list', '--limit', '1000'], dir);
    expect(r.code).toBe(0);
    const rows = r.out.split('\n');
    expect(rows).toHaveLength(1002);
    expect(rows[0]).toBe('ID                    STARTED           COMMAND  EXIT  TIME  PASSES  TARGET');
    expect(rows[1]).toBe('20261219-001199-0001  2026-12-19 22:15  run      0     0.8s  1       -');
    expect(rows[1000]).toBe('20261219-000200-0001  2026-12-19 22:15  run      0     0.8s  1       -');
    expect(r.pieces.length).toBeGreaterThan(2);
  });
});

/** a log line written by hand, as `raw` of the describe above (logLine cuts texts, and a log that was edited is not cut) */
describe('smokejumper logs on a terminal (D340)', () => {
  const BOLD = (text: string): string => `\u001b[1m${text}\u001b[22m`;
  const DIM = (text: string): string => `\u001b[2m${text}\u001b[22m`;

  async function onTty(args: string[], dir: string, env: Record<string, string | undefined> = {}) {
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir, ...env });
    f.io.stdoutIsTTY = true;
    const code = await programWith(registerLogs, f.io).run(['logs', ...args]);
    return { code, out: f.stdout(), err: f.stderr() };
  }

  it('list writes the table head in bold and the rows as they are, with the columns where they are on a pipe', async () => {
    const { dir } = await logFolder(LIST_FILES());
    const tty = await onTty(['list'], dir);
    const pipe = await runLogs(['list'], dir);
    const [head, ...rows] = tty.out.split('\n');
    expect(head).toBe(BOLD('ID                    STARTED           COMMAND  EXIT  TIME    PASSES  TARGET'));
    expect(rows).toEqual(pipe.out.split('\n').slice(1));
    expect(tty.out.replace(/\u001b\[\d+m/g, '')).toBe(pipe.out);
  });

  it('show writes the table head in bold and a skipped duration dim, and nothing else changes', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const tty = await onTty(['show'], dir);
    const pipe = await runLogs(['show'], dir);
    const out = tty.out.split('\n');
    expect(out[5]).toBe(BOLD('TIME      ROUTE      WIDTH  KIND  FINDINGS  DURATION'));
    expect(out[9]).toBe(`22:15:04  /p/2       1440   page  0         ${DIM('skipped')}`);
    expect(out[6]).toBe('22:15:01  /checkout  375    page  1         1.5s');
    expect(tty.out.replace(/\u001b\[\d+m/g, '')).toBe(pipe.out);
  });

  it('a route called skipped is not dimmed: only the duration cell is', async () => {
    const lineSet = lines([[0, START], [0, RUN], [1, passEnd('skipped', 375, 900)]]);
    const { dir } = await logFolder({ [SHOW_ID]: lineSet });
    const tty = await onTty(['show'], dir);
    expect(tty.out).toContain('22:15:01  skipped  375');
    expect(tty.out).not.toContain(DIM('skipped'));
  });

  it.each([
    ['NO_COLOR', { NO_COLOR: '1' }, ['show']],
    ['SMOKEJUMPER_PLAIN', { SMOKEJUMPER_PLAIN: '1' }, ['show']],
    ['CI', { CI: 'true' }, ['show']],
    ['--json', {}, ['show', '--json']],
    ['NO_COLOR', { NO_COLOR: '1' }, ['list']],
    ['SMOKEJUMPER_PLAIN', { SMOKEJUMPER_PLAIN: '1' }, ['list']],
    ['CI', { CI: 'true' }, ['list']],
    ['--json', {}, ['list', '--json']],
  ] as const)('with %s on a terminal %j the output of %j holds no escape sequence', async (_name, env, args) => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const tty = await onTty([...args], dir, env);
    expect(tty.code).toBe(0);
    expect(tty.out).not.toContain('\u001b');
    // control: the same command with none of them does colour
    expect((await onTty([...args.filter((a) => a !== '--json')], dir)).out).toContain('\u001b[1m');
  });

  it('FORCE_COLOR does not colour a pipe', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const pipe = await runLogs(['show'], dir, { FORCE_COLOR: '1' });
    expect(pipe.out).not.toContain('\u001b');
  });
});

describe('smokejumper logs through the program', () => {
  it('an unknown flag exits 2 and lists the accepted options', async () => {
    const { dir } = await logFolder();
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'show', '--bogus'], f.io)).toBe(2);
    expect(f.stderr()).toContain("error: unknown option '--bogus'\n");
    expect(f.stderr()).toContain('accepted options for logs show: --sort <key>, --route <glob>, --slowest <n>, --json, -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose\n');
    expect(f.stdout()).toBe('');
  });

  it('a mistyped subcommand exits 2 and lists the accepted commands', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'shwo'], f.io)).toBe(2);
    expect(f.stderr()).toContain('accepted commands for logs: list, show\n');
    expect(f.stdout()).toBe('');
  });

  // F17: `logs bogus` runs the default command `list`, whose excess-argument error named `list`, a word the user did not type
  it('an unknown word after logs is an unknown command, in the words of every other group (spec, skills)', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'bogus'], f.io)).toBe(2);
    expect(f.stderr()).toBe(
      "error: unknown command 'bogus'\naccepted options for logs: -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose\naccepted commands for logs: list, show\n",
    );
    expect(f.stdout()).toBe('');
  });

  it('a word after an explicit list is refused too and the logs are not listed', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'list', 'bogus'], f.io)).toBe(2);
    expect(f.stderr()).toContain("error: too many arguments for 'list'. Expected 0 arguments but got 1: bogus.\n");
    expect(f.stdout()).toBe('');
  });

  it('a bare logs still lists (control)', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs'], f.io)).toBe(0);
    expect(f.stdout()).toContain(SHOW_ID);
  });

  it('writes no log of its own', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'list'], f.io)).toBe(0);
    expect(await runCli(['logs', 'show'], f.io)).toBe(0);
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(dir)).toEqual([`${SHOW_ID}.jsonl`]);
  });
});
