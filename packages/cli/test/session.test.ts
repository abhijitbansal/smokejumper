import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunEvent } from '@smokejumper/core';
import { applyEnvHeaders, ConfigError, resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { logger } from '../src/commands/shared';
import { knownSecrets } from '../src/log/secrets';
import { addConfigSecrets, LOGGED_COMMANDS, withSession, type Session, type SessionDeps } from '../src/session';
import { cliVersion } from '../src/version';
import { fakeIo } from './fake-io';

const OWN_ID = '20261219-101500-0a1b';
const CANARY = 'canary-header-value-9d3f';

/** the lines of `<dir>/<id>.jsonl`, parsed, in order */
function events(dir: string, id: string): Array<Record<string, unknown>> {
  return readFileSync(join(dir, `${id}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** a `now` the test moves by hand */
function clock(startMs = 0): { now: () => number; advance: (ms: number) => void } {
  let at = startMs;
  return { now: () => at, advance: (ms) => void (at += ms) };
}

async function setup(env: Record<string, string | undefined> = {}): Promise<{ dir: string; fake: ReturnType<typeof fakeIo>; deps: SessionDeps; time: ReturnType<typeof clock> }> {
  const dir = join(await makeTempDir('sj-session-'), 'logs');
  const time = clock(Date.parse('2026-12-19T10:15:00Z'));
  return { dir, fake: fakeIo('/work/project', { CI: '', SMOKEJUMPER_LOG_DIR: dir, ...env }), deps: { now: time.now, newId: () => OWN_ID }, time };
}

describe('withSession', () => {
  it('lists the eight commands that write a log', () => {
    expect([...LOGGED_COMMANDS]).toEqual(['run', 'crawl', 'baseline', 'plan', 'review', 'analyze', 'auth from-chrome', 'auth login']);
  });

  describe('the user name in the name of a log with no run folder (D339, D409)', () => {
    const START = Date.UTC(2026, 11, 19, 22, 15, 0); // 2026-12-19T22:15:00Z
    const logNames = async (set: (s: Session) => void, deps: Partial<SessionDeps> = {}): Promise<string[]> => {
      const dir = join(await makeTempDir('sj-session-'), 'logs');
      const io = fakeIo('/work/project', { CI: '', SMOKEJUMPER_LOG_DIR: dir }).io;
      await withSession(io, {}, 'review', async (s) => {
        set(s);
        return 0;
      }, { now: clock(START).now, ...deps });
      return readdirSync(dir);
    };

    it('after setRunUser the log of a command with no run folder is named with the user name', async () => {
      const names = await logNames((s) => s.setRunUser('Pat.Tester'));
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/^20261219-221500-pat-tester-[0-9a-f]{4}\.jsonl$/);
    });

    it('the last setRunUser wins', async () => {
      const names = await logNames((s) => {
        s.setRunUser('First.User');
        s.setRunUser('Second.User');
      });
      expect(names[0]).toMatch(/^20261219-221500-second-user-[0-9a-f]{4}\.jsonl$/);
    });

    it.each([
      ['no call', (_s: Session) => {}],
      ['setRunUser(null), as runIdHost: false gives', (s: Session) => s.setRunUser(null)],
      ['a name with no letter or digit', (s: Session) => s.setRunUser('---')],
    ] as const)('with %s the log has the short name (control)', async (_name, set) => {
      expect(await logNames(set)).toEqual([expect.stringMatching(/^20261219-221500-[0-9a-f]{4}\.jsonl$/)]);
    });

    it('a newId given to withSession is used as it is, also after setRunUser', async () => {
      const names = await logNames((s) => s.setRunUser('Pat.Tester'), { newId: () => '20261219-221500-a1b2' });
      expect(names).toEqual(['20261219-221500-a1b2.jsonl']);
    });
  });

  it('writes start and end around the body and returns its code', async () => {
    const { dir, fake, deps, time } = await setup();
    const code = await withSession(fake.io, {}, 'review', async () => {
      time.advance(250);
      return 3;
    }, deps);
    expect(code).toBe(3);
    const lines = events(dir, OWN_ID);
    expect(lines.map((e) => e['event'])).toEqual(['start', 'end']);
    expect(lines[0]).toMatchObject({ command: 'review', tool: cliVersion(), node: process.version, cwd: '/work/project' });
    expect(lines[1]).toMatchObject({ exitCode: 3, ms: 250, passes: 0 });
  });

  it('prints what the body prints, byte for byte, and logs its warnings and errors', async () => {
    const { dir, fake, deps } = await setup();
    const code = await withSession(fake.io, {}, 'plan', async (s) => {
      s.io.err('warning: skipped /x: status 404\n');
      s.io.err('plan --pack: packed 2 routes\n');
      s.io.err('error: no route\nwarning: two lines in one call\nnot a prefix: warning: x\n');
      s.io.err('warning: no newline yet');
      return 0;
    }, deps);
    expect(code).toBe(0);
    expect(fake.stderr()).toBe('warning: skipped /x: status 404\nplan --pack: packed 2 routes\nerror: no route\nwarning: two lines in one call\nnot a prefix: warning: x\nwarning: no newline yet');
    const logged = events(dir, OWN_ID).filter((e) => e['event'] === 'warning' || e['event'] === 'error');
    expect(logged.map((e) => [e['event'], e['text']])).toEqual([
      ['warning', 'skipped /x: status 404'],
      ['error', 'no route'],
      ['warning', 'two lines in one call'],
    ]);
  });

  it('logs the same warning or error text once, whether it was printed or logged as an event, and a different text again', async () => {
    const { dir, fake, deps } = await setup();
    await withSession(fake.io, {}, 'run', async (s) => {
      s.io.err('warning: page /a is slow\n');
      s.io.err('warning: page /a is slow\n');
      // the report's warning list reaches the log as an event: the line printed above is the same text
      s.log.event({ event: 'warning', text: 'page /a is slow' });
      s.log.event({ event: 'warning', text: 'page /b is slow' });
      // the same words as an error are another event
      s.io.err('error: page /a is slow\n');
      s.log.event({ event: 'error', text: 'page /a is slow' });
      return 0;
    }, deps);
    // what is printed is not deduped: only the log is
    expect(fake.stderr()).toBe('warning: page /a is slow\nwarning: page /a is slow\nerror: page /a is slow\n');
    const logged = events(dir, OWN_ID).filter((e) => e['event'] === 'warning' || e['event'] === 'error');
    expect(logged.map((e) => [e['event'], e['text']])).toEqual([
      ['warning', 'page /a is slow'],
      ['warning', 'page /b is slow'],
      ['error', 'page /a is slow'],
    ]);
  });

  it('leaves the out of the caller as it is', async () => {
    const { fake, deps } = await setup();
    await withSession(fake.io, {}, 'review', async (s) => {
      s.io.out('report: /x\n');
      return 0;
    }, deps);
    expect(fake.stdout()).toBe('report: /x\n');
  });

  it('prints an error the body throws as guarded prints it, logs it, and exits 2', async () => {
    const { dir, fake, deps } = await setup();
    const code = await withSession(fake.io, {}, 'review', async () => {
      throw new ConfigError('bad');
    }, deps);
    expect(code).toBe(2);
    expect(fake.stderr()).toBe('error: bad\n');
    const lines = events(dir, OWN_ID);
    expect(lines.map((e) => e['event'])).toEqual(['start', 'error', 'end']);
    expect(lines[1]).toMatchObject({ text: 'bad' });
    expect(lines[2]).toMatchObject({ exitCode: 2 });
  });

  it('logs end with exit 2 for a failure it did not expect', async () => {
    const { dir, fake, deps } = await setup();
    const code = await withSession(fake.io, {}, 'analyze', async () => {
      throw new Error('boom');
    }, deps);
    expect(code).toBe(2);
    expect(fake.stderr()).toBe('error: unexpected failure: boom\n');
    expect(events(dir, OWN_ID).map((e) => [e['event'], e['exitCode'] ?? e['text']])).toEqual([
      ['start', undefined],
      ['error', 'unexpected failure: boom'],
      ['end', 2],
    ]);
  });

  it('with no home folder and no SMOKEJUMPER_LOG_DIR it prints nothing new and writes nothing', async () => {
    const withHome = await setup();
    await withSession(withHome.fake.io, {}, 'review', async () => 0, withHome.deps);
    // control: the same call with a folder wrote a file
    expect(readdirSync(withHome.dir)).toEqual([`${OWN_ID}.jsonl`]);

    const none = fakeIo('/work/project', { CI: '' });
    const code = await withSession(none.io, {}, 'review', async () => 0, { now: clock().now, newId: () => OWN_ID });
    expect(code).toBe(0);
    expect(none.stderr()).toBe('');
  });

  it('warns once when the log folder cannot be made, and the code is the body\'s', async () => {
    const parent = await makeTempDir('sj-session-');
    const inTheWay = join(parent, 'a-file');
    writeFileSync(inTheWay, 'not a folder');
    const fake = fakeIo('/work/project', { CI: '', SMOKEJUMPER_LOG_DIR: join(inTheWay, 'logs') });
    const code = await withSession(fake.io, {}, 'review', async (s) => {
      s.io.err('plan: done\n');
      return 1;
    }, { now: clock().now, newId: () => OWN_ID });
    expect(code).toBe(1);
    expect(fake.stderr()).toBe('plan: done\nwarning: run log is off: ENOTDIR\n');
  });

  it('prints no run-log warning with --quiet', async () => {
    const parent = await makeTempDir('sj-session-');
    const inTheWay = join(parent, 'a-file');
    writeFileSync(inTheWay, 'not a folder');
    const fake = fakeIo('/work/project', { CI: '', SMOKEJUMPER_LOG_DIR: join(inTheWay, 'logs') });
    const code = await withSession(fake.io, { quiet: true }, 'review', async () => 0, { now: clock().now, newId: () => OWN_ID });
    expect(code).toBe(0);
    expect(fake.stderr()).toBe('');
  });

  it('warns that a relative SMOKEJUMPER_LOG_DIR is refused, and runs the body', async () => {
    const fake = fakeIo('/work/project', { CI: '', SMOKEJUMPER_LOG_DIR: 'relative/logs' });
    const code = await withSession(fake.io, {}, 'review', async () => 0, { now: clock().now, newId: () => OWN_ID });
    expect(code).toBe(0);
    expect(fake.stderr()).toBe('warning: run log is off: SMOKEJUMPER_LOG_DIR must be an absolute path\n');
  });

  it('logs the names of the options and never a value', async () => {
    const { dir, fake, deps } = await setup();
    const given = [
      { flag: '<url>', value: 'http://u:pw@h' },
      { flag: '--base-url', value: 'http://u:pw@h' },
      { flag: '--max-pages', value: '9' },
    ] as const;
    await withSession(fake.io, { baseUrl: 'http://u:pw@h', maxPages: '9', json: undefined } as never, 'crawl', async () => 0, { ...deps, given });
    const start = events(dir, OWN_ID)[0];
    expect(start).toMatchObject({ event: 'start', flags: ['--base-url', '--max-pages'] });
    const text = readFileSync(join(dir, `${OWN_ID}.jsonl`), 'utf8');
    expect(text).not.toContain('pw@');
    expect(text).not.toContain('http://u');
  });

  it('prints an error line that quotes a header value as it is and logs it without the value', async () => {
    const { dir, fake, deps } = await setup();
    await withSession(fake.io, {}, 'review', async (s) => {
      s.log.addSecrets([CANARY]);
      s.io.err(`error: upstream refused x-preview ${CANARY}\n`);
      return 2;
    }, deps);
    expect(fake.stderr()).toBe(`error: upstream refused x-preview ${CANARY}\n`);
    const text = readFileSync(join(dir, `${OWN_ID}.jsonl`), 'utf8');
    expect(text).toContain('upstream refused x-preview REDACTED');
    expect(text).not.toContain(CANARY);
  });

  it('prints a line with terminal controls as it is and logs it without them', async () => {
    const { dir, fake, deps } = await setup();
    const line = 'warning: check x failed: \u202egnp.exe \u009b2J done\n';
    await withSession(fake.io, {}, 'run', async (s) => {
      s.io.err(line);
      return 0;
    }, deps);
    expect(fake.stderr()).toBe(line);
    const text = readFileSync(join(dir, `${OWN_ID}.jsonl`), 'utf8');
    expect(text).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    // control: the rest of the line is in the file
    expect(events(dir, OWN_ID).filter((e) => e['event'] === 'warning').map((e) => e['text'])).toEqual(['check x failed: gnp.exe  2J done']);
  });

  it('control: the same line without addSecrets leaves the value in the file', async () => {
    const { dir, fake, deps } = await setup();
    await withSession(fake.io, {}, 'review', async (s) => {
      s.io.err(`error: upstream refused x-preview ${CANARY}\n`);
      return 2;
    }, deps);
    expect(readFileSync(join(dir, `${OWN_ID}.jsonl`), 'utf8')).toContain(`upstream refused x-preview ${CANARY}`);
  });
});

const ERASE_2 = '\u001b[2A\r\u001b[0J';

const KEYED = resolveConfig({ baseURL: 'http://x', http: { headers: { 'x-api-key': CANARY } } }, '/r', null);

describe('a known secret on the terminal (D427)', () => {
  const say = async (s: Session): Promise<number> => {
    s.io.err(`warning: GET /data/${CANARY}/list 500\n`);
    s.io.err(`lighthouse: /data/${CANARY}/list\n`);
    throw new Error(`refused ${CANARY}`);
  };

  it('is masked in the live lines and in the error, the stack of --verbose included, as in the run log', async () => {
    const { dir, fake, deps } = await setup();

    await withSession(fake.io, { verbose: true }, 'run', async (s) => {
      addConfigSecrets(s, KEYED, {});
      return say(s);
    }, deps);

    expect(fake.stderr()).toContain('warning: GET /data/REDACTED/list 500\nlighthouse: /data/REDACTED/list\nerror: unexpected failure: refused REDACTED\n');
    expect(fake.stderr()).not.toContain(CANARY);
    expect(readFileSync(join(dir, `${OWN_ID}.jsonl`), 'utf8')).not.toContain(CANARY);
  });

  it('control: with no secret told, the same lines stand as they were written', async () => {
    const { fake, deps } = await setup();

    await withSession(fake.io, {}, 'run', say, deps);

    expect(fake.stderr()).toBe(`warning: GET /data/${CANARY}/list 500\nlighthouse: /data/${CANARY}/list\nerror: unexpected failure: refused ${CANARY}\n`);
  });

  it('is masked in the banner, the live area and the pass lines of a terminal', async () => {
    const { fake, deps } = await richSetup();
    const route = `/${CANARY}`;

    await withSession(fake.io, {}, 'run', async (s) => {
      addConfigSecrets(s, KEYED, {});
      s.banner({ version: '0.4.0', command: 'run', target: `http://localhost:3000${route}` });
      s.onEvent({ ...passStart(`${route}@375`), route, url: `http://localhost${route}` } as RunEvent);
      s.onEvent(passEnd(`${route}@375`, { route, url: `http://localhost${route}` }));
      return 0;
    }, deps);

    expect(fake.stderr()).toContain('http://localhost:3000/REDACTED');
    expect(fake.stderr()).toContain('/REDACTED@375');
    expect(fake.stderr()).not.toContain(CANARY);
  });
});

