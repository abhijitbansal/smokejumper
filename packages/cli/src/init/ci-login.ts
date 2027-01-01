/** The login of the app in CI (D706): which variables the step of the Action passes to the sign-in script. Names only, never a value. */
import { resolve } from 'node:path';
import { redactText } from '@smokejumper/core';
import { loadSpecs, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from '../io';
import { plainLine } from '../text';

/** What the script of `init` reads: `AUTH_SETUP_TEMPLATE`, and `auth.user.env` of a new config. */
export const SIGN_IN_VARIABLES: readonly string[] = ['SMOKEJUMPER_USER_EMAIL', 'SMOKEJUMPER_USER_PASSWORD'];

export interface CiLogin {
  names: string[];
  /** false: nothing that CI runs uses a sign-in with `env`, so the lines are written as comments */
  live: boolean;
  /** why a sign-in that CI uses cannot work there yet */
  check: string[];
}

type SignIns = ResolvedConfig['auth'];

async function approvedSignIns(config: ResolvedConfig, io: Io): Promise<string[]> {
  const warn = (what: string, error: Error): void => io.err(`warning: could not read ${what} for the workflow: ${plainLine(redactText(error.message))}\n`);
  try {
    const { specs, errors } = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    for (const error of errors) warn('every spec', error);
    return specs.flatMap(({ frontmatter: { status, auth } }) => (status === 'approved' && auth !== undefined ? [auth] : []));
  } catch (e) {
    warn('the specs', e as Error);
    return [];
  }
}

const variablesOf = (auth: SignIns, names: readonly string[]): string[] => [...new Set(names.flatMap((name) => auth[name]?.env ?? []))];

/** GitHub refuses a secret with such a name. */
const RESERVED = /^GITHUB_/i;

function whyNotReady(name: string, { setup, env }: SignIns[string]): string[] {
  if (setup === undefined) return [`auth.${plainLine(name)}: it has no setup script, and the saved sign-in of this computer is not in CI`];
  if (env === undefined) return [`auth.${plainLine(name)}: it has no env, so the workflow cannot pass what its script reads`];
  const reserved = env.filter((variable) => RESERVED.test(variable));
  return reserved.length === 0 ? [] : [`auth.${plainLine(name)}: GitHub takes no secret with a name that starts with GITHUB_, so rename ${reserved.join(' and ')} in its env and its script`];
}

export async function loginOf(config: ResolvedConfig | null, io: Io): Promise<CiLogin> {
  if (config === null) return { names: [...SIGN_IN_VARIABLES], live: false, check: [] };
  const { auth, crawl } = config;
  const asked = [...new Set([...(crawl.auth === undefined ? [] : [crawl.auth]), ...(await approvedSignIns(config, io))])];
  // own keys only: every object answers to `constructor`
  const used = asked.filter((name) => Object.hasOwn(auth, name));
  const check = used.flatMap((name) => whyNotReady(name, auth[name] as SignIns[string]));
  const names = variablesOf(auth, used);
  if (names.length > 0) return { names, live: true, check };
  const known = variablesOf(auth, Object.keys(auth));
  return { names: known.length > 0 ? known : [...SIGN_IN_VARIABLES], live: false, check };
}

/** What `init --ci` says about the secrets. The commands ask for each value in the terminal of the person. */
export function secretsLine({ names, live }: CiLogin): string {
  const commands = names.map((name) => `gh secret set ${name}`).join(' && ');
  return live
    ? `the login of CI needs its secrets. Create them in your own terminal: ${commands}`
    : `if the app has a login, switch on the env lines of the workflow and create their secrets in your own terminal: ${commands}`;
}
