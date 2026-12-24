import { fc, it } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import { OffOriginError } from '../src/flow-actions';
import { saysOffOrigin } from '../src/index';
import { urlAssertionHolds, urlMismatch } from '../src/url-match';

const ORIGIN = 'http://localhost:3100';
const holds = (path: string, pattern: string, anchored = false, landedOrigin = ORIGIN): boolean =>
  urlAssertionHolds(`${landedOrigin}${path}`, ORIGIN, pattern, anchored);

describe('urlAssertionHolds', () => {
  // [landed path, pattern, "contains" result, anchored ("goes to") result]
  it.each<[string, string, boolean, boolean]>([
    // a pattern of exactly "/" means the path is "/"
    ['/', '/', true, true],
    ['/?utm=1', '/', true, true],
    ['/#top', '/', true, true],
    ['/orders', '/', false, false],
    ['/cart/', '/', false, false],
    // a pattern ends at a segment: "/cart" is /cart and /cart/..., never /cart-error
    ['/cart', '/cart', true, true],
    ['/cart/', '/cart', true, true],
    ['/cart/42', '/cart', true, true],
    ['/cart?x=1', '/cart', true, true],
    ['/cart-error', '/cart', false, false],
    ['/carts', '/cart', false, false],
    ['/checkout/confirmation/9', '/checkout/confirmation', true, true],
    ['/checkout', '/checkout/confirmation', false, false],
    // "contains" may start anywhere in the path; "goes to" starts at its beginning
    ['/shop/cart', '/cart', true, false],
    ['/account/login', '/login', true, false],
    // a match that starts inside the query string is not a match: a login bounce with ?next= must not pass
    ['/login?next=/cart', '/cart', false, false],
    ['/login?next=/cart', '/login', true, true],
    ['/other?next=/cart/42', '/cart', false, false],
    // the search string is part of what is compared
    ['/search?q=sale', '/search?q=sale', true, true],
    ['/search?q=sale&page=2', '/search?q=sale', true, true],
    ['/search?q=salesman', '/search?q=sale', false, false],
    ['/search?q=sale', '/search', true, true],
    ['/search', '/search?q=sale', false, false],
    // a pattern without a "#" does not compare the hash
    ['/cart#reviews', '/cart', true, true],
    // a pattern with a "#" compares path, search and hash together, by the same boundary rule (D459)
    ['/cart#reviews', '/cart#reviews', true, true],
    ['/cart#reviews-2', '/cart#reviews', false, false],
    ['/cart', '/cart#reviews', false, false],
    ['/sponsor/#tiers', '/sponsor/#tiers', true, true],
    ['/#/cart', '/#/cart', true, true],
    ['/#/cart/42', '/#/cart', true, true],
    ['/#/cart?x=1', '/#/cart', true, true],
    ['/#/cart-error', '/#/cart', false, false],
    ['/#/', '/#/cart', false, false],
    ['/shop/#/cart', '/#/cart', true, false],
    ['/docs/#install', '/docs/#install', true, true],
    ['/docs/#installation', '/docs/#install', false, false],
    ['/#/login?next=/#/cart', '/#/cart', false, false],
    ['/login?next=/cart#a', '/cart#a', false, false],
    ['/a?x=1#b', '/a#b', false, false],
    ['/a?x=1#b', '/a?x=1#b', true, true],
    // a pattern of the hash alone starts at the hash, so only "contains" can find it
    ['/shop/#/cart', '#/cart', true, false],
    ['/docs#install', '#install', true, false],
    ['/docs#install', '#inst', false, false],
    ['/#/login?next=#/cart', '#/cart', false, false],
    // a static server serves a page as its file too: "/x" is /x.html and /x/index.html (D459)
    ['/guide/quick-start.html', '/guide/quick-start', true, true],
    ['/cart.html?x=1', '/cart?x=1', true, true],
    ['/cart/index.html', '/cart', true, true],
    ['/cart/index.html?x=1', '/cart?x=1', true, true],
    ['/cart/index.html', '/cart/', true, true],
    ['/index.html', '/', true, true],
    ['/index.html#/cart', '/#/cart', true, true],
    ['/docs/index.html#install', '/docs#install', true, true],
    ['/cart.html', 'cart', true, false],
    ['/cart.htmlx', '/cart', false, false],
    ['/cart.htm', '/cart', false, false],
    ['/cart.json', '/cart', false, false],
    ['/cart-error.html', '/cart', false, false],
    ['/cartindex.html', '/cart', false, false],
    ['/login.html?next=/cart', '/cart', false, false],
    ['/login?next=/cart.html', '/cart', false, false],
    ['/orders/index.html', '/', false, false],
    // the file name in a pattern still names the file, as before
    ['/cart.html', '/cart.html', true, true],
    ['/cart/index.html', '/cart/index.html', true, true],
    ['/cart', '/cart.html', false, false],
    // a pattern that itself ends with a slash
    ['/cart/42', '/cart/', true, true],
    ['/cart', '/cart/', false, false],
    // a pattern without a leading "/" starts at a segment or query-value boundary, never in the middle of a word
    ['/cart', 'art', false, false],
    ['/shop/xcart', 'cart', false, false],
    ['/cart', 'cart', true, false],
    ['/shop/cart', 'cart', true, false],
    ['/search?q=sale', 'search?q=sale', true, false],
    ['/search?q=sale', 'q=sale', false, false],
  ])('%s against %s: contains %s, goes to %s', (path, pattern, contains, goesTo) => {
    expect(holds(path, pattern)).toBe(contains);
    expect(holds(path, pattern, true)).toBe(goesTo);
  });

  it.each([false, true])('a page on another origin never matches, even with the same path (anchored %s)', (anchored) => {
    expect(holds('/cart', '/cart', anchored, 'http://evil.example')).toBe(false);
    expect(holds('/', '/', anchored, 'http://localhost:3101')).toBe(false);
    expect(holds('/cart', '/cart', anchored, 'https://localhost:3100')).toBe(false);
  });

  describe('a base URL with a path prefix (--base-url http://host/app/)', () => {
    const PREFIXED = `${ORIGIN}/app/`;
    const holdsUnder = (path: string, pattern: string, anchored: boolean, base = PREFIXED): boolean =>
      urlAssertionHolds(`${ORIGIN}${path}`, base, pattern, anchored);

    // [landed path, pattern, "contains" result, anchored ("goes to") result]
    it.each<[string, string, boolean, boolean]>([
      // patterns are relative to the prefix, as spec urls and goto actions are
      ['/app/cart', '/cart', true, true],
      ['/app/cart/42', '/cart', true, true],
      ['/app/cart-error', '/cart', false, false],
      ['/app/', '/', true, true],
      ['/app', '/', true, true],
      ['/app/orders', '/', false, false],
      ['/app/search?q=sale', '/search?q=sale', true, true],
      ['/app/shop/cart', '/cart', true, false],
      ['/app/cart.html', '/cart', true, true],
      ['/app/index.html', '/', true, true],
      ['/app/#/cart', '/#/cart', true, true],
      ['/app/index.html#/cart', '/#/cart', true, true],
      ['/app.html', '/', false, false],
      // a match inside the query still does not count
      ['/app/login?next=/cart', '/cart', false, false],
      // the prefix is not part of the compared text: it must not satisfy a pattern by itself
      ['/app/cart', '/app', false, false],
      // outside the prefix: the root is not the app's "/"
      ['/', '/', false, false],
      ['/other', '/', false, false],
      // a sibling that merely starts with the prefix text is outside it, and a landing outside matches no pattern
      ['/apple/cart', '/cart', false, false],
      ['/cart', '/cart', false, false],
      ['/other/cart', '/cart', false, false],
    ])('%s against %s: contains %s, goes to %s', (path, pattern, contains, goesTo) => {
      expect(holdsUnder(path, pattern, false)).toBe(contains);
      expect(holdsUnder(path, pattern, true)).toBe(goesTo);
    });

    it('a base without a trailing slash is the same prefix', () => {
      expect(holdsUnder('/app/cart', '/cart', true, `${ORIGIN}/app`)).toBe(true);
      expect(holdsUnder('/app/', '/', true, `${ORIGIN}/app`)).toBe(true);
    });
  });

  it('an unparseable url does not match instead of throwing', () => {
    expect(urlAssertionHolds('not a url', ORIGIN, '/cart')).toBe(false);
  });

  const segment = fc.stringMatching(/^[a-z0-9-]{1,8}$/);

  it.prop([segment, segment])('a pattern without a "#" gives the same answer whatever hash the address has', (page, hash) => {
    expect(holds(`/${page}#${hash}`, `/${page}`)).toBe(true);
    expect(holds(`/${page}#/${hash}`, `/${page}`)).toBe(true);
    expect(holds(`/#/${page}`, `/${page}`)).toBe(false);
  });

  it.prop([segment, segment])('a pattern with a "#" never holds on an address that has no hash', (page, hash) => {
    for (const path of [`/${page}`, `/${page}/${hash}`, `/${page}.html`, `/${page}?q=${hash}`]) {
      expect(holds(path, `/${page}#${hash}`)).toBe(false);
      expect(holds(path, `#${hash}`)).toBe(false);
    }
  });
});

