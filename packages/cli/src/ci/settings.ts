// The settings of one CI job (D676): each value of the `ci` block, or of the flag that wins over it, checked and with its source.
// Nothing here reads a file or the network, so `ci --print` and the job itself cannot disagree.
import { resolve } from 'node:path';
import {
  CI_AI, CI_SCOPES, CI_TESTS, DEFAULT_WAIT_SECONDS, isInnerFolder, MAX_WAIT_SECONDS,
  type CiAi, type CiScope, type CiTest, type ConfigCheckId, type ResolvedConfig, type Spec,
} from '@smokejumper/spec';
import { checkList, isError, oneOf, typed } from '../commands/ci-run';
import { plainLine, redactTyped } from '../text';

/** The flags of `smokejumper ci` as they were typed. */
export interface CiFlags {
  test?: string;
  gate?: string;
  checks?: string;
  scope?: string;
  ai?: string;
  /** false: `--no-judge` */
  judge?: boolean;
  start?: string;
  serve?: string;
  wait?: string;
  baseUrl?: string;
  base?: string;
}

/** Where the app comes from: a command to run, a folder to serve (absolute), or it runs already. */
export type AppPlan = { kind: 'start'; command: string } | { kind: 'serve'; folder: string } | { kind: 'running' };
export type CiSource = 'flag' | 'config' | 'default';
export type CiSettingName = 'test' | 'gate' | 'checks' | 'scope' | 'ai' | 'app' | 'url' | 'waitSeconds';

export interface CiSettings {
  test: 'specs' | 'crawl' | 'both';
  /** why this is what the job tests, as a sentence without its end */
  why: string;
  gate: boolean;
  app: AppPlan;
  url: string;
  waitSeconds: number;
  /** `all`, or check ids joined by commas: what `--checks` takes */
  checks: string;
  scope: CiScope;
  ai: CiAi;
  judge: boolean;
  /** absolute */
  folders: { specs: string; runs: string; cache: string };
  from: Record<CiSettingName, CiSource>;
}

type Failed = { error: string };

/** The folder of the specs when the config names none: a new project has not made it yet. */
const DEFAULT_SPECS_DIR = 'smokejumper/specs';
const SWITCH = ['on', 'off'] as const;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const counted = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const source = (flag: unknown, isDefault: boolean): CiSource => (flag !== undefined ? 'flag' : isDefault ? 'default' : 'config');

/** What `auto` comes to. A draft counts as no spec: it never fails a run, so a project with drafts only would pass whatever is wrong. */
function chosen(specs: readonly Spec[]): Pick<CiSettings, 'test' | 'why'> {
  const approved = specs.filter((s) => s.frontmatter.status === 'approved').length;
  if (approved > 0) return { test: 'specs', why: `${counted(approved, 'spec')} ${approved === 1 ? 'is' : 'are'} approved, so the specs run` };
  const none = specs.length === 0 ? 'there is no spec' : `no spec is approved (${counted(specs.length, 'draft')})`;
  return { test: 'crawl', why: `${none}, so the site is crawled` };
}

function testOf(flag: CiTest | undefined, config: ResolvedConfig, specs: readonly Spec[], specsDirExists: boolean): Pick<CiSettings, 'test' | 'why'> | Failed {
  const test = flag ?? config.ci.test;
  const name = flag === undefined ? 'ci.test' : '--test';
  const folder = plainLine(config.specsDir);
  if (test !== 'crawl' && !specsDirExists && config.specsDir !== DEFAULT_SPECS_DIR) {
    return { error: `specsDir in the config is ${folder}, and that folder does not exist` };
  }
  if (test === 'auto') return chosen(specs);
  if (test !== 'crawl' && specs.length === 0) {
    return { error: `${name} is ${test}, and there is no spec in ${folder}. Add one, or set ${name} to auto or crawl` };
  }
  return { test, why: `${name} is ${test}` };
}

function waitOf(flag: string | undefined, config: ResolvedConfig): number | Failed {
  if (flag === undefined) return config.ci.app.waitSeconds;
  const seconds = /^\d{1,5}$/.test(flag) ? Number(flag) : 0;
  if (seconds >= 1 && seconds <= MAX_WAIT_SECONDS) return seconds;
  return { error: `--wait ${typed(flag)} is not a whole number of seconds from 1 to ${MAX_WAIT_SECONDS}` };
}

