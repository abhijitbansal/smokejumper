/** The last line of defence: an error that no command caught. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/main';
import { runCli } from '../src/program';

// no input is known to get an error past a command, so the command line is made to fail
vi.mock('../src/program', () => ({ runCli: vi.fn() }));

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
