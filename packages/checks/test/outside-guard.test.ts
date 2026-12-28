import { DESTRUCTIVE_WORDS } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { isPublicAddress, neverRequested } from '../src/outside-guard';

const RULES = { excludes: ['/admin/**'], excludeQuery: ['lang=de', 'preview'] };
const reasonOf = (href: string): string | null => neverRequested(new URL(href), RULES);

describe('isPublicAddress', () => {
  it.each([
    '8.8.8.8',
    '93.184.216.34',
    '1.1.1.1',
    '172.32.0.1',
    '172.15.255.255',
    '100.63.255.255',
    '100.128.0.1',
    '11.0.0.1',
    '169.253.0.1',
    '2606:4700:4700::1111',
    '2a00:1450:4001:82a::200e',
  ])('%s is a public address', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    ['loopback', '127.0.0.1'],
    ['the whole loopback block', '127.255.0.9'],
    ['"this network"', '0.0.0.0'],
    ['private 10/8', '10.1.2.3'],
    ['private 172.16/12', '172.16.0.1'],
    ['the end of 172.16/12', '172.31.255.255'],
    ['private 192.168/16', '192.168.1.1'],
    ['carrier NAT', '100.64.0.1'],
    ['the cloud metadata address', '169.254.169.254'],
    ['link-local', '169.254.0.7'],
    ['the metadata address of Azure', '168.63.129.16'],
    ['benchmarking', '198.18.0.1'],
    ['documentation', '203.0.113.5'],
    ['multicast', '224.0.0.1'],
    ['reserved', '255.255.255.255'],
    ['IPv6 loopback', '::1'],
    ['IPv6 unspecified', '::'],
    ['IPv6 unique local', 'fd00::1'],
    ['the IPv6 metadata address', 'fd00:ec2::254'],
    ['IPv6 link-local', 'fe80::1'],
    ['IPv6 multicast', 'ff02::1'],
    ['IPv4 loopback mapped into IPv6', '::ffff:127.0.0.1'],
    ['the metadata address mapped into IPv6', '::ffff:a9fe:a9fe'],
    ['NAT64 of a private address', '64:ff9b::a00:1'],
    ['6to4 of a loopback address', '2002:7f00:1::'],
    ['Teredo', '2001:0:4136:e378::1'],
    ['IPv6 documentation', '2001:db8::1'],
    ['a name, which is no address', 'example.org'],
    ['nothing', ''],
  ])('%s (%s) is not', (_what, address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe('neverRequested', () => {
  it.each([
    'https://example.org/',
    'http://example.org/pricing?plan=pro&utm_source=newsletter',
    'https://example.org/blog/how-to-delete-your-account',
    'https://example.org/legal/cancellation-policy',
    'https://example.org/docs/verification',
    'https://example.org/releases?version=1.2.3&page=2',
    'https://93.184.216.34/',
    'https://example.org:8443/status',
    'https://github.com/owner/repo/blob/9f3c1d5e7a2b4c6d8e0f1a3b5c7d9e1f3a5b7c9d/README.md',
  ])('%s may be requested', (href) => {
    expect(reasonOf(href)).toBeNull();
  });

  it.each([
    ['another protocol', 'mailto:someone@example.org', 'not-http'],
    ['a file', 'file:///etc/hosts', 'not-http'],
    ['a user in the address', 'https://someone@example.org/', 'credentials'],
    ['a password in the address', 'https://a:b@example.org/', 'credentials'],
    ['localhost', 'http://localhost:3000/', 'private'],
    ['a name below localhost', 'http://app.localhost/', 'private'],
    ['localhost with the dot of a full name', 'http://localhost./', 'private'],
    ['a name with no dot', 'http://intranet/', 'private'],
    ['a .local name', 'http://printer.local/', 'private'],
    ['a .internal name', 'http://metadata.google.internal/computeMetadata/v1/', 'private'],
    ['a .onion name', 'http://abcdefgh.onion/', 'private'],
    ['a loopback literal', 'http://127.0.0.1:8080/', 'private'],
    ['a loopback written as one number', 'http://2130706433/', 'private'],
    ['a loopback written in hex', 'http://0x7f.0.0.1/', 'private'],
    ['the metadata literal', 'http://169.254.169.254/latest/meta-data/', 'private'],
    ['an IPv6 loopback literal', 'http://[::1]/', 'private'],
    ['a mapped IPv6 literal', 'http://[::ffff:10.0.0.1]/', 'private'],
    ['an excluded path', 'https://example.org/admin/users', 'excluded'],
    ['an excluded path written with an escape', 'https://example.org/%61dmin/users', 'excluded'],
    ['a sign-out path the tool leaves out by default', 'https://example.org/logout', 'excluded'],
    ['an excluded query', 'https://example.org/?lang=de', 'excluded'],
    ['an excluded query name', 'https://example.org/page?preview=1', 'excluded'],
    ['an unsubscribe link', 'https://news.example.org/unsubscribe/42', 'action'],
    ['a delete link', 'https://example.org/items/delete-item', 'action'],
    ['a confirm link', 'https://example.org/confirm-email', 'action'],
    ['an email confirmation', 'https://example.org/email/confirm', 'action'],
    ['a password reset', 'https://example.org/reset-password', 'action'],
    ['an opt-out', 'https://example.org/opt-out', 'action'],
    ['an action in the query', 'https://example.org/account?action=delete', 'action'],
    ['an action as a query name', 'https://example.org/list?unsubscribe=1', 'action'],
    ['a token in the query', 'https://example.org/join?token=abc', 'token'],
    ['a signed address', 'https://files.example.org/report.pdf?signature=abc&expires=99', 'token'],
    ['an API key', 'https://example.org/v1?api_key=abc', 'token'],
    ['a long random value under a plain name', 'https://example.org/go?u=9f3c1d5e7a2b4c6d8e0f1a3b5c7d9e1f', 'token'],
    ['an email address in the query', 'https://example.org/hello?to=someone%40example.org', 'token'],
    ['an invitation in the path', 'https://example.org/invite/9f3c1d5e7a2b4c6d8e0f1a3b5c7d9e1f', 'token'],
  ])('leaves out %s', (_what, href, reason) => {
    expect(reasonOf(href)).toBe(reason);
  });

  it('leaves out every word that a signed-in run never requests', () => {
    expect(DESTRUCTIVE_WORDS.map((word) => reasonOf(`https://example.org/account/${word}`))).not.toContain(null);
  });
});
