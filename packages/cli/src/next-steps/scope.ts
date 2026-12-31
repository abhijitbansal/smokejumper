import type { HintContext } from './types';

/**
 * Every option of `run` and `crawl`, said once: it either narrows what the run looked at, or it does not. A command that records
 * or draws from the whole project (`baseline`) is not offered after a narrowed run: it would take in what nobody looked at. A test
 * fails for an option of either command that is in neither list, so a new option is decided before it can be forgotten.
 */
export const NARROWS_THE_RUN: Readonly<Record<string, string>> = {
  '--spec': 'only the specs that match are run',
  '--tag': 'only the specs with the tag are run',
  '--exclude': 'the pages it names are not visited, and `baseline` without it would visit them',
  '--changed': 'only the specs the diff touches are run',
  '--base': 'the ref of --changed, which narrows the run',
  '--head': 'the ref of --changed, which narrows the run',
  '--allow-empty': 'it belongs to --changed, --spec and --tag, which narrow the run',
  '--ci': 'it runs what the ci block says: by default only the specs the change affects',
  '--scope': 'with --ci, changed runs only the specs the change affects',
  '--checks': 'with --ci, the checks it leaves out do not run, and `baseline` would record what they find',
  '--max-pages': 'the crawl stops after that many pages',
  '--viewports': 'the crawl looks at those screen sizes only',
  '--auth': 'the crawl is signed in, so it sees pages that the others do not, and `baseline` cannot repeat the sign-in',
};

export const KEEPS_THE_SCOPE: Readonly<Record<string, string>> = {
  '--base-url': 'the address the run was made against: a hint repeats it',
  '--dev-server': 'which checks apply, not which pages: a hint repeats it',
  '--ignore-robots': 'the crawl takes more pages, not fewer: a command without it looks at nothing the person did not',
  '--lighthouse': 'an extra audit of the pages the run visits, which never gates',
  '--json': 'how the result is printed',
  '--no-model': 'whether the model may be called, not which pages are looked at',
  '--no-judge': 'whether the advisory judge runs, not which pages are looked at',
  '--ai': 'with --ci, whether the model may be called, not which pages are looked at',
  '--run-id': 'the group the run is filed under',
  '--project': 'whose specs, sign-in and baseline a crawl of another address uses, not which pages it visits',
};

/**
 * `<flag> <command>`: an option the person typed that the hinted command lacks, and whose loss makes it do more than they agreed to
 * (`plan --all` crawls the app from the base URL, with no sign-in and no page cap). The hint keeps its reason and has no command. A
 * pair is here only when the command lacks the flag, which a test checks against the real options.
 */
export const LOSING_IT_WIDENS: Readonly<Record<string, string>> = {
  '--auth plan': 'plan --all crawls signed out, so it would draft only what a signed-out crawl finds and not the pages the signed-in crawl saw',
  '--max-pages plan': 'plan --all crawls from the base URL with no page cap, so it would visit more pages than the person allowed',
};

/** The first flag of a narrowing kind that the person typed on this command line, or undefined: what stops a hint from taking in more than they looked at. */
export function narrowedBy(ctx: Pick<HintContext, 'given'>): string | undefined {
  return ctx.given.map((g) => g.flag).find((flag) => flag in NARROWS_THE_RUN);
}

/**
 * The commands (by path) that can call a model, so that a hint for one of them, after the person typed `--no-model`, must carry it
 * or offer no command at all. A crawl builds no model client (`buildAi` runs for a run only), `baseline` turns the model off before
 * it runs, and `review`, `analyze` and `plan --pack` only write the pack that the person's own agent reads.
 */
export const CALLS_A_MODEL: ReadonlySet<string> = new Set(['run', 'plan']);

/** The commands that make no model call, or that no hint offers, each with the reason. A test fails for a command of the program in neither list. */
export const CALLS_NO_MODEL: Readonly<Record<string, string>> = {
  init: 'it writes a config file',
  'auth from-chrome': 'it copies a sign-in from the browser',
  'auth login': 'it opens a browser for a sign-in by hand',
  crawl: 'a crawl builds no model client (only a run does)',
  impact: 'it reads the git diff and the specs',
  routes: 'it lists routes from files, and from links with --crawl',
  baseline: 'it turns the model off before it runs (recordBaseline)',
  ignore: 'it reads a report and writes the ignore file',
  report: 'it opens a page that exists',
  runs: 'it lists folders',
  'logs list': 'it reads the tool\'s own log',
  'logs show': 'it reads the tool\'s own log',
  review: 'it writes a pack for the person\'s own agent, or records an answer',
  analyze: 'it computes statistics, or writes a pack for the person\'s own agent',
  compare: 'it compares two reports',
  history: 'it reads the reports of past runs',
  'spec proposals': 'it prints what a review proposed',
  'spec accept': 'it applies one proposal',
  ci: 'it calls one only when the config or `--ai on` says so, and no hint offers it',
  comment: 'it posts the summary of a report',
  'skills install': 'it copies files',
  'skills status': 'it compares files',
};