function urlOf(flag: string | undefined, config: ResolvedConfig): string | Failed {
  if (flag === undefined) return config.ci.app.url ?? config.baseURL;
  const isWeb = URL.canParse(flag) && ['http:', 'https:'].includes(new URL(flag).protocol);
  return isWeb ? flag : { error: `--base-url ${typed(flag)} is not an absolute http(s) URL` };
}

function appOf({ start, serve }: CiFlags, config: ResolvedConfig, url: string): AppPlan | Failed {
  if (start !== undefined && serve !== undefined) {
    return { error: "--start and --serve do not go together: --start runs your own server, --serve is one of smokejumper's" };
  }
  if (start !== undefined && start.trim() === '') return { error: '--start needs a command' };
  if (serve !== undefined && (serve === '' || !isInnerFolder(serve))) {
    return { error: `--serve ${typed(serve)} is not a folder inside the project, as a relative path` };
  }
  const { app } = config.ci;
  const command = start ?? (serve === undefined ? app.start : undefined);
  if (command !== undefined) return { kind: 'start', command };
  const folder = serve ?? app.serve;
  if (folder === undefined) return { kind: 'running' };
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'http:' || !LOOPBACK.has(hostname)) {
    const name = serve === undefined ? 'ci.app.serve' : '--serve';
    return { error: `${name} needs an http address of this machine, such as http://localhost:4173, and the address is ${plainLine(redactTyped(url))}. Set ci.app.url` };
  }
  return { kind: 'serve', folder: resolve(config.root, folder) };
}

/** Where each value comes from. A value of the config that is the default reads as the default: which of the two it was changes nothing. */
function sourcesOf(flags: CiFlags, ci: ResolvedConfig['ci']): CiSettings['from'] {
  return {
    test: source(flags.test, ci.test === 'auto'),
    gate: source(flags.gate, ci.gate),
    checks: source(flags.checks, ci.checks === 'all'),
    scope: source(flags.scope, ci.scope === 'changed'),
    ai: source(flags.ai, ci.ai === 'off'),
    app: source(flags.start ?? flags.serve, ci.app.start === undefined && ci.app.serve === undefined),
    url: source(flags.baseUrl, false),
    waitSeconds: source(flags.wait, ci.app.waitSeconds === DEFAULT_WAIT_SECONDS),
  };
}

const shownChecks = (checks: 'all' | readonly ConfigCheckId[]): string => (checks === 'all' ? 'all' : checks.join(','));

/** What the job does. `specs` are the project's, `specsDirExists` says whether their folder is there. */
export function ciSettings(flags: CiFlags, config: ResolvedConfig, specs: readonly Spec[], specsDirExists: boolean): CiSettings | Failed {
  const { ci } = config;
  const test = oneOf('--test', flags.test, CI_TESTS);
  if (isError(test)) return test;
  const gate = oneOf('--gate', flags.gate, SWITCH);
  if (isError(gate)) return gate;
  const checks = checkList(flags.checks);
  if (isError(checks)) return checks;
  const scope = oneOf('--scope', flags.scope, CI_SCOPES);
  if (isError(scope)) return scope;
  const ai = oneOf('--ai', flags.ai, CI_AI);
  if (isError(ai)) return ai;
  const waitSeconds = waitOf(flags.wait, config);
  if (isError(waitSeconds)) return waitSeconds;
  const url = urlOf(flags.baseUrl, config);
  if (isError(url)) return url;
  const app = appOf(flags, config, url);
  if (isError(app)) return app;
  const what = testOf(test, config, specs, specsDirExists);
  if (isError(what)) return what;
  return {
    ...what,
    gate: gate === undefined ? ci.gate : gate === 'on',
    app,
    url,
    waitSeconds,
    checks: shownChecks(checks ?? ci.checks),
    scope: scope ?? ci.scope,
    ai: ai ?? ci.ai,
    judge: flags.judge !== false,
    folders: {
      specs: resolve(config.root, config.specsDir),
      runs: resolve(config.root, config.runsDir),
      cache: resolve(config.root, config.cache.dir),
    },
    from: sourcesOf(flags, ci),
  };
}
