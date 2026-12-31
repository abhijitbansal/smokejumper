/** The last line of defence: an error that no command caught. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/main';
import { runCli } from '../src/program';

// no input is known to get an error past a command, so the command line is made to fail
vi.mock('../src/program', () => ({ runCli: vi.fn() }));

const failedWrite = (code: string): Error => Object.assign(new Error(`write ${code}`), { code });

describe('a pipe that no longer reads, as with `| head`', () => {
  const exitCode = process.exitCode;
  afterEach(() => {
    process.exitCode = exitCode;
  });

  it.each(['stdout', 'stderr'] as const)('is no error on %s, however often it is told, and another failure still is', async (name) => {
    vi.mocked(runCli).mockResolvedValue(1);
    const before = process[name].listeners('error');
    main();
    await vi.waitFor(() => expect(process.exitCode).toBe(1));

    const said = (code: string) => () => process[name].emit('error', failedWrite(code));
    expect(said('EPIPE')).not.toThrow();
    expect(said('EPIPE')).not.toThrow();
    expect(said('ENOSPC')).toThrow('write ENOSPC');
    for (const added of process[name].listeners('error')) if (!before.includes(added)) process[name].off('error', added as () => void);
  });
});

describe('a command that never ends', () => {
  const exitCode = process.exitCode;
  afterEach(() => {
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  });

  // Node ends such a process with 0 when nothing is left to do, and a CI job would then be green without a result
  it('leaves exit code 2 and one line, not a pass', () => {
    vi.mocked(runCli).mockReturnValue(new Promise(() => undefined));
    const before = process.listeners('beforeExit');
    let said = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      said += String(chunk);
      return true;
    });

    main();
    const added = process.listeners('beforeExit').filter((listener) => !before.includes(listener));
    for (const listener of added) {
      listener.call(process, 0);
      process.off('beforeExit', listener);
    }

    expect([process.exitCode, said]).toEqual([2, 'error: smokejumper ended before its command did, so there is no result\n']);
  });
});

describe('an error that escapes a command', () => {
  const exitCode = process.exitCode;
  afterEach(() => {
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  });

  it('is one plain line with no credential, and the exit code is 2', async () => {
    vi.mocked(runCli).mockRejectedValue(new Error('cannot reach http://u:Zq9Zq9@h\u001b\nerror: forged'));
    let said = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      said += String(chunk);
      return true;
    });

    main();
    await vi.waitFor(() => expect(said).not.toBe(''));

    expect(said).toContain('error: cannot reach http://REDACTED@h');
    expect(said).not.toContain('Zq9Zq9');
    expect(said.slice(0, -1)).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(said.endsWith('\n')).toBe(true);
    expect(process.exitCode).toBe(2);
  });
});
