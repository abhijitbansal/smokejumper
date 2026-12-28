// What `outside-links` never requests (D600). A link to another site is text that a page wrote, so it may name a
// service of the machine or of its network, or an action that a plain request carries out.
import { BlockList, isIP } from 'node:net';
import { DEFAULT_EXCLUDES, isDestructivePath, isSensitiveQueryName, maskPathKeepingWords, redactText } from '@smokejumper/core';
import { hasListedQuery, matchesExcludeGlobs } from '@smokejumper/spec';
import { isInternalHost } from './page-basics-rules';

export interface RequestRules {
  /** The config's `exclude`: a link whose path matches is not requested, whatever its host. */
  excludes: readonly string[];
  /** The config's `crawl.excludeQuery`. */
  excludeQuery: readonly string[];
}

export type NeverRequested = 'not-http' | 'credentials' | 'private' | 'excluded' | 'action' | 'token';

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  // the platform address of Azure, inside public space
  ['168.63.129.16', 32],
] as const) {
  blocked.addSubnet(net, bits, 'ipv4');
}
// Of IPv6 only global unicast (2000::/3) is public, less these blocks of it: every other form (loopback, unique local,
// link-local, multicast, IPv4 mapped, NAT64) lies outside it
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  blocked.addSubnet(net, bits, 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

/** Whether `ip` is an address of the public internet. Anything that is not an IP address is not. */
export function isPublicAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return !blocked.check(ip, 'ipv4');
  return version === 6 && globalV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}

/** A URL's host name without the brackets of an IPv6 address and without the dot that ends a full name. */
export function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

function isPrivateHost(url: URL, allowed: (ip: string) => boolean): boolean {
  const host = bareHost(url);
  if (isIP(host) !== 0) return !allowed(host);
  return isInternalHost(host) || /(?:^|\.)onion$/i.test(host);
}

/**
 * Words of an action beyond the ones a signed-in run never requests (`DESTRUCTIVE_WORDS`). One counts as a whole word of
 * a short path segment or query name (`confirm-email`, not `how-to-confirm-your-order`, not `cancellation-policy`).
 */
const ACTION_WORDS: ReadonlySet<string> = new Set([
  'activate', 'approve', 'cancel', 'confirm', 'optout', 'reject', 'remove', 'reset', 'revoke', 'unsubscribe', 'verify',
]);
/** A segment of more words than this is a title, not an action. */
const MAX_ACTION_WORDS = 3;

function namesAction(text: string): boolean {
  const words = text.toLowerCase().replace(/opt[-_]out/g, 'optout').split(/[-_.]/).filter(Boolean);
  return words.length <= MAX_ACTION_WORDS && words.some((word) => ACTION_WORDS.has(word));
}

function decodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function isActionLink(url: URL): boolean {
  if (isDestructivePath(url.pathname) || decodePath(url.pathname).split('/').some(namesAction)) return true;
  return [...url.searchParams].some(([name, value]) => [name, value].some((part) => namesAction(part) || isDestructivePath(part)));
}

/**
 * A key, a signature, a one-time token or an email address, in the query or in the path: a request would hand it over
 * again. An address that the report would not show whole is one.
 */
function carriesToken(url: URL): boolean {
  if (redactText(url.href) !== url.href) return true;
  return [...url.searchParams].some(([name, value]) => isSensitiveQueryName(name) || maskPathKeepingWords(value).includes('REDACTED'));
}

/**
 * Why the address is not requested; null when it may be, so far: a name is held to its addresses once DNS has answered
 * (`isPublicAddress`). `allowed` judges an address written as the host; tests alone pass their own.
 */
export function neverRequested(url: URL, rules: RequestRules, allowed: (ip: string) => boolean = isPublicAddress): NeverRequested | null {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'not-http';
  if (url.username !== '' || url.password !== '') return 'credentials';
  if (isPrivateHost(url, allowed)) return 'private';
  const excluded = matchesExcludeGlobs([...DEFAULT_EXCLUDES, ...rules.excludes], url.pathname) || hasListedQuery(url, rules.excludeQuery);
  if (excluded) return 'excluded';
  if (isActionLink(url)) return 'action';
  return carriesToken(url) ? 'token' : null;
}