/** a terminal on stderr, colour off, and a ticker the test counts instead of a timer */
async function richSetup() {
  const base = await setup({ NO_COLOR: '1' });
  base.fake.io.stderrIsTTY = true;
  base.fake.io.stderrColumns = () => 100;
  base.fake.io.stderrRows = () => 30;
  const ticker = { started: 0, stopped: 0 };
  const deps: SessionDeps = {
    ...base.deps,
    ticker: {
      start: () => {
        ticker.started++;
        return () => void ticker.stopped++;
      },
    },
  };
  return { ...base, deps, ticker };
}

const passStart = (label: string): RunEvent => ({ type: 'pass-start', label, route: '/a', url: 'http://localhost/a', width: 375, kind: 'page', scheduled: 2 });
const passEnd = (label: string, over: Partial<Extract<RunEvent, { type: 'pass-end' }>> = {}): RunEvent => ({
  type: 'pass-end', label, route: '/a', url: 'http://localhost/a', width: 375, kind: 'page', outcome: 'ok', findings: 0, durationMs: 1800, finished: 1, scheduled: 2, ...over,
});

describe('withSession on a terminal', () => {
  it('an error the body throws after a pass started leaves the area erased, then the error line, the ticker stopped, and exit 2', async () => {
    const { dir, fake, deps, ticker } = await richSetup();
    const code = await withSession(fake.io, {}, 'run', async (s) => {
      s.onEvent(passStart('/a@375'));
      throw new ConfigError('bad');
    }, deps);
    expect(code).toBe(2);
    expect(ticker).toEqual({ started: 1, stopped: 1 });
    expect(fake.stderr().endsWith(`${ERASE_2}error: bad\n`)).toBe(true);
    // control: the area was drawn before it was erased
    expect(fake.stderr().startsWith('⠋ [░░░░░░░░░░░░░░░░░░░░] 0/2  0:00 elapsed\n  ▸ /a@375  0.0s\n')).toBe(true);
    expect(events(dir, OWN_ID).map((e) => e['event'])).toEqual(['start', 'pass-start', 'error', 'end']);
  });

  it('on a pipe the same body never makes a ticker and writes no escape', async () => {
    const { fake, deps } = await setup();
    let tickers = 0;
    const code = await withSession(fake.io, {}, 'run', async (s) => {
      s.onEvent(passStart('/a@375'));
      s.onEvent(passEnd('/a@375'));
      s.onEvent({ type: 'round', round: 2, pages: 3 });
      s.banner({ version: '0.3.0', command: 'run', target: 'http://localhost:3000' });
      s.io.err('report: /x\n');
      throw new ConfigError('bad');
    }, { ...deps, ticker: { start: () => { tickers++; return () => {}; } } });
    expect(code).toBe(2);
    expect(tickers).toBe(0);
    expect(fake.stderr()).toBe('report: /x\nerror: bad\n');
    expect(fake.stderr()).not.toContain('\u001b');
  });

  it.each([
    [1, 'round 2: 1 new page\n'],
    [14, 'round 2: 14 new pages\n'],
  ])('a round that finds %s new pages prints its line, in the singular for one', async (pages, expected) => {
    const { fake, deps } = await richSetup();
    await withSession(fake.io, {}, 'crawl', async (s) => {
      s.onEvent({ type: 'round', round: 2, pages });
      return 0;
    }, deps);
    expect(fake.stderr()).toBe(expected);
  });

  it('a finished pass prints its line above the area', async () => {
    const { fake, deps } = await richSetup();
    await withSession(fake.io, {}, 'run', async (s) => {
      s.onEvent(passStart('/a@375'));
      s.onEvent(passEnd('/a@375', { outcome: 'findings', findings: 2 }));
      return 0;
    }, deps);
    const frame = '⠋ [██████████░░░░░░░░░░] 1/2  0:00 elapsed\n';
    expect(fake.stderr().endsWith(`${ERASE_2}⚠ /a@375  2 findings  1.8s\n${frame}\u001b[1A\r\u001b[0J`)).toBe(true);
  });

  it('prints the banner, and a line the body prints after stopLive, as lines', async () => {
    const { fake, deps } = await richSetup();
    await withSession(fake.io, {}, 'run', async (s) => {
      s.banner({ version: '0.3.0', command: 'run', target: 'http://localhost:3000', detail: '2 specs' });
      s.onEvent(passStart('/a@375'));
      s.stopLive();
      s.io.err('report: /x\n');
      return 0;
    }, deps);
    expect(fake.stderr().startsWith('▲ smokejumper 0.3.0  run\n  http://localhost:3000  2 specs\n')).toBe(true);
    expect(fake.stderr().endsWith(`${ERASE_2}report: /x\n`)).toBe(true);
  });

  it('a line the body prints while the area is up goes above it, and the log still has it', async () => {
    const { dir, fake, deps } = await richSetup();
    await withSession(fake.io, {}, 'run', async (s) => {
      s.onEvent(passStart('/a@375'));
      s.io.err('warning: slow page\n');
      return 0;
    }, deps);
    expect(fake.stderr()).toContain(`${ERASE_2}warning: slow page\n⠋ [`);
    expect(events(dir, OWN_ID).filter((e) => e['event'] === 'warning').map((e) => e['text'])).toEqual(['slow page']);
  });
});

