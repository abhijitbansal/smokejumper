/**
 * Whose an origin is. A script of another site is not the owner's to fix, while a CDN or an asset host under the site's own
 * domain is part of the site.
 */

/** Second-level names under a country code, below which the next label is the owner's: `example.co.uk`. */
const SECOND_LEVEL: ReadonlySet<string> = new Set(['ac', 'co', 'com', 'edu', 'gob', 'gov', 'mil', 'ne', 'net', 'nom', 'or', 'org']);
const IPV4 = /^\d+(?:\.\d+){3}$/;
/** The ways to name this machine. Not `*.localhost`: apps use those to stand for other sites. */
const THIS_MACHINE = /^(?:localhost|0\.0\.0\.0|127(?:\.\d+){3}|\[::1\])$/;

/**
 * The registrable domain of an origin, near enough and with no list of public suffixes: the last two labels of the host, or
 * three under a two-letter country code with a second level. An address and a name of one label stand for themselves, so
 * the port decides nothing; the names and addresses of this machine are one. Null for what is no URL. Under a shared host
 * (`*.github.io`) two owners read as one, which only keeps a finding.
 */
function domainOf(origin: string): string | null {
  if (!URL.canParse(origin)) return null;
  const host = new URL(origin).hostname.replace(/\.$/, '');
  const labels = host.split('.');
  if (THIS_MACHINE.test(host)) return 'localhost';
  if (labels.length < 2 || IPV4.test(host)) return host;
  const [second = '', last = ''] = labels.slice(-2);
  return labels.slice(last.length === 2 && SECOND_LEVEL.has(second) ? -3 : -2).join('.');
}

/** Whether `origin` is one of `own` (the page's origin and those the config names) or a host of the domain of one. */
export function isOwnSite(origin: string, own: readonly string[]): boolean {
  if (own.includes(origin)) return true;
  const domain = domainOf(origin);
  return domain !== null && own.some((one) => domainOf(one) === domain);
}
