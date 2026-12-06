import { describe, expect, it } from 'vitest';
import type { Io } from '../src/io';
import { logger } from '../src/commands/shared';

// Final review I2 (D178): a progress, warning or debug line the run prints while it works carries no credential.
const PASSWORD = 's3cretPass';
const TOKEN = 'tok3n-VALUE-7f3a';

function capture(opts: { verbose?: boolean; quiet?: boolean }) {
  const lines: string[] = [];
  const io: Io = {
    cwd: '/',
    env: {},
    stdoutIsTTY: false,
    platform: 'linux',
    out: () => {},
    err: (t) => void lines.push(t),
    open: async () => {},
  };
  return { log: logger(io, opts as never), lines };
}

describe('logger redaction', () => {
  it.each(['debug', 'info', 'warn', 'error'] as const)('%s redacts URL user info and a sensitive query value and keeps the rest of the line', (level) => {
    const { log, lines } = capture({ verbose: true });
    log[level](`/page@375: network did not go idle on http://ci:${PASSWORD}@host:3000/page?access_token=${TOKEN}&format=csv; continuing`);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(PASSWORD);
    expect(lines[0]).not.toContain(TOKEN);
    expect(lines[0]).toContain('http://REDACTED@host:3000/page?access_token=REDACTED&format=csv; continuing');
  });

  it('a line with nothing to redact is printed as it was (positive control)', () => {
    const { log, lines } = capture({ verbose: true });
    log.info('[1/3] /pricing@375 2 findings 1.2s');
    expect(lines).toEqual(['[1/3] /pricing@375 2 findings 1.2s\n']);
  });

  it('keeps the debug, warning and error prefixes and still prints nothing for debug without --verbose', () => {
    const verbose = capture({ verbose: true });
    verbose.log.debug('d');
    verbose.log.warn('w');
    verbose.log.error('e');
    expect(verbose.lines).toEqual(['debug: d\n', 'warning: w\n', 'error: e\n']);
    const quiet = capture({});
    quiet.log.debug(`http://ci:${PASSWORD}@host/`);
    expect(quiet.lines).toEqual([]);
  });
});