describe('withSession on a terminal: the header and the result line of a command with no run banner', () => {
  const VERSION = cliVersion();

  it.each(['plan', 'review', 'analyze', 'auth from-chrome', 'auth login'] as const)('%s prints a header and "done" for exit 0', async (command) => {
    const { fake, deps } = await richSetup();
    const code = await withSession(fake.io, {}, command, async () => 0, deps);
    expect(code).toBe(0);
    expect(fake.stderr()).toBe(`▲ smokejumper ${VERSION}  ${command}\n✓ done in 0.0s\n`);
  });

  it('prints the exit code and the seconds the body took when it is not 0', async () => {
    const { fake, deps, time } = await richSetup();
    const code = await withSession(fake.io, {}, 'review', async () => {
      time.advance(12_340);
      return 3;
    }, deps);
    expect(code).toBe(3);
    expect(fake.stderr()).toBe(`▲ smokejumper ${VERSION}  review\n✗ exit 3 after 12.3s\n`);
  });

  it('prints the result line of exit 2 after the error line of a body that throws', async () => {
    const { fake, deps } = await richSetup();
    const code = await withSession(fake.io, {}, 'plan', async () => {
      throw new ConfigError('bad');
    }, deps);
    expect(code).toBe(2);
    expect(fake.stderr()).toBe(`▲ smokejumper ${VERSION}  plan\nerror: bad\n✗ exit 2 after 0.0s\n`);
  });

  it('gives run, crawl and baseline neither the header nor the result line (they have the run banner and the box)', async () => {
    for (const command of ['run', 'crawl', 'baseline'] as const) {
      const { fake, deps } = await richSetup();
      await withSession(fake.io, {}, command, async () => 0, deps);
      expect(fake.stderr(), command).toBe('');
    }
  });

  it('prints the result line last, after the warning of a run log that is first opened at the end', async () => {
    const { fake, deps } = await richSetup();
    const inTheWay = join(await makeTempDir('sj-session-'), 'a-file');
    writeFileSync(inTheWay, 'not a folder');
    fake.io.env['SMOKEJUMPER_LOG_DIR'] = join(inTheWay, 'logs');
    const code = await withSession(fake.io, {}, 'review', async () => 0, deps);
    expect(code).toBe(0);
    expect(fake.stderr()).toBe(`▲ smokejumper ${VERSION}  review\nwarning: run log is off: ENOTDIR\n✓ done in 0.0s\n`);
  });

  it('control: the same refused folder warns once and prints no result line in the plain layout', async () => {
    const { fake, deps } = await setup();
    const inTheWay = join(await makeTempDir('sj-session-'), 'a-file');
    writeFileSync(inTheWay, 'not a folder');
    fake.io.env['SMOKEJUMPER_LOG_DIR'] = join(inTheWay, 'logs');
    await withSession(fake.io, {}, 'review', async () => 0, deps);
    expect(fake.stderr()).toBe('warning: run log is off: ENOTDIR\n');
  });

  it('logs end even when the result line cannot be written', async () => {
    const { dir, fake, deps } = await richSetup();
    const out = { write: (text: string) => { if (text.startsWith('✓')) throw new Error('closed pipe'); } };
    await expect(withSession(fake.io, {}, 'review', async () => 0, { ...deps, out })).rejects.toThrow('closed pipe');
    expect(events(dir, OWN_ID).map((e) => e['event'])).toEqual(['start', 'end']);
  });

  it('colours the mark of the result line only when colour is on', async () => {
    const { fake, deps } = await richSetup();
    delete fake.io.env['NO_COLOR'];
    await withSession(fake.io, {}, 'review', async () => 1, deps);
    expect(fake.stderr().endsWith('\u001b[31m✗ exit 1 after 0.0s\u001b[39m\n')).toBe(true);
  });

  it.each([
    ['a pipe', {}, false],
    ['CI', { CI: 'true' }, true],
    ['SMOKEJUMPER_PLAIN', { SMOKEJUMPER_PLAIN: '1' }, true],
  ] as const)('on %s the stderr of the same body is empty', async (_name, env, tty) => {
    const { fake, deps } = await setup(env);
    fake.io.stderrIsTTY = tty;
    const code = await withSession(fake.io, {}, 'review', async () => 3, deps);
    expect(code).toBe(3);
    expect(fake.stderr()).toBe('');
  });

  it.each([
    ['rich', true],
    ['plain', false],
  ] as const)('leaves the stdout of the body as it wrote it in the %s layout', async (_name, tty) => {
    const { fake, deps } = await setup({ NO_COLOR: '1' });
    fake.io.stderrIsTTY = tty;
    fake.io.stderrColumns = () => 100;
    fake.io.stderrRows = () => 30;
    await withSession(fake.io, {}, 'review', async (s) => {
      s.io.out('/work/project/prompt.md\n');
      return 0;
    }, deps);
    expect(fake.stdout()).toBe('/work/project/prompt.md\n');
  });
});

