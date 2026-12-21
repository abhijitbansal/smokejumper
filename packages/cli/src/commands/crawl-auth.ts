import { readFile } from 'node:fs/promises';

/** The host of a URL as a cookie's domain names it: lower case, no brackets around an IPv6 address. */
function bareHost(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/g, '');
}

/** A cookie reaches a host when its domain is the host (host-only), or starts with a dot and is the host or a parent of it. */
function cookieDomainReaches(domain: string, host: string): boolean {
  const d = bareHost(domain);
  return d.startsWith('.') ? host === d.slice(1) || host.endsWith(d) : host === d;
}

/**
 * Whether a saved sign-in (a Playwright `storageState` file) holds anything for the origin of `start`: a cookie whose
 * domain reaches its host, or `localStorage` of that very origin. Reads names and domains only and returns no value.
 * `null` means the file cannot be told: it does not exist, is not JSON, or is not a state file. The caller then goes on
 * as if it were covered, and the run fails later exactly as a spec's missing state file does.
 */
export async function stateCoversOrigin(statePath: string, start: URL): Promise<boolean | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(statePath, 'utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { cookies, origins } = parsed as { cookies?: unknown; origins?: unknown };
  if (!Array.isArray(cookies) && !Array.isArray(origins)) return null;
  const host = bareHost(start.hostname);
  const hasCookie = (Array.isArray(cookies) ? cookies : []).some((c) => typeof (c as { domain?: unknown })?.domain === 'string' && cookieDomainReaches((c as { domain: string }).domain, host));
  const hasStorage = (Array.isArray(origins) ? origins : []).some((o) => (o as { origin?: unknown })?.origin === start.origin);
  return hasCookie || hasStorage;
}
