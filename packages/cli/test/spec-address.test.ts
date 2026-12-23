import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { draftFromPlannerOutput } from '@smokejumper/ai';
import { DEFAULT_EXCLUDE_QUERY, loadSpecs, readMarks } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { writeDrafts } from '../src/commands/plan-write';
import { atPageAddress, holdsCredentialPath } from '../src/commands/spec-address';

// A page planned as `/item?id=1` is read with its query, so a run has to load it with its query too. The spec is committed,
// so `url` takes a parameter only when it is plain: everything else is left out. These are tests of what reaches the file.

const OUTPUT = { purpose: 'The page.', flows: [], invariants: [] };

async function written(route: string, pageAddress: string, baseURL = 'http://h', excludeQuery: readonly string[] = DEFAULT_EXCLUDE_QUERY) {
  const root = await makeTempDir('sj-address-');
  const specsDir = join(root, 'smokejumper', 'specs');
  const at = atPageAddress(draftFromPlannerOutput({ route, url: pageAddress }, OUTPUT, 'A note.'), pageAddress, excludeQuery);
  await writeDrafts({ specsDir, root, baseURL, drafts: [{ route, draft: at.draft }] });
  const loaded = await loadSpecs(specsDir, root);
  expect(loaded.errors).toEqual([]);
  const spec = loaded.specs[0];
  return { route: spec?.frontmatter.route, url: spec?.frontmatter.url, leftOut: at.queryLeftOut, text: await readFile(join(specsDir, 'specs.yaml'), 'utf8') };
}

const UUID = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';
/** The value the reviewer put into every probe; no spec may hold it, however it is spelled. */
const SECRET = 'S3CRETVALUE';
const encodedTimes = (text: string, times: number): string => Array.from({ length: times }).reduce<string>((t) => encodeURIComponent(t), text);

describe('a plain parameter stays in url', () => {
  it.each([
    'id=1',
    'tab=reviews',
    'q=red+shoes',
    'q=red%20shoe',
    'category=hand-tools',
    'page=2',
    'lang=pt-BR',
    'q=zapat%C3%B3n',
    'q=%E9%9D%B4%E5%AD%90',
    `id=${UUID}`,
    `product_id=${UUID}`,
    `productId=${UUID}`,
    'color[]=red',
    'filter%5Bbrand%5D=acme',
    'size=xl',
    'q=iphone15+128gb',
    'price=19.99',
    'ids=101,102,103,104,105',
    'q=McDonald',
    'action=view',
    'print',
  ])('%s', async (parameter) => {
    expect(await written('/item', `http://h/item?${parameter}`)).toMatchObject({ route: '/item', url: `/item?${parameter}`, leftOut: [] });
  });

  it('keeps several in their order and encoding, and leaves a fragment out', async () => {
    expect(await written('/search', 'http://h/search?q=red%20shoe&page=2#reviews')).toMatchObject({ url: '/search?q=red%20shoe&page=2', leftOut: [] });
  });

  it.each([['http://h/item'], ['http://h/item?'], ['http://h/item#top']])('writes no url for %s', async (address) => {
    expect(await written('/item', address)).toMatchObject({ route: '/item', url: undefined, leftOut: [] });
  });
});

describe('the bounds of a plain value', () => {
  it.each([
    ['64 characters', `q=${'word+'.repeat(12)}four`, `q=${'word+'.repeat(12)}fours`],
    ['a word of 24 letters', `ref=${'q'.repeat(24)}`, `ref=${'q'.repeat(25)}`],
    ['a number of 14 digits', `n=${'1'.repeat(14)}`, `n=${'1'.repeat(15)}`],
    ['14 digits cut by a hyphen', 'n=1234567-1234567', 'n=1234567-12345678'],
    ['8 letters and digits mixed', 'v=abcd1234', 'v=abcd12345'],
    ['two mixed words', 'v=a1+b2', 'v=a1+b2+c3'],
    ['one change from lower to upper case', 'q=McDonald', 'q=getUserName'],
  ])('keeps %s and leaves out more', async (_name, kept, dropped) => {
    expect(await written('/item', `http://h/item?${kept}`)).toMatchObject({ url: `/item?${kept}`, leftOut: [] });
    expect(await written('/item', `http://h/item?${dropped}`)).toMatchObject({ url: undefined, leftOut: ['unsure'] });
  });

  // a cost of failing closed: a name in camel case with two humps reads as a token
  it('leaves out a parameter whose name changes case twice', async () => {
    expect(await written('/item', 'http://h/item?sortByPrice=asc')).toMatchObject({ url: undefined, leftOut: ['unsure'] });
  });
});

