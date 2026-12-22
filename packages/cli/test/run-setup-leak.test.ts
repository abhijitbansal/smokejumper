// The leak test of the run setup (v0.4 design, section 3). A report is made to be sent to somebody, so a secret must not get into it
// by way of the config, the flags, the environment, a branch name or a file name. A whole run goes through `runCli` in a real git
// repository (`--changed` finds no spec to run, so no browser starts), with a secret in every place that can hold one, and then
// every surface the run writes is read: report.json, report.html, the shareable copy, `--json`, summary.md, the pull request
// comment (the text `comment` posts), the run log and stderr.
//
// Two kinds of secret are placed. A token has a known shape (a GitHub token), so redaction masks it wherever it stands. A text of no
// shape (`hunter2-like-...`) can be found only by what the session knows: the values of the headers, the password and the
// environment. A place the setup never stores (a user name of an address, a path, a pricing name) holds a text of no shape that is
// not known, to show that the allowlist, and not the redaction, keeps it out.
//
// What may appear, on purpose, is one table (ON_PURPOSE): names a reader needs and a project owner chose, in report.json, `--json` and
// the report page only. The rest is a test that nothing else does.
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ReportSchema, type Report } from '@smokejumper/core';
import { renderMarkdown } from '@smokejumper/report';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
import { configYaml } from './helpers';

scrubGitEnv();

/** A token of a known shape: `gh[pousr]_` and 36 letters or digits or more. `tag` makes each place's token its own. */
const token = (tag: string): string => `ghp_${`${tag}Zq8Wx3Lm9Rt2Vb7Nc5Hd1Ks4Jf6Gp0YyUuIiOoEeAa`.slice(0, 40)}`;

/** Secrets of no shape. The ones the session knows are in the header, the password and the environment: the rest is not known to it. */
const PLAIN = {
  header: 'hunter2-like-header',
  password: 'hunter2-like-password',
  envHeader: 'hunter2-like-env-header',
  urlPassword: 'hunter2-like-url-password',
  modelPath: 'hunter2-like-model-path',
  keyAsName: 'hunter2-like-key',
  pricing: 'hunter2-like-pricing',
  storage: 'hunter2-like-storage',
  cache: 'hunter2-like-cache',
  baseline: 'hunter2-like-baseline',
  apiKeyValue: 'hunter2-like-api-key-value',
  previewUrl: 'hunter2-like-preview',
  unlisted: 'hunter2-like-unlisted',
  flagUrl: 'hunter2-like-flag-url',
};
const TOKEN = {
  header: token('H'), query: token('Q'), model: token('M'), branch: token('B'), file: token('F'), deep: token('D'), flagUrl: token('G'), flagQuery: token('P'),
};

/** The folder names of the owner's computer: a path under it must never be stored. */
const HOME_FOLDER = 'jane-acme-client';
const BRANCH = `feature/${PLAIN.header}-${TOKEN.branch}`;
const DEEP_FILE = `${'d'.repeat(180)}/${'e'.repeat(11)}/${TOKEN.deep}-${'z'.repeat(190)}.txt`;

/** What may be in report.json, `--json` and the report page, and in no other surface (design section 3: names, never a value). */
const ON_PURPOSE = {
  'a header name': 'x-vercel-protection-bypass',
  'a sign-in name': 'admin',
  'a file name': 'notes-quarterly.txt',
  'the config file name': 'smokejumper.config.yaml',
  'the origin of the model address': 'https://models.example.test',
  'a glob the project excludes': '/internal/acme-payroll/*',
  'the name of a variable of the environment': 'SMOKEJUMPER_HEADERS',
};

const SPEC = '---\nroute: /page\npurpose: test\nstatus: approved\n---\n';

interface Surfaces {
  reportJson: string;
  reportHtml: string;
  shareable: string;
  jsonOut: string;
  summaryMd: string;
  comment: string;
  log: string;
  stderr: string;
  code: number;
}

function configFor(baseURL: string): Record<string, unknown> {
  const outside = `/Users/${HOME_FOLDER}`;
  return {
    baseURL,
    framework: 'generic',
    auth: { admin: { storageState: `${outside}/.auth/admin-${PLAIN.storage}.json`, setup: `${outside}/login-${PLAIN.storage}.mjs` } },
    http: { headers: { 'x-vercel-protection-bypass': PLAIN.header, 'x-token': TOKEN.header }, credentials: { username: 'ci-user-name', password: PLAIN.password } },
    app: { version: '1.4.2' },
    model: {
      baseURL: `https://models.example.test/v1/${PLAIN.modelPath}?key=${TOKEN.model}`,
      apiKeyEnv: `sk-${PLAIN.keyAsName}`,
      pricing: { [`acme-${PLAIN.pricing}`]: { inputPerMTok: 1, outputPerMTok: 2 } },
    },
    cache: { dir: `${outside}/cache-${PLAIN.cache}` },
    baseline: { file: `${outside}/baseline-${PLAIN.baseline}.json` },
    crawl: { auth: 'admin', exclude: ['/internal/acme-payroll/*'], maxPages: 17 },
    budget: { maxUsdPerRun: 0.37 },
    impact: { ignore: ['**'] },
  };
}

