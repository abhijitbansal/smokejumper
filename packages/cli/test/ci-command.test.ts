// `smokejumper ci` without a browser (D680): what `--print` shows, what is refused before anything starts, and that no other command
// runs the start command of a config.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml, tempProject } from './helpers';

/** Nothing listens on port 9 of this machine, so a run of it stops before it needs a browser. */
const NOBODY = 'http://127.0.0.1:9';
/** Leaves a file behind and then fails, so the wait for the app ends at once. */
const MARKS = 'touch started; exit 1';
const APPROVED = '---\nroute: /\npurpose: test\nstatus: approved\n---\n';

async function ci(args: string[], files: Record<string, string>, env: Record<string, string> = {}) {
  const cwd = await tempProject(files);
  const f = fakeIo(cwd, { HOME: cwd, ...env });
  const code = await runCli(args, f.io);
  return { cwd, code, stdout: f.stdout(), stderr: f.stderr(), outcome: f.invocation.outcome };
}
const config = (settings: Record<string, unknown> = {}) => ({ 'smokejumper.config.yaml': configYaml({ baseURL: NOBODY, ...settings }) });

describe('smokejumper ci --print', () => {
  it('shows each setting with its source and starts nothing', async () => {
    const r = await ci(['ci', '--print', '--gate', 'off'], config({ ci: { app: { start: MARKS }, checks: ['overflow', 'console'] } }));

    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')).toEqual([
      `config  ${join(r.cwd, 'smokejumper.config.yaml')}`,
      'test    crawl (there is no spec, so the site is crawled)  [default]',
      'gate    off (report only)  [flag]',
      `app     started with: ${MARKS}  [config]`,
      `url     ${NOBODY}  [config]`,
      'wait    300 s  [default]',
      'checks  overflow,console  [config]',
      'scope   changed  [default]',
      'ai      off  [default]',
      `specs   ${join(r.cwd, 'smokejumper/specs')}`,
      `runs    ${join(r.cwd, '.smokejumper/runs')}`,
      `cache   ${join(r.cwd, '.smokejumper/cache')}`,
      '',
    ]);
    expect(r.stderr).toBe('');
    expect(existsSync(join(r.cwd, 'started'))).toBe(false);
  });

  it('prints one JSON object with --json, and never the value of a variable in the start command', async () => {
    const files = config({ ci: { app: { start: 'echo ${DEPLOY_TOKEN}' } } });

    const json = await ci(['ci', '--print', '--json'], files, { DEPLOY_TOKEN: 'sekret-value-1' });
    const text = await ci(['ci', '--print'], files, { DEPLOY_TOKEN: 'sekret-value-1' });

    expect(JSON.parse(json.stdout)).toMatchObject({ test: 'crawl', gate: true, app: { kind: 'start', command: 'echo ${DEPLOY_TOKEN}' }, url: NOBODY, from: { app: 'config', gate: 'default' } });
    expect(text.stdout).toContain('started with: echo ${DEPLOY_TOKEN}');
    expect(json.stdout + json.stderr + text.stdout + text.stderr).not.toContain('sekret-value-1');
  });

  it('masks the value of a sign-in variable that the config puts into the address', async () => {
    const auth = { user: { storageState: '.auth/user.json', setup: 'sign-in.mjs', env: ['U_PW'] } };
    const files = config({ auth, ci: { app: { url: `${NOBODY}/\${U_PW}/` } } });

    for (const more of [[], ['--json']]) {
      const r = await ci(['ci', '--print', ...more], files, { U_PW: 'not-a-secret-1' });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`${NOBODY}/REDACTED/`);
      expect(r.stdout + r.stderr).not.toContain('not-a-secret-1');
    }
  });

  it('says that a crawl calls no model when AI is on, in the settings and in the job', async () => {
    const files = config({ ci: { ai: 'on', app: { start: MARKS } } });

    const print = await ci(['ci', '--print'], files);
    const job = await ci(['ci'], files);
    const specs = await ci(['ci', '--print'], { ...files, 'smokejumper/specs/home.md': APPROVED });

    expect(print.stdout).toContain('\nai      on, but a crawl calls no model  [config]\n');
    expect(job.stderr).toContain('ci: ci.ai is on, but a crawl calls no model: AI works on approved specs\n');
    expect(specs.stdout).toContain('\nai      on  [config]\n');
  });

  it('writes the folders of the project for the steps that cache and upload them', async () => {
    const cwd = await tempProject(config({ specsDir: 'qa/specs', runsDir: 'out/runs' }));
    const f = fakeIo(cwd, { GITHUB_WORKSPACE: cwd, GITHUB_OUTPUT: join(cwd, 'output.txt') });

    expect(await runCli(['ci', '--print', '--test', 'crawl'], f.io)).toBe(0);

    expect(await readFile(join(cwd, 'output.txt'), 'utf8')).toBe('specs-path=qa/specs\ncache-path=.smokejumper/cache\nruns-path=out/runs\n');
  });
});

