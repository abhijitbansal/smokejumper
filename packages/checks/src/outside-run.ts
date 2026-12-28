// What `outside-links` does once a run is over (D600, D601): which addresses the pages link to, whether the run may ask
// them at all, and one finding for each dead one.
import { isIP } from 'node:net';
import { redactText, type AfterRunInput, type AfterRunResult, type PlacedFinding } from '@smokejumper/core';
import { DEFAULT_EXCLUDE_QUERY, matchesPathGlobs, type Suppression } from '@smokejumper/spec';
import { systemResolve, type Network } from './outside-dns';
import { bareHost, isPublicAddress, neverRequested, type RequestRules } from './outside-guard';
import { MAX_ADDRESSES, probeAll, type NotChecked, type Verdict } from './outside-probe';
import { isInternalHost } from './page-basics-rules';

/** One page as one of its widths showed it. */
export interface LinkedPage {
  route: string;
  url: string;
  width: number;
  /** The pass carried a saved sign-in or configured HTTP access. */
  signedIn: boolean;
  /** Its links to other origins, in page order. */
  links: ReadonlyArray<{ href: string; text: string; selector: string }>;
  ignore?: readonly Suppression[];
}

export interface OutsideSettings {
  /** The config says `checks.outside-links.enabled: true`: the check runs for an app on a private network too. */
  enabledByConfig?: boolean;
  /** Tests alone pass their own. */
  network?: Network;
  addressMs?: number;
  stepMs?: number;
}

const FACT = 'outside-links:';
export const linkFact = (page: LinkedPage): string => `${FACT}${JSON.stringify(page)}`;

interface Linker {
  page: LinkedPage;
  text: string;
  selector: string;
}

interface Address {
  url: URL;
  linkers: Linker[];
}

const inOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function pagesOf(run: AfterRunInput): LinkedPage[] {
  const pages = run.pages.flatMap((page) => page.facts.filter((fact) => fact.startsWith(FACT)).map((fact) => JSON.parse(fact.slice(FACT.length)) as LinkedPage));
  // a fixed order, whatever order the pages were done in
  return pages.sort((a, b) => inOrder(a.route, b.route) || inOrder(a.url, b.url) || a.width - b.width);
}

/** Every address the pages link to, once without its fragment, in the order of the pages and their links. */
function addressesOf(pages: readonly LinkedPage[]): Address[] {
  const found = new Map<string, Address>();
  for (const page of pages) {
    for (const link of page.links) {
      if (!URL.canParse(link.href)) continue;
      const url = new URL(link.href);
      url.hash = '';
      const address = found.get(url.href) ?? { url, linkers: [] };
      address.linkers.push({ page, text: link.text, selector: link.selector });
      found.set(url.href, address);
    }
  }
  return [...found.values()];
}

/** Whether the app under test is on this machine or a private network: by its name, or by what the name resolves to. */
async function isPrivateApp(pages: readonly LinkedPage[], network: Network | undefined): Promise<boolean> {
  for (const host of new Set(pages.map((page) => bareHost(new URL(page.url))))) {
    if (isIP(host) !== 0 ? !isPublicAddress(host) : isInternalHost(host)) return true;
    if (isIP(host) !== 0) continue;
    const resolve = network?.resolve ?? ((name: string) => systemResolve(name));
    const addresses = await resolve(host).catch(() => null);
    // a name this machine cannot place is not taken for a public one
    if (addresses === null || !addresses.every(network?.allowed ?? isPublicAddress)) return true;
  }
  return false;
}

const counted = (n: number): string => `${n} outside ${n === 1 ? 'address' : 'addresses'}`;

/** Why the check does not run at all; null when it does. */
async function offBecause(pages: readonly LinkedPage[], settings: OutsideSettings): Promise<string | null> {
  if (pages.some((page) => page.signedIn)) {
    return 'the run signs in or sends configured HTTP access, and the links of such pages may be private';
  }
  if (settings.enabledByConfig !== true && (await isPrivateApp(pages, settings.network))) {
    return 'the app is on this machine or a private network. checks.outside-links.enabled: true turns it on';
  }
  return null;
}

type Skipped = NotChecked | 'left-out';

const REASONS: ReadonlyArray<readonly [Skipped, string]> = [
  ['never-requested', 'never requested'],
  ['refused', 'refused the request'],
  ['server-error', 'answered a server error'],
  ['timeout', 'no answer in time'],
  ['tls', 'TLS trouble'],
  ['network', 'could not be reached'],
  ['redirects', 'too many redirects'],
  ['other', 'another answer'],
  ['left-out', `past the limit of ${MAX_ADDRESSES} a run`],
];

function summaryOf(skipped: ReadonlyMap<URL, Skipped>, total: number): string[] {
  if (skipped.size === 0) return [];
  const reasons = [...skipped.values()];
  const parts = REASONS.flatMap(([reason, words]) => {
    const n = reasons.filter((r) => r === reason).length;
    return n === 0 ? [] : [`${words}: ${n}`];
  });
  return [`outside-links did not check ${skipped.size} of ${counted(total)} (${parts.join(', ')})`];
}

