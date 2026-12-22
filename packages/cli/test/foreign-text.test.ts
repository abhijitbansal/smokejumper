/**
 * A repository names its spec files and writes its keys and package.json. None of that text may move the terminal's cursor,
 * set its title, or start a line of its own that a CI log reads as a command.
 */
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml, tempProject } from './helpers';

const CONFIG = configYaml({ baseURL: 'http://127.0.0.1:1' });
const FORGED = 'smokejumper/specs/a\n::error::forged.md';
/** a double-quoted YAML key that holds ESC ] 0 ; title BEL */
const BAD_KEY = '---\nroute: /\npurpose: p\nstatus: approved\n"\\e]0;title\\a": 1\n---\n';
const VALID = '---\nroute: /\npurpose: p\nstatus: approved\n---\n';

async function cli(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(args, f.io);
  return { code, out: f.stdout(), err: f.stderr() };
}

/** Lines that hold a control character, or that a CI runner would read as a command. */
const forged = (text: string): string[] => text.split('\n').filter((line) => /[\u0000-\u001f\u007f-\u009f]/.test(line) || line.trimStart().startsWith('::'));

// a file name with a newline cannot be made on Windows
describe.skipIf(process.platform === 'win32')('text of a repository on the terminal', () => {
  it.each([
    ['run', ['run', '--no-model']],
    ['routes', ['routes']],
    ['impact', ['impact', '--base', 'HEAD']],
  ])('%s names an invalid spec on one line, without control characters', async (_name, args) => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': CONFIG, [FORGED]: BAD_KEY });

    const r = await cli(cwd, args);

    expect(r.code).toBe(2);
    expect(r.err).toContain('forged.md');
    expect(forged(r.err)).toEqual([]);
  });

  it('impact lists a spec by its file name on one row', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': CONFIG, [FORGED]: VALID });

    const r = await cli(cwd, ['impact', '--base', 'HEAD']);

    expect(r.code).toBe(0);
    expect(r.out).toContain('a ::error::forged');
    expect(forged(r.out)).toEqual([]);
  });

  it('init quotes a package.json that does not parse without its control characters', async () => {
    const cwd = await tempProject({ 'package.json': '\u001b]0;title\u0007\n::error::forged' });

    const r = await cli(cwd, ['init']);

    expect(r.code).toBe(0);
    expect(r.err).toContain('warning: package.json is not valid JSON (');
    expect(forged(r.err)).toEqual([]);
  });
});
