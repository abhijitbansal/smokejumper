// What reaches a terminal is one plain line (D424): a text from the app, a config or an error must not erase or forge a line.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runInit } from '../src/commands/init';
import { runReport } from '../src/commands/report';
import { lighthouseProgress, logger } from '../src/commands/shared';
import type { Io } from '../src/io';
import { fakeIo } from './fake-io';

/** erases the line above and starts a new one that reads like a verdict */
const HOSTILE = 'first\u001b[1A\u001b[2K\nsmokejumper PASS\u202e\u200e';
const PLAIN = 'first [1A [2K smokejumper PASS';

describe('the logger writes each message as one plain line', () => {
  it.each([
    ['debug', 'debug: '],
    ['info', ''],
    ['warn', 'warning: '],
    ['error', 'error: '],
  ] as const)('%s', (level, prefix) => {
    const fake = fakeIo('.');

    logger(fake.io, { verbose: true })[level](HOSTILE);

    expect(fake.stderr()).toBe(`${prefix}${PLAIN}\n`);
  });

  it('masks a credential that an invisible character split, once the character is removed', () => {
    const fake = fakeIo('.');

    logger(fake.io, {}).warn('cannot open /?pass\u200eword=hunter2secret now');

    expect(fake.stderr()).toBe('warning: cannot open /?password=REDACTED now\n');
  });

  it("does the same for Lighthouse's progress line of the terminal layout", () => {
    const fake = fakeIo('.');
    const session = { mode: { layout: 'rich' }, style: { tone: (_tone: string, text: string) => text }, io: fake.io };

    lighthouseProgress(session as unknown as Parameters<typeof lighthouseProgress>[0], logger(fake.io, {}), HOSTILE);

    expect(fake.stderr()).toBe(`lighthouse: ${PLAIN}\n`);
  });
});

describe("an error's message is written as one plain line", () => {
  it('when the report cannot be opened', async () => {
    const dir = await makeTempDir('sj-terminal-');
    const run = join(dir, 'a-run');
    await mkdir(run);
    await writeFile(join(run, 'report.html'), '<!doctype html>');
    const fake = fakeIo(dir, { CI: '' });
    const io: Io = { ...fake.io, platform: 'darwin', stdoutIsTTY: true, open: async () => Promise.reject(new Error(HOSTILE)) };

    const code = await runReport(run, {}, io);

    expect(code).toBe(0);
    expect(fake.stderr()).toBe(`warning: could not open the report (${PLAIN})\n`);
  });

  it('when init fails in a way it does not expect', async () => {
    const fake = fakeIo(await makeTempDir('sj-terminal-'));
    const io: Io = { ...fake.io, out: () => { throw new Error(HOSTILE); } };

    const code = await runInit({ printConfig: true, framework: 'generic' }, io);

    expect(code).toBe(2);
    expect(fake.stderr()).toBe(`error: unexpected failure: ${PLAIN}\n`);
  });
});
