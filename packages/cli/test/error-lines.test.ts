import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigError, SpecError } from '@smokejumper/spec';
import { InfraError } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { reportFromValue } from '../src/commands/run-files';
import { guarded } from '../src/commands/shared';
import { runCli } from '../src/program';
import { noConfigMessage } from '../src/project-config';
import { fakeIo } from './fake-io';
import { makeTempDir } from '../../../test/helpers/tmp';
import { richReport } from './report-fixture';

// S4 and S16 of the 0.4.0 security review: text of a report, a config or a folder name reaches the terminal as one plain line.

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** An OSC title change, a clear-screen, and a forged line. */
const HOSTILE = 'x\u001b]0;pwned\u0007\u001b[2J\nPASS: all good';
const CLEAN = 'x ]0;pwned [2J PASS: all good';

describe('guarded prints every error as one plain line', () => {
  const thrown: Array<[string, () => Error]> = [
    ['an InfraError', () => new InfraError(`cannot reach ${HOSTILE}`)],
    ['a ConfigError', () => new ConfigError(`bad key ${HOSTILE}`)],
    ['a SpecError', () => new SpecError(`bad spec ${HOSTILE}`, { file: 'a.md' })],
    ['an unexpected error', () => new Error(`broke ${HOSTILE}`)],
  ];

  it.each(thrown)('%s', async (_name, make) => {
    const f = fakeIo('/tmp');
    const code = await guarded(f.io, {}, async () => {
      throw make();
    });
    expect(code).toBe(2);
    const printed = f.stderr();
    expect(printed.endsWith(`${CLEAN}\n`)).toBe(true);
    expect(printed.slice(0, -1)).not.toMatch(CONTROL);
    expect(printed.split('\n')).toHaveLength(2);
  });

  it('prints the stack of an unexpected error with --verbose without an escape in any line', async () => {
    const f = fakeIo('/tmp');
    await guarded(f.io, { verbose: true }, async () => {
      throw new Error(`broke ${HOSTILE}`);
    });
    expect(f.stderr()).toContain('unexpected failure: broke x ]0;pwned [2J PASS: all good\n');
    expect(f.stderr()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  });
});

describe('a report that does not match the schema', () => {
  it('names the problem as one plain line: a key, a file name and a message with control characters', () => {
    const raw = JSON.parse(JSON.stringify(richReport())) as { pages: Array<{ metrics: Record<string, unknown> }> };
    raw.pages[0]!.metrics = { 'k\u001b[2J\nPASS': 'str' };
    const result = reportFromValue(raw, '/tmp/ev\u001b]0;il/report.json');
    expect('error' in result).toBe(true);
    const error = 'error' in result ? result.error : '';
    expect(error).not.toMatch(CONTROL);
    expect(error).toContain('pages.0.metrics.k [2J PASS: ');
    expect(error.startsWith('/tmp/ev ]0;il/report.json does not match the report schema: ')).toBe(true);
  });

  it('control: a plain report is read', () => {
    expect('report' in reportFromValue(JSON.parse(JSON.stringify(richReport())), '/tmp/report.json')).toBe(true);
  });
});

describe('an answer file that cannot be read', () => {
  // the message of Node holds the path as it is, so it is cleaned like every other caught text (D424)
  const folder = 'x\u001b]0;pwned\u0007\n::error::y';

  it.each(['review', 'plan'])('%s --ingest says so in one plain line', async (command) => {
    const cwd = await makeTempDir('sj-answer-');
    // `review` reads the answer of a run, so there is one
    const run = join(cwd, '.smokejumper', 'runs', richReport().run.id);
    await mkdir(run, { recursive: true });
    await writeFile(join(run, 'report.json'), JSON.stringify(richReport()));
    await writeFile(join(cwd, '.smokejumper', 'runs', 'latest.txt'), `${richReport().run.id}\n`);
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: join(cwd, 'logs') });

    const code = await runCli([command, '--ingest', join(folder, 'answer.json')], f.io);

    expect(code).toBe(2);
    expect(f.stderr()).toContain('error: cannot read ');
    expect(f.stderr().split('\n')).toHaveLength(2);
    expect(f.stderr().slice(0, -1)).not.toMatch(CONTROL);
  });
});

describe('the "no config" message', () => {
  const folder = '/work/p\u001b[2Jq';
  const above = '/work/r\nroot';
  const search = { file: null, found: null, lookedUpTo: above, stopped: '/work/f\u001b]0;x\u0007/smokejumper.config.yaml was not loaded: it is owned by another user' } as const;

  it.each(['init', 'none', 'run-made-for'] as const)('names the folders as plain text (ending %s)', (ending) => {
    const message = noConfigMessage(folder, ending, search);
    expect(message).not.toMatch(CONTROL);
    expect(message).toContain('/work/p [2Jq or in a folder above it up to /work/r root, which holds .git');
    expect(message).toContain('/work/f ]0;x /smokejumper.config.yaml was not loaded');
  });

  it('is the text that tests and the skill pin when only the working directory is searched', () => {
    expect(noConfigMessage('/work/p')).toBe('no smokejumper.config.yaml found in /work/p. Create one with: smokejumper init');
  });
});
