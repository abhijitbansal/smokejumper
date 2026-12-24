/** Which origins are the site's own: its own, those it names, and those under the same registrable domain, near enough. */
import { describe, expect, it } from 'vitest';
import { isOwnSite } from '../src/own-site';

describe('isOwnSite', () => {
  it.each<[string, string, string[]]>([
    ['the same origin', 'https://www.shop.test', ['https://www.shop.test']],
    ['a host of the same domain', 'https://cdn.shop.test', ['https://www.shop.test']],
    ['the domain itself', 'https://shop.test', ['https://www.shop.test']],
    ['another port of the same host', 'https://shop.test:8443', ['https://shop.test']],
    ['a host of the same domain under a two-letter country code', 'https://static.shop.co.uk', ['https://www.shop.co.uk']],
    ['an origin that is named', 'https://assets.other.test', ['https://shop.test', 'https://assets.other.test']],
    ['a host of the domain of a named origin', 'https://img.other.test', ['https://shop.test', 'https://api.other.test']],
    ['the same origin at an address', 'http://127.0.0.1:3000', ['http://127.0.0.1:3000']],
    // a dev server, a remote of the same app: the port says nothing about the owner
    ['another port of an address', 'http://127.0.0.1:4000', ['http://127.0.0.1:3000']],
    ['another port of a name of one label', 'http://localhost:5173', ['http://localhost:3000']],
    ['another port of an IPv6 address', 'http://[::1]:4000', ['http://[::1]:3000']],
    // the names of this machine are one site: an app on `localhost` often calls its API at `127.0.0.1`
    ['the name of the address', 'http://localhost:3000', ['http://127.0.0.1:3000']],
    ['the address of the name', 'http://127.0.0.1:4000', ['http://localhost:3000']],
    ['the IPv6 address of this machine', 'http://[::1]:4000', ['http://localhost:3000']],
    // as many dev servers print their own address
    ['the address that stands for every one of this machine', 'http://0.0.0.0:4000', ['http://localhost:3000']],
  ])('takes %s for the site', (_name, origin, own) => {
    expect(isOwnSite(origin, own)).toBe(true);
  });

  it.each<[string, string, string]>([
    ['another domain', 'https://cdn.vendor.test', 'https://shop.test'],
    ['a domain that only ends alike', 'https://notshop.test', 'https://shop.test'],
    ['another owner under a country code', 'https://vendor.co.uk', 'https://shop.co.uk'],
    ['a name under localhost', 'http://vendor.localhost:3000', 'http://localhost:3000'],
    ['an address of the local network', 'http://192.168.0.2:3000', 'http://localhost:3000'],
    ['another address that ends alike','http://10.1.0.1', 'http://10.2.0.1'],
    ['another name of one label', 'http://vendor:3000', 'http://localhost:3000'],
    ['another IPv6 address', 'http://[::2]', 'http://[::1]'],
    ['what is no address', 'null', 'https://shop.test'],
  ])('does not take %s for the site', (_name, origin, own) => {
    expect(isOwnSite(origin, [own])).toBe(false);
  });
});