const NAMED_TEXTS = 3;
const NAMED_ROUTES = 5;

function listed(items: readonly string[], most: number): string {
  return `${items.slice(0, most).join(', ')}${items.length > most ? ` and ${items.length - most} more` : ''}`;
}

/** `"Docs" on /, /about`, for each of the first texts of the link. */
function linkedAs(linkers: readonly Linker[]): string {
  const texts = [...new Set(linkers.map((linker) => linker.text))];
  const parts = texts.slice(0, NAMED_TEXTS).map((text) => {
    const routes = [...new Set(linkers.filter((linker) => linker.text === text).map((linker) => linker.page.route))];
    return `${text === '' ? 'no text' : `"${text}"`} on ${listed(routes, NAMED_ROUTES)}`;
  });
  return `${parts.join('; ')}${texts.length > NAMED_TEXTS ? `; and ${texts.length - NAMED_TEXTS} more texts` : ''}`;
}

/** The pattern that hides the finding: only when every page that links to the address has one. */
function ignoredBy(address: Address): Suppression | undefined {
  const place = `${address.url.host}${address.url.pathname}`;
  const matches = address.linkers.map((linker) => linker.page.ignore?.find((rule) => matchesPathGlobs([rule.pattern.trim()], place)));
  return matches.every((match) => match !== undefined) ? matches[0] : undefined;
}

/** One finding of the address at each width of the first route that links to it; its details name all of them. */
function findingsOf(address: Address, status: number | null): PlacedFinding[] {
  const shown = redactText(address.url.href);
  const first = address.linkers[0]!;
  const what = status === null ? `the host name of ${shown} does not exist` : `${shown} answers ${status}`;
  const suppressedBy = ignoredBy(address);
  const routes = [...new Set(address.linkers.map((linker) => linker.page.route))];
  const texts = [...new Set(address.linkers.map((linker) => linker.text))].slice(0, NAMED_ROUTES);
  const atFirst = address.linkers.filter((linker) => linker.page.route === first.page.route);
  const byWidth = new Map(atFirst.map((linker) => [linker.page.width, linker.page]));
  return [...byWidth.values()].map((page) => ({
    checkId: 'outside-links',
    severity: 'medium',
    gating: false,
    message: `A link to another site is dead: ${what} (link text ${linkedAs(address.linkers)})`,
    target: shown.replace(/^https?:\/\//, ''),
    selector: first.selector,
    details: { ruleId: 'dead-link', url: shown, ...(status === null ? {} : { status }), routes, texts },
    ...(suppressedBy ? { suppressedBy } : {}),
    route: page.route,
    url: page.url,
    viewport: page.width,
    evidence: {},
  }));
}

/** Asks the addresses that may be asked, and says of the others why they were not. */
async function askAll(addresses: readonly Address[], run: AfterRunInput, settings: OutsideSettings) {
  const rules: RequestRules = { excludes: run.excludes, excludeQuery: run.excludeQuery ?? DEFAULT_EXCLUDE_QUERY };
  const never = addresses.filter((a) => neverRequested(a.url, rules, settings.network?.allowed) !== null);
  const links = addresses.filter((a) => !never.includes(a)).map((a) => a.url);
  const probed = await probeAll(links, { rules, deadline: run.deadline, ...settings });
  const skipped = new Map<URL, Skipped>(never.map((a) => [a.url, 'never-requested']));
  const dead: PlacedFinding[] = [];
  for (const address of addresses) {
    const verdict: Verdict | undefined = probed.verdicts.get(address.url.href);
    if (verdict?.state === 'not-checked') skipped.set(address.url, verdict.why);
    if (verdict?.state === 'dead') dead.push(...findingsOf(address, verdict.status));
    if (probed.leftOut.includes(address.url.href)) skipped.set(address.url, 'left-out');
  }
  return { dead, skipped };
}

export async function judgeOutside(run: AfterRunInput, settings: OutsideSettings): Promise<AfterRunResult> {
  const pages = pagesOf(run);
  const addresses = addressesOf(pages);
  const off = await offBecause(pages, settings);
  if (off !== null) {
    // with no link to another site there is nothing the user misses
    const warnings = addresses.length === 0 ? [] : [`outside-links was off: ${off}. Not checked: ${counted(addresses.length)}`];
    return { findings: [], warnings, off: true };
  }
  const { dead, skipped } = await askAll(addresses, run, settings);
  const unchecked = [...new Set([...skipped.keys()].map((url) => redactText(url.href)))].sort(inOrder);
  return { findings: dead, warnings: summaryOf(skipped, addresses.length), ...(unchecked.length > 0 ? { unchecked } : {}) };
}
