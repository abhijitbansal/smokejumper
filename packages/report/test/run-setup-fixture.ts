/**
 * Reports for the "Run setup" section (v0.4). Every shape is the one of `packages/core/src/types.ts` (`RunConfig`, `RunGit`,
 * `RunGitFile`): a builder here is parsed by `ReportSchema` in the tests, so a shape that drifts from the real one fails there.
 * The hostile builders put markup in every text field a report can hold in this section; `hostileGitStatus` is the one value
 * the schema refuses on purpose, because the page must escape what a hand-edited report holds as well.
 */
import type { Report, RunConfig, RunGit, RunGitFile } from '@smokejumper/core';
import { report } from './helpers';

/** The commit of the example line `5aa3f21, 2 files not committed`. */
export const COMMIT = '5aa3f21'.padEnd(40, 'c');
export const CONFIG_FILE = 'smokejumper.config.yaml';

/** Markup, an attribute break-out, a script and an entity, in one text. */
export const HOSTILE = `<img src=x onerror=alert(1)>"'&amp;<script>alert(2)</script>`;
/** A status the schema refuses (`^[ MADRCUT?!]{2}$`): a hand-edited report can hold it, and the page must still escape it. */
export const hostileGitStatus = '<b';

const DEFAULT_ROWS: ReadonlyArray<[key: string, value: string]> = [
  ['viewports', '[375,768,1440]'], ['crawl.maxPages', '50'], ['crawl.exclude', '[]'], ['perf.heavyPageKb', '3072'], ['perf.slowApiMs', '1000'],
  ['budget.maxMinutes', '10'], ['judge', '"off"'], ['capture.fullPage', 'false'], ['loginPaths', '["/login","/signin"]'], ['checks.security.rules.secret-in-url', '"on"'],
];

/** 3 settings that differ from the default (one of them a `set`), then the defaults: the run of the example line. */
export function exampleConfig(file: string | null = CONFIG_FILE): RunConfig {
  return {
    file,
    settings: [
      { key: 'viewports', value: '[390,1280]', state: 'changed', default: '[375,768,1440]' },
      { key: 'crawl.maxPages', value: '12', state: 'changed', default: '50' },
      { key: 'http.headers', value: '["x-preview-token"]', state: 'set' },
      ...DEFAULT_ROWS.slice(2).map(([key, value]) => ({ key, value, state: 'default' as const })),
    ],
    flags: [{ name: '--max-pages', value: '12' }, { name: '--quiet', value: 'true' }],
    env: ['SMOKEJUMPER_HEADERS', 'CI'],
  };
}

/** The settings of a config that has none of its own: every row is a default, as `crawl` of another site stores them. */
export function defaultsOnly(): RunConfig {
  return { file: null, settings: DEFAULT_ROWS.map(([key, value]) => ({ key, value, state: 'default' as const })), flags: [], env: [] };
}

/** What a crawl of another address stores: the rows of behaviour only, so no `baseURL` among them, and no file name. */
export function crawlElsewhereConfig(): RunConfig {
  return { file: null, settings: [{ key: 'viewports', value: '[375,768,1440]', state: 'default' }, { key: 'crawl.maxPages', value: '7', state: 'changed', default: '50' }], flags: [], env: [] };
}

export const withFindings = (base: Report, findings: Report['findings']): Report => ({ ...base, findings });

/** The bound of the schema: 200 settings, 40 of them changed, with keys and values of different lengths. */
export function bigConfig(): RunConfig {
  const settings = Array.from({ length: 200 }, (_, i): RunConfig['settings'][number] => ({
    key: `section${i % 7}.setting-number-${String(i).padStart(3, '0')}`,
    value: i % 9 === 0 ? JSON.stringify(`https://example.test/${'segment/'.repeat(24)}${i}`).slice(0, 200) : String(i * 17),
    state: i % 5 === 0 ? 'changed' : i % 23 === 0 ? 'set' : 'default',
  }));
  return { file: CONFIG_FILE, settings, flags: Array.from({ length: 100 }, (_, i) => ({ name: `--flag-${i}`, value: i % 2 === 0 ? 'true' : `value-${i}` })), env: Array.from({ length: 100 }, (_, i) => `SJ_VAR_${i}`) };
}

/** `markup` in the file name, every key, every value, every flag and every variable name. */
export function hostileConfig(): RunConfig {
  return {
    file: `${HOSTILE}.mts`,
    settings: [
      { key: `${HOSTILE}.key`, value: HOSTILE, state: 'changed' },
      { key: `set.${HOSTILE}`, value: `"${HOSTILE}"`, state: 'set' },
      { key: `other.${HOSTILE}`, value: HOSTILE, state: 'default' },
    ],
    flags: [{ name: `--${HOSTILE}`, value: HOSTILE }],
    env: [`${HOSTILE}_NAME`],
  };
}

/** A path of exactly 200 characters (the cut of `buildReport`), unbroken apart from one slash, and different for each `i` under 1000. */
export const longName = (i: number): string => `dir${i}/`.padEnd(197, 'x') + String(i).padStart(3, '0');

/** 30 files with 200-character names and every status git gives, then the files past the bound. */
export function bigFiles(): { files: RunGitFile[]; moreFiles: number } {
  const statuses = [' M', 'M ', 'MM', 'A ', 'AM', ' D', 'D ', 'R ', 'C ', '??', ' T', 'UU', 'DD', 'AA', '!!'];
  return { files: Array.from({ length: 30 }, (_, i) => ({ status: statuses[i % statuses.length]!, path: longName(i) })), moreFiles: 412 };
}