describe('a parameter that may hold a credential or personal data is left out', () => {
  it.each([
    // the reviewer's encoded and nested forms (F1)
    ['JSON', `filter=%7B%22token%22%3A%22${SECRET}%22%7D`, 'unsure'],
    ['JSON under a name that says personal data', `state=%7B%22token%22%3A%22${SECRET}%22%7D`, 'personal'],
    ['a pair inside a value', `data=token%3D${SECRET}`, 'credential'],
    ['an encoded = after a credential name', `token%3D${SECRET}`, 'credential'],
    ['a name encoded twice', `%2574oken=${SECRET}`, 'credential'],
    ['an address encoded four times', `next=${encodedTimes(`/a?token=${SECRET}`, 4)}`, 'unsure'],
    // names that `redactText` does not know (F2)
    ['invite', `invite=${SECRET}`, 'credential'],
    ['SAMLResponse', 'SAMLResponse=plainwords', 'credential'],
    ['assertion', 'assertion=plainwords', 'credential'],
    ['access', 'access=plainwords', 'credential'],
    ['reset', 'reset=plainwords', 'credential'],
    ['RelayState', 'RelayState=plainwords', 'credential'],
    ['inviteCode', 'inviteCode=plainwords', 'credential'],
    ['an opaque value under an unknown name', `h=${SECRET}`, 'unsure'],
    ['an email address', 'email=jane%40example.com', 'personal'],
    // the credentials `redactText` knows
    ['a credential name', `token=${SECRET}`, 'credential'],
    ['a session id', `sessionid=${SECRET}`, 'credential'],
    ['a secret known by its shape', `ref=${'gh' + 'p_' + 'a1B2'.repeat(9)}`, 'credential'],
    ['a value that was masked before', 'ref=REDACTED', 'credential'],
    // other shapes that are not plain
    ['a UUID under a name that is no id', `u=${UUID}`, 'unsure'],
    ['a token cut in short pieces', 'ref=xK9-pQ2-mN4', 'unsure'],
    ['letters that change case all the way', 'ref=aBcDeFgHiJ', 'unsure'],
    ['a run of letters longer than a word', `ref=${'q'.repeat(25)}`, 'unsure'],
    ['a card number', 'n=4111+1111+1111+1111', 'unsure'],
    ['a host name', 'ref=www.example.com', 'unsure'],
    ['a value encoded twice', 'q=a%2541b', 'unsure'],
    ['a plus that was encoded', 'q=a%2Bb', 'unsure'],
    ['a broken escape', 'q=%zz', 'unsure'],
    ['a backslash (F11)', 'q=a\\b', 'unsure'],
    ['space around the value', 'q=word%20', 'unsure'],
    ['a bare token as the name', 'AbCdEfGhIjKl', 'unsure'],
  ])('%s', async (_name, parameter, why) => {
    const result = await written('/item', `http://h/item?id=1&${parameter}&tab=a%20b`);
    expect(result).toMatchObject({ route: '/item', url: '/item?id=1&tab=a%20b', leftOut: [why] });
    expect(result.text).not.toContain(SECRET);
  });

  // the forms the reviewer probed and found handled, pinned so that they stay so
  it.each([
    ['a name encoded once', `%74oken=${SECRET}`],
    ['mixed case', `ToKeN=${SECRET}`],
    ['an &amp; entity', `amp;token=${SECRET}`],
    ['a + in the name', `my+token=${SECRET}`],
    ['otp', `otp=${SECRET}`],
    ['a repeated name', `token=a&token=${SECRET}`],
    ['an encoded & and = in a value', `data=a%26token%3D${SECRET}`],
    ['a nested address with a token', `next=https%3A%2F%2Fh%2Fa%3Ftoken%3D${SECRET}`],
    ['a nested address with user info', `next=https%3A%2F%2Fu%3A${SECRET}%40h%2F`],
  ])('%s', async (_name, parameter) => {
    const result = await written('/item', `http://h/item?id=1&${parameter}&tab=a`);
    expect(result).toMatchObject({ url: '/item?id=1&tab=a', leftOut: ['credential'] });
    expect(result.text).not.toContain(SECRET);
  });

  it.each([
    ['after a ;', `id=1;token=${SECRET}`],
    ['after an encoded ;', `id=1%3Btoken=${SECRET}`],
    ['after a second ?', `id=1?token=${SECRET}`],
  ])('leaves out the whole part when a token stands %s', async (_name, query) => {
    const result = await written('/item', `http://h/item?${query}`);
    expect(result).toMatchObject({ url: undefined, leftOut: ['credential'] });
    expect(result.text).not.toContain(SECRET);
  });

  it('writes nothing of a fragment that holds a token', async () => {
    const result = await written('/item', `http://h/item?id=1#access_token=${SECRET}`);
    expect(result).toMatchObject({ url: '/item?id=1', leftOut: [] });
    expect(result.text).not.toContain(SECRET);
  });

  it('writes no url when nothing of the query is left', async () => {
    expect(await written('/item', `http://h/item?token=${SECRET}`)).toMatchObject({ url: undefined, leftOut: ['credential'] });
  });
});

