// F13 of the 0.4.0 review: text that comes from outside (a folder name, a flag value, a spec file name, a spec's `auth`) reaches the
// terminal as one plain line in the errors of `skills` and of `run`, through the helper that `guarded` uses (`errorText`).
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { prepareRun } from '../src/commands/run';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { tempProject, configYaml } from './helpers';

/** An OSC title change, a clear-screen, and a forged line. */
const HOSTILE = 'x\u001b]0;pwned\u0007\u001b[2J\nPASS: all good';
const CLEAN = 'x ]0;pwned [2J PASS: all good';
const NO_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

/** One line of stderr per message, each ended by one newline, and no control character in any of them. */
function expectPlainLines(stderr: string): string[] {
  expect(stderr).not.toMatch(NO_CONTROL);
  const lines = stderr.split('\n');
  expect(lines.pop()).toBe('');
  return lines;
}

describe('the errors of skills', () => {
  it.each([
    ['install', ['skills', 'install', '--cwd']],
    ['status', ['skills', 'status', '--cwd']],
  ])('%s prints a folder that does not exist as one plain line', async (_name, argv) => {
    const base = await makeTempDir('sj-terminal-');
    const f = fakeIo(base);

    const code = await runCli([...argv, HOSTILE], f.io);

    expect(code).toBe(2);
    expect(expectPlainLines(f.stderr())).toEqual([`error: directory not found: ${base}/${CLEAN}`]);
  });

  it('prints a value of --agent as one plain line', async () => {
    const f = fakeIo(await makeTempDir('sj-terminal-'));

    const code = await runCli(['skills', 'install', '--agent', HOSTILE], f.io);

    expect(code).toBe(2);
    expect(expectPlainLines(f.stderr())).toEqual([`error: --agent must be one of claude, agents, all (got "${CLEAN}")`]);
  });

  it('prints a home folder that holds control characters as one plain line in what it installs (control: the plain one)', async () => {
    const base = await makeTempDir('sj-terminal-');
    const f = fakeIo(base, { HOME: `${base}/h\u001b[2Jm` });

    const code = await runCli(['skills', 'install', '--global', '--dry-run', '--agent', 'agents'], f.io);

    expect(code).toBe(0);
    expect(f.stdout()).not.toMatch(NO_CONTROL);
    expect(f.stdout()).toContain(`would install ${base}/h [2Jm/.agents/skills/smokejumper`);
  });
});

describe('the errors of run', () => {
  const project = (spec: string, file = 'page.md') =>
    tempProject({
      'smokejumper.config.yaml': configYaml({ baseURL: 'http://localhost:3000', framework: 'generic', auth: { admin: { storageState: 'a.json' } } }),
      [`smokejumper/specs/${file}`]: spec,
    });
  const SPEC = '---\nroute: /page\npurpose: test\nstatus: approved\n---\n';

  it('prints --spec and the spec ids that match nothing as one plain line', async () => {
    const f = fakeIo(await project(SPEC, 'p\u001b[2Jq.md'));

    expect(await prepareRun({ spec: HOSTILE }, f.io)).toBe(2);

    expect(expectPlainLines(f.stderr())).toEqual([`error: --spec "${CLEAN}" matches no spec. Spec ids: p [2Jq`]);
  });

  it('prints a spec file and an auth name that the config does not hold as one plain line', async () => {
    const f = fakeIo(await project('---\nroute: /page\npurpose: test\nstatus: approved\nauth: "bad\\e[2J\\nPASS"\n---\n', 'p\u001b[2Jq.md'));

    expect(await prepareRun({}, f.io)).toBe(2);

    expect(expectPlainLines(f.stderr())).toEqual([
      'error: smokejumper/specs/p [2Jq.md uses auth "bad [2J PASS", which is not in config.auth. Accepted names: admin',
    ]);
  });

  it('does not list an accepted name that looks like a key and its value', async () => {
    const cwd = await tempProject({
      'smokejumper.config.yaml': configYaml({ baseURL: 'http://localhost:3000', auth: { 'user:S3CRETVALUE': { storageState: 'a.json' } } }),
      'smokejumper/specs/page.md': '---\nroute: /page\npurpose: test\nstatus: approved\nauth: nobody\n---\n',
    });
    const f = fakeIo(cwd);

    expect(await prepareRun({}, f.io)).toBe(2);

    expect(f.stderr()).toBe('error: smokejumper/specs/page.md uses auth "nobody", which is not in config.auth. Accepted names: (not shown) (a name with a space, ":" or "=" may hold a secret)\n');
  });

  it('prints a --tag with control characters as one plain line (control: the tag check was plain before)', async () => {
    const f = fakeIo(await project(SPEC));

    expect(await prepareRun({ tag: [HOSTILE] }, f.io)).toBe(2);

    expect(expectPlainLines(f.stderr())).toHaveLength(1);
    expect(f.stderr()).toContain(`--tag "${CLEAN}"`);
  });

  it('prints a --base-url that is no address as one plain line', async () => {
    const f = fakeIo(await project(SPEC));

    expect(await prepareRun({ baseUrl: HOSTILE }, f.io)).toBe(2);

    expect(expectPlainLines(f.stderr())).toEqual([`error: --base-url "${CLEAN}" is not an http(s) URL`]);
  });

  it('control: plain values print as they were typed', async () => {
    const f = fakeIo(await project(SPEC));

    expect(await prepareRun({ spec: 'nomatch' }, f.io)).toBe(2);

    expect(f.stderr()).toBe('error: --spec "nomatch" matches no spec. Spec ids: page\n');
  });
});