export const gitOf = (over: Partial<RunGit> = {}): RunGit => ({ commit: COMMIT, branch: 'feat/checkout-12', dirty: true, changedFiles: 2, files: [{ status: ' M', path: 'src/cart.ts' }, { status: '??', path: 'notes/todo.md' }], ...over });

interface Setup {
  id?: string;
  runName?: string | null;
  command?: 'run' | 'crawl' | 'baseline';
  config?: RunConfig | undefined;
  git?: RunGit | null | undefined;
  gitReason?: Report['run']['gitReason'];
  baseURL?: string;
}

/** A report with the setup of a run. A key left out of `setup` is left out of the report, as in a report written before 0.4. */
export function setupReport(setup: Setup = {}): Report {
  const base = report([]);
  const { id = 'shop-42', runName, command = 'crawl', config, git, gitReason, baseURL } = setup;
  const run: Report['run'] = { ...base.run, id, command, ...(baseURL === undefined ? {} : { baseURL }) };
  if (runName !== undefined) run.runName = runName;
  if (config !== undefined) run.config = config;
  if (git !== undefined) run.git = git;
  if (gitReason !== undefined) run.gitReason = gitReason;
  return { ...base, run };
}

/** The run of the design's example (config, git, the file, then the command and the run last). */
export const exampleReport = (): Report => setupReport({ config: exampleConfig(), git: gitOf() });
/**
 * The shapes task B really writes (the run of its `run-setup-leak` test, `.scratch/reports/b.md`): a branch and a path with the
 * mask `REDACTED`, the cut note `…[+208 characters #hash]`, `set` rows that hold a word and not a value (`http.credentials`),
 * `outside the project` for a path, `baseURL` and `concurrency` always `set`, flags whose value is `set`, and the names of variables.
 */
export function taskBReport(): Report {
  return setupReport({
    runName: 'nightly',
    config: {
      file: 'smokejumper.config.yaml',
      settings: [
        { key: 'baseURL', value: 'https://app.example.test:8443', state: 'set' },
        { key: 'viewports', value: '[375,768,1440]', state: 'default' },
        { key: 'auth', value: '["admin"]', state: 'set' },
        { key: 'http.headers', value: '["x-vercel-protection-bypass","x-token","x-env-header"]', state: 'set' },
        { key: 'http.credentials', value: 'set', state: 'set' },
        { key: 'model.baseURL', value: 'https://models.example.test', state: 'changed' },
        { key: 'model.apiKeyEnv', value: 'set', state: 'changed' },
        { key: 'model.pricing', value: 'set', state: 'set' },
        { key: 'cache.dir', value: 'outside the project', state: 'changed' },
        { key: 'budget.maxUsdPerRun', value: '0.37', state: 'changed' },
        { key: 'crawl.maxPages', value: '17', state: 'changed' },
        { key: 'crawl.exclude', value: '["/internal/acme-payroll/*"]', state: 'changed' },
        { key: 'baseline.file', value: 'outside the project', state: 'changed' },
        { key: 'impact.ignore', value: '["**"]', state: 'changed' },
        { key: 'runsDir', value: '.smokejumper/runs', state: 'default' },
        { key: 'concurrency', value: '8', state: 'set' },
      ],
      flags: [
        { name: '--json', value: 'true' }, { name: '--no-model', value: 'true' }, { name: '--changed', value: 'true' }, { name: '--base', value: 'HEAD' },
        { name: '--run-id', value: 'nightly' }, { name: '--config', value: 'set' }, { name: '--cwd', value: 'set' },
      ],
      env: ['SMOKEJUMPER_HEADERS', 'SMOKEJUMPER_API_KEY', 'PREVIEW_URL'],
    },
    git: {
      commit: '80d2c7c4'.padEnd(40, '1'), branch: 'feature/REDACTED-ghp_…REDACTED', dirty: true, changedFiles: 4,
      files: [
        { status: ' A', path: `${'d'.repeat(30)}/eeeeeeeeeee/…[+208 characters #242fb6e0]` },
        { status: '??', path: 'ghp_…REDACTED.txt' },
        { status: '??', path: 'REDACTED.txt' },
        { status: '??', path: 'notes-quarterly.txt' },
      ],
    },
  });
}

/** A report of 0.3: no `config`, a git of three keys and a count, and no file names. */
export function v03Report(): Report {
  return setupReport({ git: { commit: COMMIT, branch: 'main', dirty: true, changedFiles: 3 } });
}

/** A run with the 200 settings, the 30 long names (and 412 more), 100 flags and 100 variables: every list at its bound. */
export function fullReport(): Report {
  return setupReport({ config: bigConfig(), git: gitOf({ changedFiles: 442, ...bigFiles() }) });
}

/** Markup in the run name, the file name, every setting, flag and variable, the branch and every path. The status is the schema's own. */
export function hostileReport(): Report {
  return setupReport({
    runName: HOSTILE,
    config: hostileConfig(),
    git: gitOf({ branch: HOSTILE, files: [{ status: ' M', path: HOSTILE }, { status: '??', path: `${HOSTILE}/${HOSTILE}` }], moreFiles: 3, changedFiles: 5 }),
  });
}
