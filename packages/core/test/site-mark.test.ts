import { describe, expect, it } from 'vitest';
import { iconSource, imageTypeOf, siteText } from '../src/site-mark';

const PAGE = 'https://shop.test/en/start?x=1';
const never = (): boolean => false;

describe('iconSource: the one address the icon of a site is asked at', () => {
  it.each([
    ['the icon the page names', [{ href: '/fav.png', sizes: '' }], 'https://shop.test/fav.png'],
    ['an address relative to the page', [{ href: 'fav.png', sizes: '' }], 'https://shop.test/en/fav.png'],
    ['the first of several of unknown size', [{ href: '/a.png', sizes: '' }, { href: '/b.png', sizes: '' }], 'https://shop.test/a.png'],
    ['one of 32 px or more before a smaller one', [{ href: '/16.png', sizes: '16x16' }, { href: '/48.png', sizes: '48x48' }], 'https://shop.test/48.png'],
    ['one of any size before a smaller one', [{ href: '/16.png', sizes: '16x16' }, { href: '/any.svg', sizes: 'any' }], 'https://shop.test/any.svg'],
    ['the usual address when the page names none', [], 'https://shop.test/favicon.ico'],
    ['the usual address when the page names only one of another host', [{ href: 'https://cdn.test/fav.png', sizes: '' }], 'https://shop.test/favicon.ico'],
    ['its own host when another host stands first', [{ href: 'https://cdn.test/fav.png', sizes: '64x64' }, { href: '/own.png', sizes: '' }], 'https://shop.test/own.png'],
  ])('takes %s', (_what, links, expected) => {
    expect(iconSource(links, PAGE, never)).toBe(expected);
  });

  it.each([
    ['another scheme of the same host', 'http://shop.test/fav.png'],
    ['another port', 'https://shop.test:8443/fav.png'],
    ['a script address', 'javascript:alert(1)'],
    ['a file', 'file:///etc/passwd'],
    ['a data address that is no picture', 'data:text/html,<script>1</script>'],
    ['an address that is none', 'https://'],
  ])('never takes %s', (_what, href) => {
    expect(iconSource([{ href, sizes: '' }], PAGE, never)).toBe('https://shop.test/favicon.ico');
  });

  it('takes a picture that is inside the page as it is', () => {
    const href = 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E';
    expect(iconSource([{ href, sizes: '' }], PAGE, never)).toBe(href);
  });

  it('asks no path the run leaves out, and no address with user info', () => {
    const skipped = ({ pathname }: URL): boolean => pathname.startsWith('/logout') || pathname === '/favicon.ico';
    expect(iconSource([{ href: '/logout?icon=1', sizes: '' }], PAGE, skipped)).toBeUndefined();
    expect(iconSource([{ href: 'https://ann:pw@shop.test/fav.png', sizes: '' }], PAGE, skipped)).toBeUndefined();
    expect(iconSource([{ href: '/ok.png', sizes: '' }], PAGE, skipped)).toBe('https://shop.test/ok.png'); // control
  });
});

describe('iconSource: an address that may act', () => {
  it('is not asked, whatever its path', () => {
    const listed = (url: URL): boolean => url.searchParams.has('action');
    expect(iconSource([{ href: '/?action=delete', sizes: '' }], PAGE, listed)).toBe('https://shop.test/favicon.ico');
  });

  it('is found for a site with the password in its own address, and does not carry it', () => {
    expect(iconSource([], 'https://ann:pw@shop.test/', never)).toBe('https://shop.test/favicon.ico');
  });
});

describe('imageTypeOf: the kind of a picture from its first bytes, never from what the server says', () => {
  it.each([
    ['png', Buffer.from('89504e470d0a1a0a00', 'hex'), 'image/png'],
    ['jpeg', Buffer.from('ffd8ffe000', 'hex'), 'image/jpeg'],
    ['gif', Buffer.from('GIF89a..'), 'image/gif'],
    ['webp', Buffer.from('RIFF0000WEBPVP8 '), 'image/webp'],
    ['ico', Buffer.from('0000010001001010', 'hex'), 'image/x-icon'],
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'],
    ['svg behind many comments', Buffer.from(`${'<!---->'.repeat(500)}<svg/>`), 'image/svg+xml'],
    ['svg behind a declaration and a comment', Buffer.from('\ufeff<?xml version="1.0"?>\n<!-- logo -->\n<svg/>'), 'image/svg+xml'],
  ])('knows %s', (_what, bytes, type) => {
    expect(imageTypeOf(bytes)).toBe(type);
  });

  it.each([
    ['a page', '<!doctype html><html><body><svg/></body></html>'],
    ['a sign-in page of one line', '<html><svg/></html>'],
    ['text', 'not found'],
    ['nothing', ''],
    ['a comment that does not end', '<!-- <svg/>'],
    ['comments and no picture (it took hours when each could be read in two ways)', `${'<!---->'.repeat(500)}x`],
  ])('does not take %s for a picture', (_what, text) => {
    expect(imageTypeOf(Buffer.from(text))).toBeUndefined();
  });
});

describe('siteText: the words of the site as one short line', () => {
  it('is one line without the spaces around it', () => {
    expect(siteText('  Acme\n\t Shop  ', 120)).toBe('Acme Shop');
  });

  it('is cut at the limit with a mark, and not when it is as long as the limit', () => {
    expect(siteText('a'.repeat(120), 120)).toBe('a'.repeat(120));
    expect(siteText('a'.repeat(121), 120)).toBe(`${'a'.repeat(119)}…`);
    expect(siteText('😀'.repeat(6), 5)).toBe('😀😀😀😀…'); // no character is cut in two
  });

  it('is masked before it is cut, and shows hidden characters', () => {
    expect(siteText('see https://ann:hunter2@shop.test/a', 120)).not.toContain('hunter2');
    expect(siteText('home of kim', 120, (text) => text.replace('kim', 'REDACTED'))).toBe('home of REDACTED');
    expect(siteText('Hi\u{E0067}\u{E006F}', 120)).toBe('Hi\\u{E0067}\\u{E006F}');
  });

  it.each([[undefined], [null], [7], [''], ['  \n '], [{ toString: () => 'x' }]])('is nothing for %j', (value) => {
    expect(siteText(value, 120)).toBeUndefined();
  });
});