describe('a parameter that acts is left out, however it is written (F4)', () => {
  it.each([
    ['alone', 'action=delete', undefined],
    ['beside a plain one', 'id=1&add-to-cart=5', '/cart?id=1'],
    ['with [] after its name', 'action%5B%5D=delete&id=1', '/cart?id=1'],
    ['in capitals', 'ACTION=DELETE&id=1', '/cart?id=1'],
    ['with an index after its name', 'action[0]=delete&id=1', '/cart?id=1'],
    ['as a bare name', 'delete&id=1', '/cart?id=1'],
    ['with a space after its value', 'action=delete%20&id=1', '/cart?id=1'],
    // `;` and a second `?` hide nothing; the whole `&` part goes, because it cannot be cut without changing its meaning
    ['after a ;', 'id=1;action=delete', undefined],
    ['after a ; with a listed name', 'id=1;add-to-cart=5', undefined],
    ['after a second ?', 'id=1?action=delete', undefined],
    ['inside an address in a value', 'id=1&next=%2Fcart%3Faction%3Ddelete', '/cart?id=1'],
  ])('%s', async (_name, query, url) => {
    expect(await written('/cart', `http://h/cart?${query}`)).toMatchObject({ route: '/cart', url, leftOut: ['acting'] });
  });

  it('follows the list of the config: a name it lists is left out, and [] lists nothing', async () => {
    expect(await written('/cart', 'http://h/cart?do=empty', 'http://h', ['do'])).toMatchObject({ url: undefined, leftOut: ['acting'] });
    expect(await written('/cart', 'http://h/cart?action=delete', 'http://h', [])).toMatchObject({ url: '/cart?action=delete', leftOut: [] });
  });

  it('names each reason once when a query has several', async () => {
    const result = await written('/cart', `http://h/cart?token=${SECRET}&id=1&action=empty&h=${SECRET}`);
    expect(result).toMatchObject({ url: '/cart?id=1', leftOut: ['credential', 'acting', 'unsure'] });
  });
});

describe('a tracking parameter is left out without a warning (F12)', () => {
  it.each(['utm_source=news', 'utm_campaign=spring', 'UTM_Medium=email', 'gclid=abc', 'fbclid=IwAR0abcdefgh', 'msclkid=1', 'mc_eid=1', '_ga=2.1', 'srsltid=abc'])('%s', async (parameter) => {
    expect(await written('/item', `http://h/item?id=1&${parameter}`)).toMatchObject({ url: '/item?id=1', leftOut: [] });
  });

  it('writes no url when the query is tracking alone', async () => {
    expect(await written('/item', 'http://h/item?utm_source=news&gclid=x')).toMatchObject({ url: undefined, leftOut: [] });
  });
});

describe('the url of a draft', () => {
  it('has no base path, which stays on the route', async () => {
    expect(await written('/app/item', 'http://h/app/item?id=1', 'http://h/app')).toMatchObject({ route: '/app/item', url: '/item?id=1' });
  });

  it('is the path alone for a dynamic route whose query is left out, since it needs one', async () => {
    expect(await written('/products/[id]', `http://h/products/7?token=${SECRET}`)).toMatchObject({ url: '/products/7', leftOut: ['credential'] });
    expect(await written('/products/[id]', 'http://h/products/7?ref=a')).toMatchObject({ url: '/products/7?ref=a', leftOut: [] });
  });

  it('is marked as written by plan', async () => {
    const { text } = await written('/item', 'http://h/item?id=1');
    expect(readMarks(text, 'yaml', 'item').url).toEqual({ source: 'plan' });
  });
});