/** A project in a folder under a name of the owner's, on a branch whose name holds secrets, with uncommitted files whose names do too. */
async function project(baseURL: string): Promise<{ root: string; configPath: string }> {
  const root = join(await realpath(await makeTempDir('sj-leak-')), HOME_FOLDER, 'project');
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', BRANCH);
  const configPath = join(root, 'smokejumper.config.yaml');
  writeFiles(root, { 'smokejumper/specs/page.md': SPEC, 'smokejumper.config.yaml': configYaml(configFor(baseURL)) });
  commitAll(root, 'base');
  writeFiles(root, {
    'notes-quarterly.txt': 'x',
    [`${TOKEN.file}.txt`]: 'x',
    [`${PLAIN.header}.txt`]: 'x',
    [DEEP_FILE]: 'x',
  });
  // an untracked folder is one entry: this marks the file itself, so that its long path is listed
  git(root, 'add', '-N', DEEP_FILE);
  return { root, configPath };
}

async function runOnce(viaFlag: boolean): Promise<Surfaces> {
  const flagURL = `https://ci:${PLAIN.flagUrl}@preview.example.test:9443/p?token=${TOKEN.flagQuery}&ref=${TOKEN.flagUrl}`;
  const configURL = `https://ci:${PLAIN.urlPassword}@app.example.test:8443/shop?token=${TOKEN.query}&ref=${PLAIN.header}`;
  const { root, configPath } = await project(configURL);
  const home = await realpath(await makeTempDir('sj-leak-home-'));
  const logDir = await makeTempDir('sj-leak-log-');
  const f = fakeIo(root, {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: home,
    SMOKEJUMPER_LOG_DIR: logDir,
    SMOKEJUMPER_HEADERS: `x-env-header: ${PLAIN.envHeader}`,
    SMOKEJUMPER_API_KEY: PLAIN.apiKeyValue,
    PREVIEW_URL: `https://u:${PLAIN.previewUrl}@preview.example.test`,
    MY_COMPANY_SECRET: PLAIN.unlisted,
  });
  const argv = ['run', '--cwd', root, '--config', configPath, '--changed', '--base', 'HEAD', '--run-id', 'nightly', '--no-model', '--json', ...(viaFlag ? ['--base-url', flagURL] : [])];

  const code = await runCli(argv, f.io);

  const report = /^report: (.+)$/m.exec(f.stderr())?.[1];
  if (report === undefined) throw new Error(`no report line in stderr:\n${f.stderr()}`);
  const runDir = join(report, '..');
  const read = (name: string): string => readFileSync(join(runDir, name), 'utf8');
  const shareable = readdirSync(runDir).find((name) => name.endsWith('.html') && name !== 'report.html');
  if (shareable === undefined) throw new Error(`no shareable copy in ${runDir}`);
  const [logFile] = readdirSync(logDir);
  return {
    reportJson: read('report.json'),
    reportHtml: read('report.html'),
    shareable: read(shareable),
    jsonOut: f.stdout(),
    summaryMd: read('summary.md'),
    comment: renderMarkdown(JSON.parse(read('report.json')) as Report, { runUrl: 'https://github.com/o/r/actions/runs/1' }),
    log: readFileSync(join(logDir, logFile as string), 'utf8'),
    stderr: f.stderr(),
    code,
  };
}

const SURFACES = ['reportJson', 'reportHtml', 'shareable', 'jsonOut', 'summaryMd', 'comment', 'log', 'stderr'] as const;
/** the surfaces that hold the report as the owner's: names are allowed there */
const OWNERS = ['reportJson', 'jsonOut'] as const;
/** the surfaces that must never hold a name or a setting of the project's */
const NEVER_NAMES = ['summaryMd', 'comment', 'log', 'stderr'] as const;

const SECRETS: string[] = [...Object.values(PLAIN), ...Object.values(TOKEN).map((t) => t.slice(4)), TOKEN.deep.slice(4, 11), 'ci-user-name', '.auth/admin', 'login-hunter2'];
/**
 * The folder of the owner's computer is in the paths the command prints (`report: <path>`) and in the `cwd` of the run log, as before
 * this work; the files that are made to be sent must not hold it.
 */
const NOT_IN_REPORT_FILES = [HOME_FOLDER];
const REPORT_FILES = ['reportJson', 'reportHtml', 'shareable', 'jsonOut', 'summaryMd', 'comment'] as const;

/** where `secret` stands in `text`, for the message of a failure */
function around(text: string, secret: string): string {
  const at = text.indexOf(secret);
  return at < 0 ? '' : `: ...${text.slice(Math.max(0, at - 60), at + secret.length + 20)}...`;
}

