import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { Io } from '../src/io';
import { withSession } from '../src/session';
import { fakeIo, type FakeIo } from './fake-io';

/** The bytes agents and CI read (D340): the plain lines are the contract of the skill and the action. */

let logDir = '';
beforeAll(async () => {
  logDir = join(await makeTempDir('sj-plain-'), 'logs');
});

let fake: FakeIo;

/** fakeIo(cwd, env) whose io also has stderrIsTTY: tty !== undefined, stderrColumns: () => tty?.columns and stderrRows: () => tty?.rows */
function ttyIo(env: Record<string, string | undefined>, tty?: { columns?: number; rows?: number }): Io {
  fake = fakeIo('/work/project', { CI: '', SMOKEJUMPER_LOG_DIR: logDir, ...env });
  fake.io.stderrIsTTY = tty !== undefined;
  fake.io.stderrColumns = () => tty?.columns;
  fake.io.stderrRows = () => tty?.rows;
  return fake.io;
}

const LINES = [
  'warning: /a@375: page stalled\n',
  '[12/42] /checkout@375 2 findings 1.8s\n',
  'round 2: 14 new pages\n',
  'crawling signed in as "user"\n',
  'smokejumper FAIL (exit 1): 14 routes at 3 screen sizes = 42 checks, plus 2 user journeys (2 passed); 9 findings (7 fail the run, 1 suppressed, 0 baseline)\n',
  '  [high] overflow /products@375: Text is clipped\n',
  'shareable copy: /app/.smokejumper/runs/20261203-153012-a1b2/smokejumper-20261203-153012-a1b2.html\n',
  'report: /app/.smokejumper/runs/20261203-153012-a1b2/report.html\n',
];

const ESCAPE = /\u001b/;
const SGR = /\u001b\[[0-9;]*m/g;

const PLAIN_CASES = [
  // [name, env, the TTY (undefined: stderr is a pipe), flags]
  ['not a TTY', {}, undefined, {}],
  ['a TTY in CI', { CI: 'true' }, {}, {}],
  ['a TTY in CI with FORCE_COLOR', { CI: 'true', FORCE_COLOR: '1' }, {}, {}],
  ['FORCE_COLOR and no TTY', { FORCE_COLOR: '1' }, undefined, {}],
  ['SMOKEJUMPER_PLAIN on a TTY', { SMOKEJUMPER_PLAIN: '1' }, {}, {}],
  ['SMOKEJUMPER_PLAIN and FORCE_COLOR on a TTY', { SMOKEJUMPER_PLAIN: '1', FORCE_COLOR: '1' }, {}, {}],
  ['a TTY 30 columns wide', {}, { columns: 30 }, {}],
  ['a TTY 5 rows high', {}, { rows: 5 }, {}],
  ['--json on a TTY', {}, {}, { json: true }],
  ['--quiet on a TTY', {}, {}, { quiet: true }],
] as const;

describe('the plain lines', () => {
  it.each(PLAIN_CASES)('%s: every line reaches stderr unchanged, with no escape', async (_name, env, tty, opts) => {
    await withSession(ttyIo(env, tty), opts, 'run', async (s) => {
      for (const line of LINES) s.io.err(line);
      return 1;
    });
    expect(fake.stderr()).toBe(LINES.join(''));
    expect(fake.stderr()).not.toMatch(ESCAPE);
  });

  it('a TTY of exactly the minimum size is rich (the boundary of the two plain rows above)', async () => {
    await withSession(ttyIo({}, { columns: 40, rows: 8 }), {}, 'run', async (s) => {
      s.io.err(LINES[0] as string);
      return 0;
    });
    expect(fake.stderr()).toBe('\u001b[33mwarning:\u001b[39m /a@375: page stalled\n');
  });
});

describe('the styled lines', () => {
  it('on a TTY outside CI the warning line is coloured (positive control) and the report line is still the same bytes', async () => {
    await withSession(ttyIo({}, {}), {}, 'run', async (s) => {
      for (const line of LINES) s.io.err(line);
      return 1;
    });
    const out = fake.stderr();
    expect(out).toContain('\u001b[33mwarning:\u001b[39m /a@375: page stalled\n');
    expect(out).toContain('\u001b[2mround 2:\u001b[22m 14 new pages\n');
    // the last two lines, the copy and the report, are the same bytes in the rich layout
    expect(out.endsWith(LINES.slice(-2).join(''))).toBe(true);
    expect(LINES.slice(-2).join('')).not.toMatch(ESCAPE);
    // colour only adds escape codes: the text is the plain lines
    expect(out.replace(SGR, '')).toBe(LINES.join(''));
  });

  it('puts a line written in pieces together before it styles it', async () => {
    await withSession(ttyIo({}, {}), {}, 'run', async (s) => {
      s.io.err('warn');
      s.io.err('ing: slow\nerror: no ');
      s.io.err('config\n');
      return 2;
    });
    expect(fake.stderr()).toBe('\u001b[33mwarning:\u001b[39m slow\n\u001b[31merror:\u001b[39m no config\n');
  });

  it('in rich layout a last write with no line end still reaches stderr', async () => {
    await withSession(ttyIo({}, {}), {}, 'run', async (s) => {
      s.io.err('warning: a\n');
      s.io.err('half a line');
      return 0;
    });
    expect(fake.stderr()).toBe('\u001b[33mwarning:\u001b[39m a\nhalf a line');
  });

  it('in rich layout a held last line that starts like a warning is written as it is, not styled', async () => {
    await withSession(ttyIo({}, {}), {}, 'run', async (s) => {
      s.io.err('warning: not finished');
      return 0;
    });
    expect(fake.stderr()).toBe('warning: not finished');
  });

  it('control: the same body in plain layout gives exactly the bytes written', async () => {
    await withSession(ttyIo({ SMOKEJUMPER_PLAIN: '1' }, {}), {}, 'run', async (s) => {
      s.io.err('warning: a\n');
      s.io.err('half a line');
      return 0;
    });
    expect(fake.stderr()).toBe('warning: a\nhalf a line');
  });

  it('styles the error line the session prints for a command that throws, and returns exit 2', async () => {
    const code = await withSession(ttyIo({}, {}), {}, 'run', async () => {
      throw new Error('boom');
    });
    expect(code).toBe(2);
    expect(fake.stderr()).toBe('\u001b[31merror:\u001b[39m unexpected failure: boom\n');
  });
});
