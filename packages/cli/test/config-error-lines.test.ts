// A config error holds text of the file: a value it did not accept, a key it does not know. A config can come with a clone and
// the terminal can be a CI log, so no command prints it raw: no password of an address, no control character, no line of its
// own that starts with `::`, which GitHub Actions reads as a workflow command (D178, D424, D428).
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { runCli } from '../src/program';
import { loadProjectConfig } from '../src/project-config';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';
import { richReport } from './report-fixture';

const RUN_ID = '20261206-090000-abcd';
const RUN_DIR = join('.smokejumper', 'runs', RUN_ID);

/** A value the schema refuses and quotes back, holding a password. */
const PASSWORD = 'baseURL: http://127.0.0.1:1\nframework: https://ci:hunter2@h.example/x\n';
/** A refused value with an escape, a bell and a line break, written as YAML escapes, so the file itself is plain text. */
const CONTROLS = 'baseURL: http://127.0.0.1:1\nframework: "\\e]0;pwn\\a\\n::error::pwned"\n';

const COMMANDS: string[][] = [
  ['auth', 'from-chrome', 'nobody'],
  ['auth', 'login', 'nobody'],
  ['baseline'],
  ['baseline', '--crawl', 'http://127.0.0.1:1/'],
  ['comment', '--report', join(RUN_DIR, 'report.json'), '--repo', 'octo/shop', '--pr', '7'],
  ['compare'],
  ['compare', RUN_DIR],
  ['crawl', 'http://127.0.0.1:1/'],
  ['history'],
  ['ignore', 'abc123def456', '--reason', 'x'],
  ['impact', '--base', 'HEAD'],
  ['init'],
  ['plan', '/x'],
  ['plan', '--refresh', '/x'],
  ['plan', '--pack', '/x'],
  ['report', '--print'],
  ['report', RUN_DIR, '--print'],
  ['review'],
  ['review', RUN_DIR],
  ['analyze'],
  ['analyze', RUN_DIR],
  ['routes'],
  ['run'],
  ['runs'],
  ['spec', 'proposals'],
  ['spec', 'proposals', RUN_DIR],
  ['spec', 'accept', RUN_DIR, 'pricing', '--proposal', 'abc'],
];

/** The commands of the table that say nothing of this config: each ends before a config error is worded, with a run named by its folder. */
const WITHOUT_A_WORD: string[] = [
  `compare ${RUN_DIR}`,
  `report ${RUN_DIR} --print`,
  `analyze ${RUN_DIR}`,
  `spec accept ${RUN_DIR} pricing --proposal abc`,
];

/** A project with the config, one finished run with a draft of a new route, and a proposal to show. */
async function project(config: string): Promise<string> {
  const cwd = await tempProject({ 'smokejumper.config.yaml': config });
  const dir = join(cwd, RUN_DIR);
  const report = { ...richReport(), run: { ...richReport().run, id: RUN_ID }, newRoutes: ['/promo'], drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' }] };
  for (const folder of ['screenshots', 'snapshots']) await mkdir(join(dir, folder), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(report));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const p of report.pages) {
    if (p.screenshot) await writeFile(join(dir, p.screenshot), 'png');
    if (p.snapshot) await writeFile(join(dir, p.snapshot), `- heading "${p.route}"\n`);
  }
  await writeFile(join(cwd, '.smokejumper', 'runs', 'latest.txt'), `${RUN_ID}\n`);
  const proposal = { specId: 'pricing', relFile: 'pricing.md', status: 'approved', why: 'approved', base: '0'.repeat(64), changes: [{ field: 'purpose', after: 'New' }] };
  await writeFile(join(dir, 'spec-proposals.json'), JSON.stringify({ schemaVersion: 1, source: 'review', stamp: { at: '2026-12-06' }, proposals: [proposal] }));
  return cwd;
}

async function output(argv: string[], config: string): Promise<string> {
  const cwd = await project(config);
  const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: join(cwd, 'logs'), HOME: join(cwd, 'home') });
  await runCli(argv, f.io);
  return `${f.stdout()}${f.stderr()}`;
}