describe.each([
  ['the address of the config', false],
  ['--base-url', true],
])('a run with a secret in every place, the address from %s', (_name, viaFlag) => {
  let s: Surfaces;
  beforeAll(async () => {
    s = await runOnce(viaFlag);  }, 60_000);

  it('runs, and writes a report that parses with the setup in it', () => {
    expect(s.code).toBe(0);
    const report = ReportSchema.parse(JSON.parse(s.reportJson));
    expect(report.run.config?.file).toBe('smokejumper.config.yaml');
    expect(report.run.config?.settings.length).toBeGreaterThan(30);
    expect(report.run.git?.files?.map((f) => f.path)).toContain('notes-quarterly.txt');
  });

  it.each(SURFACES)('%s holds no secret: no token, no text of the session, no folder of the owner', (surface) => {
    // a boolean, so that a failure names the secret and does not print a whole page
    for (const secret of SECRETS) expect(s[surface].includes(secret), `${surface} holds ${secret}${around(s[surface], secret)}`).toBe(false);
  });

  it.each(REPORT_FILES)('%s holds no folder of the owner\'s computer', (surface) => {
    for (const name of NOT_IN_REPORT_FILES) expect(s[surface].includes(name), `${surface} holds ${name}${around(s[surface], name)}`).toBe(false);
  });

  it.each(Object.entries(ON_PURPOSE))('shows %s in report.json and in --json', (_what, text) => {
    for (const surface of OWNERS) expect(s[surface].includes(text), `${surface} lacks ${text}`).toBe(true);
  });

  it.each(Object.entries(ON_PURPOSE))('shows %s in no summary.md, no comment, no log and no stderr line', (_what, text) => {
    for (const surface of NEVER_NAMES) expect(s[surface].includes(text), `${surface} holds ${text}`).toBe(false);
  });

  it('lists the uncommitted files in report.json, whose names with the count of the rest add up to the files that are not committed', () => {
    const git = ReportSchema.parse(JSON.parse(s.reportJson)).run.git;

    expect(git?.changedFiles).toBe(4);
    expect((git?.files?.length ?? 0) + (git?.moreFiles ?? 0)).toBe(git?.changedFiles);
  });

  it('keeps the long name that holds a token across the cut: the report parses and no fragment of the token is in it', () => {
    const paths = ReportSchema.parse(JSON.parse(s.reportJson)).run.git?.files?.map((f) => f.path) ?? [];
    const long = paths.find((p) => p.startsWith('d'.repeat(180)));

    // the token is masked before the cut, so the cut note comes where the mask began and no part of the token is left
    expect(long).toBeDefined();
    expect(long).toMatch(/…\[\+\d+ characters #[0-9a-f]{8}\]$/);
    expect(long?.length).toBeLessThan(DEEP_FILE.length);
  });

  it('replaces a known secret in the branch name and in a file name, and masks a token in both', () => {
    const git = ReportSchema.parse(JSON.parse(s.reportJson)).run.git;

    expect(git?.branch).toBe('feature/REDACTED-ghp_…REDACTED');
    expect(git?.files?.map((f) => f.path)).toContain('REDACTED.txt');
    expect(git?.files?.map((f) => f.path)).toContain('ghp_…REDACTED.txt');
  });

  it('shows the address of the run as its origin in the settings, from the flag when there is one', () => {
    const baseURL = ReportSchema.parse(JSON.parse(s.reportJson)).run.config?.settings.find((x) => x.key === 'baseURL');

    expect(baseURL).toEqual({ key: 'baseURL', value: viaFlag ? 'https://preview.example.test:9443' : 'https://app.example.test:8443', state: 'set' });
  });

  it('stores run.baseURL as origin and path with no query, from the flag when there is one (S12)', () => {
    const { baseURL } = ReportSchema.parse(JSON.parse(s.reportJson)).run;

    expect(baseURL).not.toContain('?');
    expect(baseURL.endsWith(viaFlag ? '/p' : '/shop')).toBe(true);
  });

  it('names the variables of the environment that the run read and none that is not on the list (the run is --no-model and its address is not PREVIEW_URL, so neither of those two, L7)', () => {
    const config = ReportSchema.parse(JSON.parse(s.reportJson)).run.config;

    expect(config?.env).toEqual(['SMOKEJUMPER_HEADERS']);
    expect(s.reportJson).not.toContain('MY_COMPANY_SECRET');
  });

  it('shows the flags the user typed by the allowlist: a path as set, an address as its origin', () => {
    const flags = ReportSchema.parse(JSON.parse(s.reportJson)).run.config?.flags;

    // by name: the order is that of the options of the command, not of the line
    expect(Object.fromEntries((flags ?? []).map((f) => [f.name, f.value]))).toEqual({
      '--cwd': 'set',
      '--config': 'set',
      '--changed': 'true',
      '--base': 'HEAD',
      '--run-id': 'nightly',
      '--no-model': 'true',
      '--json': 'true',
      ...(viaFlag ? { '--base-url': 'https://preview.example.test:9443' } : {}),
    });
  });
});
