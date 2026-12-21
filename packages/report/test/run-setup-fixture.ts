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
export const CONFIG_FILE = 'smokejumper.config.mts';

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
      { key: 'viewports', value: '[390,1280]', state: 'changed' },
      { key: 'crawl.maxPages', value: '12', state: 'changed' },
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

/** The run of the design's example: `Run setup: crawl shop-42 · smokejumper.config.mts, 3 changed · 5aa3f21, 2 files not committed`. */
export const exampleReport = (): Report => setupReport({ config: exampleConfig(), git: gitOf() });
export const EXAMPLE_LINE = 'Run setup: crawl shop-42 · smokejumper.config.mts, 3 changed · 5aa3f21, 2 files not committed';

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