describe('a name that says personal data or a capability is left out, whatever its value reads as', () => {
  it.each([
    'phone=4155551212',
    'phone_number=4155551212',
    'tel=4155551212',
    'telephone=4155551212',
    'mobile=4155551212',
    'ssn=123456789',
    'dob=1980-02-03',
    'birth_date=1980-02-03',
    'birthday=1980-02-03',
    'email=jane',
    'userEmail=jane',
    'e-mail=jane',
    'user=jane.doe',
    'username=jane',
    'userName=jane',
    'user_id=5',
    'state=abcdefghijklmnopqrstuvwx',
    'verifier=correct-horse-battery',
    'challenge=correct-horse',
    'cell=4155551212',
    'passport=X1234567',
    'account=12345678',
    'address=12+Main+St',
    'first_name=Jane',
    'last_name=Doe',
    'fullname=jane',
    'customer=jane',
    'login=jane',
    'taxid=123456789',
    'mail=jane',
    'whatsapp=4155551212',
    'userid=5',
    'zip=94107',
  ])('%s: personal data', async (parameter) => {
    expect(await written('/item', `http://h/item?id=1&${parameter}&tab=a`)).toMatchObject({ url: '/item?id=1&tab=a', leftOut: ['personal'] });
  });

  it.each([
    `share_id=${UUID}`,
    `ref_id=${UUID}`,
    `share=abc123`,
    `ref=abc123`,
    `public=a1b2c3d4`,
    `guest=${UUID}`,
    `view=${UUID}`,
    'link=0123456789ab',
    'publicLink=k3j9x2',
    'shared=ab12cd',
    'preview=ab12cd34',
    'invitee=ab12cd',
  ])('%s: a capability', async (parameter) => {
    expect(await written('/item', `http://h/item?id=1&${parameter}&tab=a`)).toMatchObject({ url: '/item?id=1&tab=a', leftOut: ['credential'] });
  });

  it.each(['view=grid', 'ref=homepage', 'ref=nav-2024', 'public=true', 'link=1', 'share=twitter', 'hotel=ritz', 'statement=2024', 'superuser=0', 'shared=team', 'preview=true', 'zipper=metal', `product_id=${UUID}`])(
    'keeps %s',
    async (parameter) => {
      expect(await written('/item', `http://h/item?${parameter}`)).toMatchObject({ url: `/item?${parameter}`, leftOut: [] });
    },
  );
});

describe('a path that holds a credential or an email address', () => {
  it.each([
    `/reset/${UUID}`,
    '/invite/0123456789abcdef0123456789abcdef',
    '/users/jane%40example.com',
    '/a%3Bjsessionid=abc123',
    '/go/https%3A%2F%2Fuser%3Apass%40host.test',
    '/go/user:pass@localhost',
    '/go/user%3Apass%40localhost',
    '/reset/MQ/c3x9ab-0123456789abcdef0123456789abcdef/',
    '/email/verify/1/0123456789abcdef0123456789abcdef01234567',
    `/#/reset/${UUID}`,
    `/app#!/verify/${UUID}`,
    '/invite/M43M-XERT-XFAA-Z244-AZYZ',
    '/reset/kowgovqoobejqtutibydugsv',
    '/unsubscribe/BAh7CEkiD3Nlc3Npb25faWQGOgZFVA==--0123456789abcdef0123456789abcdef01234567',
    '/password_resets/0123456789abcdef0123456789abcdef/edit',
    `/resetpassword/${UUID}`,
    `/share/link/${UUID}`,
    `/#/invite/accept/${UUID}`,
  ])('%s gets no spec', (address) => expect(holdsCredentialPath(address)).toBe(true));

  it.each([
    `/share/products/${UUID}`,
    `/product/${UUID}`,
    `/orders/${UUID}?token=abc`,
    '/item#access_token=abc',
    '/#/settings',
    '/reset-password',
    '/shared/iphone15-pro-max-silicone-case',
    '/help/reset/how-to-reset-2fa-on-your-phone',
    '/token/erc20-usd-coin-on-ethereum',
    '/confirmation/order-2025-000123456-thanks',
    '/wiki/Token:Definition',
    '/@jane@mastodon.social',
  ])('%s is drafted', (address) => expect(holdsCredentialPath(address)).toBe(false));
});