describe('logger on a terminal', () => {
  it('prints no info line when rich, and the same warn, error and debug lines as before', () => {
    const lines: string[] = [];
    const io = fakeIo('/work/project', { CI: '' }).io;
    const capture = { ...io, err: (t: string) => void lines.push(t) };
    const rich = logger(capture, { verbose: true }, true);
    rich.info('[1/3] /a@375 0 findings 1.0s');
    rich.warn('w');
    rich.error('e');
    rich.debug('d');
    expect(lines).toEqual(['warning: w\n', 'error: e\n', 'debug: d\n']);
    // control: the two-argument form still prints it
    logger(capture, {}).info('[1/3] /a@375 0 findings 1.0s');
    expect(lines.at(-1)).toBe('[1/3] /a@375 0 findings 1.0s\n');
  });
});

describe('addConfigSecrets (S6)', () => {
  it('gives the log the part of a header value after its scheme word and the percent-encoded form, besides the value', () => {
    const seen: string[] = [];
    const session = { log: { addSecrets: (values: readonly string[]) => seen.push(...values) } } as unknown as Session;
    const config = resolveConfig({ baseURL: 'http://x', http: { headers: { authorization: 'Bearer supersecrettoken99', 'x-pw': 'p@ss w0rd/long' } } }, '/r', null);

    addConfigSecrets(session, config, {});

    expect(seen).toEqual(expect.arrayContaining(['Bearer supersecrettoken99', 'supersecrettoken99', 'p@ss w0rd/long', 'p%40ss%20w0rd%2Flong']));
  });
});