describe('smokejumper ci refuses before it starts anything', () => {
  it.each([
    ['a value of a flag that is not accepted', ['--test', 'some'], {}, '--test "some" is not accepted. Accepted: auto, specs, crawl, both'],
    ['specs that are asked for and not there', ['--test', 'specs'], {}, '--test is specs, and there is no spec in smokejumper/specs'],
    ['a spec that cannot be read, also when none is asked for', [], { 'smokejumper/specs/home.md': '---\nroute: 7\n---\n' }, '1 spec file(s) are invalid'],
  ])('%s', async (_what, args, files, message) => {
    const r = await ci(['ci', ...args], { ...config({ ci: { app: { start: MARKS } } }), ...files });

    expect(r.code).toBe(2);
    expect(r.stderr).toContain(message);
    expect(r.stderr.trimEnd().split('\n').at(-1)).toBe('smokejumper ci: failed (exit 2)');
    expect(existsSync(join(r.cwd, 'started'))).toBe(false);
  });

  it('a project with no config, and says how to make one', async () => {
    const r = await ci(['ci'], {});

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Create one with: smokejumper init');
  });

  it('an unknown flag, and lists the accepted ones', async () => {
    const r = await ci(['ci', '--tests', 'crawl'], config());

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('accepted options for ci: --print, --json, --test <auto|specs|crawl|both>, --gate <on|off>');
  });
});

describe('the start command of a config', () => {
  const files = { ...config({ ci: { app: { start: MARKS } } }), 'smokejumper/specs/home.md': APPROVED };

  // the control: the same config, and the one command that may
  it('is run by ci, which says why the app did not come up and prints the result once as JSON', async () => {
    const r = await ci(['ci', '--json'], files);

    expect(existsSync(join(r.cwd, 'started'))).toBe(true);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('the command in ci.app.start ended with exit code 1 before');
    expect(JSON.parse(r.stdout)).toEqual({ exitCode: 2, verdict: 2, test: 'specs', runs: [] });
    expect(r.outcome).toEqual({ command: 'ci', code: 2, hasConfig: true, runs: 0 });
  });

  // on a runner that keeps its files: the crawl would go on signed out and could be green (owner's rule: no mistake checks less in silence)
  it('is not run when the saved sign-in of the crawl holds nothing for the address of the app', async () => {
    const auth = { user: { storageState: 'user.json', setup: 'sign-in.mjs', env: ['U_PW'] } };
    const state = (domain: string) => JSON.stringify({ cookies: [{ name: 's', value: 'v', domain, path: '/' }], origins: [] });
    const project = config({ baseURL: 'https://shop.example', auth, crawl: { auth: 'user' }, ci: { app: { start: MARKS, url: NOBODY } } });

    const other = await ci(['ci'], { ...project, 'user.json': state('shop.example') }, { U_PW: 'not-a-secret-1' });
    const own = await ci(['ci'], { ...project, 'user.json': state('127.0.0.1') }, { U_PW: 'not-a-secret-1' });

    expect(other.code).toBe(2);
    expect(other.stderr).toContain(`error: the saved sign-in "user" (user.json) holds nothing for ${NOBODY}, so the crawl would not be signed in. Delete the file, and its script signs in again`);
    expect(existsSync(join(other.cwd, 'started'))).toBe(false);
    expect(existsSync(join(own.cwd, 'started'))).toBe(true);
  });

  it.each([['run'], ['run', '--ci', '--scope', 'all'], ['crawl', NOBODY], ['baseline']])('is never run by %s %s', async (...args) => {
    const r = await ci(args.filter((a) => a !== undefined), files);

    expect(r.code).toBe(2);
    expect(existsSync(join(r.cwd, 'started'))).toBe(false);
  });
});
