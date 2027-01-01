// What a report keeps of what the specs asked for (D419): `run.asked`. A comparison reads it to tell a fix from a check that was
// taken away. Only what decides what is checked is kept, every text with the run's secrets taken out; `buildReport` cuts it to the
// limits of the schema. The digest is made of the whole masked content before that cut, so a change past a cut is still seen.
import { createHash } from 'node:crypto';
import { redactDeep, type AskedSpec, type RunAsked, type SpecTarget } from '@smokejumper/core';
import { resolveSpecUrl, type ChecksConfig, type Spec, type Suppression } from '@smokejumper/spec';
import { errorText } from '../error-text';
import { excludesAddress } from '../exclude';
import type { Scrub } from './known-secrets';

export interface RunAskedInput {
  /** every spec the run read, also the ones it left out or did not choose */
  specs: readonly Spec[];
  /** the targets of a `run`; a crawl has none */
  targets: readonly SpecTarget[];
  mode: 'run' | 'crawl';
  /** the route globs this run leaves out */
  excludes: readonly string[];
  /** the specs a crawl took no page of, because GitHub gives the run no secrets for their sign-in */
  withheld?: readonly Spec[];
  baseURL: string;
  scrub: Scrub;
  /** a crawl of another site: none of this project's specs are its specs */
  anonymous?: boolean;
  /** a crawl with no config file reads no spec */
  noConfig?: boolean;
}

type Content = Omit<AskedSpec, 'run' | 'digest' | 'cut' | 'url' | 'auth' | 'crossOrigin'>;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

function ignoresOf(checks: ChecksConfig, scrub: Scrub): AskedSpec['ignores'] {
  return Object.entries(checks).flatMap(([check, set]: [string, { ignore?: Suppression[]; allow?: Suppression[] }]) =>
    (set.ignore ?? set.allow ?? []).map((entry) => ({ check, pattern: scrub(entry.pattern), ...(entry.reason === undefined ? {} : { reason: scrub(entry.reason) }) })),
  );
}

/** What a spec asks to be checked, masked. */
function contentOf(spec: Spec, scrub: Scrub): Content {
  const { route, status, viewports, colorSchemes, flows, invariants, checks, budgets } = spec.frontmatter;
  return redactDeep({
    id: scrub(spec.id),
    route: scrub(route),
    status,
    ...(viewports === undefined ? {} : { viewports }),
    ...(colorSchemes === undefined ? {} : { colorSchemes }),
    flows: flows.map((f) => ({ id: scrub(f.id), steps: f.steps.map(scrub), ...(f.expect === undefined ? {} : { expect: scrub(f.expect) }) })),
    invariants: invariants.map(scrub),
    ignores: ignoresOf(checks, scrub),
    ...(budgets === undefined ? {} : { budgets }),
  });
}

/** The address, the sign-in and what counts as a duplicate, masked. They are recorded beside the content, and only those the spec sets. */
function reachOf(spec: Spec, scrub: Scrub): Pick<AskedSpec, 'url' | 'auth' | 'crossOrigin'> {
  const { url, auth, checks } = spec.frontmatter;
  return redactDeep({
    ...(url === undefined ? {} : { url: scrub(url) }),
    ...(auth === undefined ? {} : { auth: scrub(auth) }),
    ...(checks['duplicate-requests']?.crossOrigin === true ? { crossOrigin: true as const } : {}),
  });
}

/**
 * The digest covers the content and the three keys of `reachOf`. Its bytes are those of the first reports that held `run.asked`, so
 * that the same spec has the same digest in two of them.
 */
function digestOf(content: Content, { url, auth, crossOrigin }: ReturnType<typeof reachOf>): string {
  return sha256(JSON.stringify([content, { at: url ?? '', signIn: auth ?? '', crossOrigin: crossOrigin === true }]));
}

function runOf(spec: Spec, input: RunAskedInput, chosen: ReadonlySet<string>): AskedSpec['run'] {
  const { route, url } = spec.frontmatter;
  if (excludesAddress(input.excludes, route, new URL(resolveSpecUrl(input.baseURL, url ?? route)))) return 'excluded';
  if (input.mode === 'crawl') return input.withheld?.includes(spec) ? 'not-chosen' : 'yes';
  return chosen.has(spec.id) ? 'yes' : 'not-chosen';
}

function askedOf(input: RunAskedInput): RunAsked {
  const chosen = new Set(input.targets.map((t) => t.spec.id));
  const specs = input.specs.map((spec): AskedSpec => {
    const content = contentOf(spec, input.scrub);
    const reach = reachOf(spec, input.scrub);
    return { ...content, ...reach, run: runOf(spec, input, chosen), digest: digestOf(content, reach) };
  });
  return { specs: specs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), more: 0 };
}

/** Undefined when there is nothing to record or it cannot be made: the run does not fail for it. */
export function runAskedOf(input: RunAskedInput, warn: (text: string) => void): RunAsked | undefined {
  if (input.anonymous === true || input.noConfig === true) return undefined;
  try {
    return askedOf(input);
  } catch (error) {
    warn(`what the specs asked for is not recorded in this report: ${errorText((error as Error).message)}`);
    return undefined;
  }
}