// "/docs" holds on the folder "/docs/", so "/docs#install" holds on "/docs/#install" too
describe('a #part of a folder address', () => {
  it.each<[string, string, boolean, boolean]>([
    ['/docs/#install', '/docs#install', true, true],
    ['/docs/#install', '/docs/#install', true, true],
    ['/en/docs/#install', '/docs#install', true, false],
    ['/docs/other#install', '/docs#install', false, false],
    ['/docs/#installer', '/docs#install', false, false],
    ['/docs/', '/docs#install', false, false],
    ['/docs/?tab=1#install', '/docs#install', false, false],
    ['/docs-old/#install', '/docs#install', false, false],
  ])('%s against %s: contains %s, goes to %s', (landed, pattern, contains, goesTo) => {
    expect(urlAssertionHolds(`${ORIGIN}${landed}`, `${ORIGIN}/`, pattern)).toBe(contains);
    expect(urlAssertionHolds(`${ORIGIN}${landed}`, `${ORIGIN}/`, pattern, true)).toBe(goesTo);
  });
});

// the CLI leaves a journey's picture out of a pack by this: the words come from the errors themselves, so they cannot drift apart
describe('saysOffOrigin', () => {
  it.each<[string, string]>([
    ['a step that left the app', new OffOriginError('http://id.example').message],
    ['a URL expectation read on another origin', urlMismatch('http://id.example/login', ORIGIN, '/cart')],
  ])('is true for the error of %s, also inside the error of its flow', (_what, error) => {
    expect(saysOffOrigin(`step 0 ("Sign in") failed: ${error}`)).toBe(true);
  });

  it.each<[string, string]>([
    ['an address of the app that did not match', urlMismatch(`${ORIGIN}/orders`, ORIGIN, '/cart')],
    ['a locator that matched nothing', 'no visible element matches {"role":"button","name":"Pay"}'],
    ['a new tab on another site, which leaves the first tab on the app', 'the link opened a new tab on id.example'],
  ])('is false for %s', (_what, error) => {
    expect(saysOffOrigin(error)).toBe(false);
  });
});

