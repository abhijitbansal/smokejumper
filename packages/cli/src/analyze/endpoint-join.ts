/**
 * How two runs' endpoints are told apart. A part of an address that is made anew for each view (an id, a hash, a token)
 * would make every run call a "new" endpoint and lose a "gone" one, so it is replaced before the two sets are compared.
 * Only for that comparison: the statistics and the request logs keep the addresses as they are.
 */

/** A part of a path between `/`, `-`, `_`, `.` and `~` that only a machine writes. */
function isMadeAnew(part: string): boolean {
  // a hexadecimal id or hash, and a long number: a word of the letters a to f alone stays
  if (part.length >= 8 && /^[0-9a-f]+$/i.test(part) && /\d/.test(part)) return true;
  // a token: letters with digits in three places or more, which no name of a route has
  return part.length >= 12 && /^[A-Za-z0-9]+$/.test(part) && /[A-Za-z]/.test(part) && (part.match(/\d+/g)?.length ?? 0) >= 3;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SEPARATORS = /([/\-_.~])/;

const methodAndAddress = (endpoint: string): [string, string] => {
  const space = endpoint.indexOf(' ');
  return [endpoint.slice(0, space), endpoint.slice(space + 1)];
};

/** `GET /api/session/9f1c…` as `GET /api/session/*`: what two runs are compared by. The host of another site stays. */
export function comparableEndpoint(endpoint: string): string {
  const [method, address] = methodAndAddress(endpoint);
  const slash = address.indexOf('/');
  const host = slash < 0 ? address : address.slice(0, slash);
  const path = slash < 0 ? '' : address.slice(slash);
  const joined = path
    .replace(UUID, '*')
    .split(SEPARATORS)
    .map((part) => (isMadeAnew(part) ? '*' : part))
    .join('');
  return `${method} ${host}${joined}`;
}

/** The host an endpoint of another origin is on; `null` for an endpoint of the page's own origin, which is a path alone. */
export function endpointHost(endpoint: string): string | null {
  const [, address] = methodAndAddress(endpoint);
  if (address.startsWith('/')) return null;
  const slash = address.indexOf('/');
  return slash < 0 ? address : address.slice(0, slash);
}

const hostname = (host: string): string => host.replace(/:\d+$/, '').toLowerCase();
const IP_ADDRESS = /^(?:\d+\.){3}\d+$|:/;

/** The last two labels of a name; an address by number is its own site. */
const domainOf = (name: string): string => (IP_ADDRESS.test(name) ? name : name.split('.').slice(-2).join('.'));

/**
 * Whether an endpoint is of another site than the page: not its own origin, not its host on another port, not a host
 * under the same last two labels (an app's `api.` beside its `www.`). Under a suffix of two labels, such as `co.uk`,
 * every host of that suffix counts as the site's own: the endpoints are then named one by one, never hidden.
 */
export function isOtherSite(endpoint: string, pageUrl: string): boolean {
  const host = endpointHost(endpoint);
  if (host === null) return false;
  if (!URL.canParse(pageUrl)) return false;
  return domainOf(hostname(host)) !== domainOf(new URL(pageUrl).hostname.toLowerCase());
}