describe('knownSecrets', () => {
  const resolved = (over: object) => resolveConfig({ baseURL: 'http://x', ...over }, '/r', null);

  it.each([
    [{ http: { headers: { 'x-preview': 'header-value-1' } } }, {}, ['header-value-1']],
    [{ http: { credentials: { username: 'u', password: 'pass-word-2' } } }, {}, ['dTpwYXNzLXdvcmQtMg==', 'pass-word-2']],
    [{}, { SMOKEJUMPER_HEADERS: 'x-a: env-value-3', SMOKEJUMPER_API_KEY: 'key-value-4' }, ['env-value-3', 'key-value-4']],
    [{ http: { headers: { 'x-a': 'from-config-5' } } }, { SMOKEJUMPER_HEADERS: 'X-A: from-env-6' }, ['from-config-5', 'from-env-6']],
    [{}, {}, []],
    // a malformed variable does not throw: line 1 has no colon, line 2 has an empty name
    [{}, { SMOKEJUMPER_HEADERS: 'no-colon-value-7\n: after-colon-8' }, ['after-colon-8', 'no-colon-value-7']],
    [{ http: { headers: { 'x-a': 'from-config-9' } } }, { SMOKEJUMPER_HEADERS: 'broken line 10' }, ['broken line 10', 'from-config-9']],
    [{ model: { apiKeyEnv: 'MY_KEY' } }, { MY_KEY: 'named-key-11', SMOKEJUMPER_API_KEY: 'not-this-one-12' }, ['named-key-11']],
    [{}, { SMOKEJUMPER_HEADERS: '   ', SMOKEJUMPER_API_KEY: '' }, []],
  ])('knownSecrets(%j, %j) is %j', (over, env, expected) => {
    expect(knownSecrets(resolved(over), env).sort()).toEqual([...expected].sort());
  });

  it.each([['no-colon-value-7\n: after-colon-8'], ['broken line 10']])('control: applyEnvHeaders throws a ConfigError for %j', (raw) => {
    expect(() => applyEnvHeaders(resolved({}), { SMOKEJUMPER_HEADERS: raw })).toThrow(ConfigError);
  });
});