describe('a value of the config that is a secret, in an error that comes after the load (D178)', () => {
  const KEY = 'Canary_Key_123456';
  // an id must be lower case, so the error quotes this one
  const SPECS = `${KEY}:\n  route: /a\n  purpose: The page\n`;

  // `run` masks through its session and is the control; `routes` and `impact` have none
  it.each<[string, string[]]>([
    ['routes', ['routes']],
    ['impact', ['impact', '--base', 'HEAD']],
    ['run', ['run']],
  ])('%s does not print it', async (_name, argv) => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': 'baseURL: http://127.0.0.1:1\nhttp:\n  headers:\n    x-key: ${SJ_KEY}\n', 'smokejumper/specs/specs.yaml': SPECS });
    const f = fakeIo(cwd, { SJ_KEY: KEY, SMOKEJUMPER_LOG_DIR: join(cwd, 'logs'), HOME: join(cwd, 'home') });

    expect(await runCli(argv, f.io)).toBe(2);

    expect(f.stderr()).toContain('spec id "REDACTED"');
    expect(`${f.stdout()}${f.stderr()}`).not.toContain(KEY);
  });
});

describe('init in a folder whose config is a link to nothing', () => {
  it('does not say that the file it just named as existing is not found', async () => {
    const cwd = await tempProject();
    await symlink('nothing-stands-here', join(cwd, 'smokejumper.config.yaml'));
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: join(cwd, 'logs'), HOME: join(cwd, 'home') });

    await runCli(['init'], f.io);

    expect(f.stdout()).toContain('skipped smokejumper.config.yaml (already exists)');
    expect(f.stderr()).toMatch(/could not read the existing config to name its framework: could not load .*ENOENT/);
    expect(f.stderr()).not.toContain('not found');
  });
});

// an ordinary header value is often an ordinary word: masking it would take the folder out of a path that the person needs
describe('a value of a header whose name says no secret, on stderr', () => {
  it('is left in the path that a command names', async () => {
    const cwd = join(await tempProject(), 'storefront');
    await mkdir(cwd);
    await writeFile(join(cwd, 'smokejumper.config.yaml'), 'baseURL: http://127.0.0.1:1\nhttp:\n  headers:\n    x-app: storefront\n');
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: join(cwd, 'logs'), HOME: join(cwd, 'home') });

    expect(await runCli(['runs'], f.io)).toBe(0);

    expect(f.stderr()).toContain(join(cwd, '.smokejumper', 'runs'));
  });
});

// a hint is a command to paste, so it is left whole; the values it repeats are the ones the person typed or the app's address
describe('the next steps of a command, on stderr', () => {
  it('are not masked, so that they can be pasted', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': 'baseURL: http://127.0.0.1:1/Canary_Key_123456\nhttp:\n  headers:\n    x-api-key: Canary_Key_123456\n' });
    // no hint is given in CI
    const f = fakeIo(cwd, { CI: '', SMOKEJUMPER_LOG_DIR: join(cwd, 'logs'), HOME: join(cwd, 'home') });

    await runCli(['init'], f.io);

    expect(f.stderr()).toContain('crawl http://127.0.0.1:1/Canary_Key_123456');
  });
});

describe('the text of a config error, in every command', () => {
  let raw: string[];
  beforeAll(async () => {
    raw = await Promise.all(
      [PASSWORD, CONTROLS].map(async (config) => {
        const cwd = await project(config);
        return loadProjectConfig(fakeIo(cwd).io, {}).then(() => '', (error: Error) => error.message);
      }),
    );
  });

  it('control: the errors of the loader hold the password and the control characters, so there is something to hide', () => {
    expect(raw[0]).toContain('hunter2');
    expect(raw[1]).toContain('\u001b]0;pwn\u0007\n::error::pwned');
  });

  const NAMED = COMMANDS.map((argv): [string, string[]] => [argv.join(' '), argv]);

  it.each(NAMED)('%s prints no password', async (name, argv) => {
    const printed = await output(argv, PASSWORD);

    expect(printed).not.toContain('hunter2');
    // control: the command got as far as the config and said so, unless it goes on without a word
    expect(printed.includes('invalid config key "framework"'), printed).toBe(!WITHOUT_A_WORD.includes(name));
  });

  it.each(NAMED)('%s prints no control character and no line that starts with ::', async (_name, argv) => {
    const printed = await output(argv, CONTROLS);

    // every character below a space but the line break itself
    expect(printed).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
    expect(printed.split('\n').filter((line) => line.startsWith('::'))).toEqual([]);
  });
});
