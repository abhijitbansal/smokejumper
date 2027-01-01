// Whether GitHub itself keeps the secrets from this job (0.10.0): it does for a pull request from a fork and for Dependabot. Then the
// sign-ins that lack a variable are left out and the rest is tested. In every other job a missing variable is a mistake, and an error.
import { readFile } from 'node:fs/promises';
import { missingSignInEnv, redactDeep, type RunCi } from '@smokejumper/core';
import { shownName, type ResolvedConfig, type Spec } from '@smokejumper/spec';
import type { Io } from '../io';

type Env = Io['env'];
export type WithheldWhy = NonNullable<RunCi['withheld']>['why'];

export interface Withheld {
  why: WithheldWhy;
  /** the sign-ins that cannot run, sorted */
  signIns: string[];
  /** the variables they lack */
  missing: string[];
}

/** At most as many spec ids as the schema of the report takes. */
const MAX_SPECS = 50;

interface PullEvent {
  pull_request?: null | { head?: { repo?: { full_name?: string } | null }; base?: { repo?: { full_name?: string } } };
}

/** The event of the job; null when there is none that can be read, which withholds nothing. */
async function eventOf(path: string | undefined): Promise<PullEvent | null> {
  if (!path) return null;
  try {
    return JSON.parse(await readFile(path, 'utf8')) as PullEvent | null;
  } catch {
    // without the event nothing says that secrets are withheld, so a missing variable stays the error it is
    return null;
  }
}

/** The events in which a pull request from a fork gets no secrets. `pull_request_target` gets those of the repository, for a fork too. */
const PULL_EVENTS = new Set(['pull_request', 'pull_request_review', 'pull_request_review_comment']);
/**
 * The events in which Dependabot gets none of the secrets of Actions, as GitHub lists them
 * (docs.github.com/en/code-security/reference/supply-chain-security/dependabot-on-actions). Any other event, such as `workflow_run`
 * after one of Dependabot's, has the secrets: a variable that is missing there is a mistake.
 */
const DEPENDABOT_EVENTS = new Set([...PULL_EVENTS, 'push', 'create', 'deployment', 'deployment_status']);

export async function secretsWithheld(env: Env): Promise<WithheldWhy | null> {
  const event = env.GITHUB_EVENT_NAME ?? '';
  if (env.GITHUB_ACTIONS !== 'true') return null;
  if (env.GITHUB_ACTOR === 'dependabot[bot]' && DEPENDABOT_EVENTS.has(event)) return 'dependabot';
  if (!PULL_EVENTS.has(event)) return null;
  const pull = (await eventOf(env.GITHUB_EVENT_PATH))?.pull_request;
  // the repository of a fork that was deleted is null
  return pull != null && pull.head?.repo?.full_name !== pull.base?.repo?.full_name ? 'fork' : null;
}

/** The sign-ins of `used` that lack a variable in a job that GitHub gives no secrets; null when there is none, or the job has its secrets. */
export async function withheldOf(config: ResolvedConfig, used: Iterable<string>, env: Env): Promise<Withheld | null> {
  // a name that the config does not have is an error of the run, which says where it stands
  const known = [...new Set(used)].filter((name) => Object.hasOwn(config.auth, name)).sort();
  const lacking = known.map((name) => ({ name, missing: missingSignInEnv(config, name, env) })).filter(({ missing }) => missing.length > 0);
  if (lacking.length === 0) return null;
  const why = await secretsWithheld(env);
  return why === null ? null : { why, signIns: lacking.map(({ name }) => name), missing: [...new Set(lacking.flatMap(({ missing }) => missing))] };
}

/** What the job says of it before it starts, which is also the reason of a job that then has nothing to test. */
export function withheldWords({ why, signIns, missing }: Withheld): string {
  const names = signIns.map(shownName).join(', ');
  const left = `so what needs the sign-in ${names} is left out`;
  if (why === 'fork') return `GitHub gives a pull request from a fork no secrets, ${left}`;
  return `GitHub gives Dependabot none of the secrets of Actions, ${left}. Dependabot has secrets of its own: ${missing.map((name) => `gh secret set ${name} --app dependabot`).join(' && ')}`;
}

export const needsWithheld = (withheld: Withheld | undefined, spec: Spec): boolean => spec.frontmatter.auth !== undefined && withheld?.signIns.includes(spec.frontmatter.auth) === true;

/** `ci` of a report with the run's secrets taken out of the names in it: a spec id is a file name, and a sign-in a key of the config. */
export function maskedCi(ci: RunCi, scrub: (text: string) => string): RunCi {
  if (ci.withheld === undefined) return ci;
  const { signIns, specs, ...rest } = ci.withheld;
  return { ...ci, withheld: redactDeep({ ...rest, signIns: signIns.map(scrub), specs: specs.map(scrub) }) };
}

/** What the report says was left out: the specs, and for a crawl its own sign-in. Nothing when this run needed none of them. */
export function withheldInReport(withheld: Withheld | undefined, specs: readonly Spec[], crawlAuth?: string): Pick<RunCi, 'withheld'> {
  const signIns = [...new Set([...specs.flatMap((spec) => spec.frontmatter.auth ?? []), ...(crawlAuth === undefined ? [] : [crawlAuth])])].sort();
  if (withheld === undefined || signIns.length === 0) return {};
  return { withheld: { why: withheld.why, signIns, specs: specs.slice(0, MAX_SPECS).map((spec) => spec.id), more: Math.max(0, specs.length - MAX_SPECS) } };
}