describe('urlMismatch', () => {
  it('shows the whole address, hash included, so a step that moved to a #part does not read as a dead click', () => {
    expect(urlMismatch(`${ORIGIN}/sponsor/#tiers`, ORIGIN, '/sponsor/#plans')).toBe('the URL /sponsor/#tiers does not match "/sponsor/#plans"');
  });

  it.each(['/', '/#/', '/docs/getting-started?page=3#install', '/#/cart/42', '/blog/how-to-delete-my-account', '/search?q=%23sale&sort=price#results'])('shows %s, which holds no secret, as it is', (path) => {
    expect(urlMismatch(`${ORIGIN}${path}`, ORIGIN, '/orders')).toBe(`the URL ${path} does not match "/orders"`);
  });

  // a model is shown the masked address: an assertion it writes from the mask fails, so it is never cached
  it('an expectation written with the mask does not hold, and one that stops before the token does', () => {
    const landed = `${ORIGIN}/#/invite/9f8e7d6c5b4a39281706`;
    expect(urlAssertionHolds(landed, `${ORIGIN}/`, '/#/invite/REDACTED')).toBe(false);
    expect(urlAssertionHolds(landed, `${ORIGIN}/`, '/#/invite')).toBe(true);
  });

  it('keeps the search of the address', () => {
    expect(urlMismatch(`${ORIGIN}/search?q=salesman`, ORIGIN, '/search?q=sale')).toBe('the URL /search?q=salesman does not match "/search?q=sale"');
  });

  // made-up tokens: an OAuth redirect carries its own in the hash
  it.each<[string, string]>([
    ['/callback#access_token=madeup0123456789abcdef&state=ok', '/callback#access_token=REDACTED&state=ok'],
    ['/#/reset?token=madeup0123456789abcdef', '/#/reset?token=REDACTED'],
    ['/cart?session=madeup0123456789abcdef', '/cart?session=REDACTED'],
    // a token that is a part of the path has no name to know it by
    ['/invite/9f8e7d6c5b4a39281706?tab=2', '/invite/REDACTED?tab=2'],
    ['/#/invite/9f8e7d6c5b4a39281706', '/#/invite/REDACTED'],
    ['/#9f8e7d6c5b4a39281706fedcba', '/#REDACTED'],
    ['/app/#!/reset/9f8e7d6c5b4a39281706?step=2', '/app/#!/reset/REDACTED?step=2'],
  ])('masks a credential in %s as other addresses are masked', (landed, shown) => {
    expect(urlMismatch(`${ORIGIN}${landed}`, ORIGIN, '/orders')).toBe(`the URL ${shown} does not match "/orders"`);
  });

  it('names the other origin, and nothing of its address, when the page left the app', () => {
    expect(urlMismatch('http://evil.example/cart#access_token=madeup', ORIGIN, '/cart')).toBe(`the page is on http://evil.example, not ${ORIGIN}`);
  });
});
