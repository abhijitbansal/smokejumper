import { describe, expect, it } from 'vitest';
import { redactForIdentity, redactText } from '../src/index';

// A path can hold a credential or an email address that no `?name=` announces: a `;` or a `?` that is percent-encoded, a
// `name=value` between slashes, an opaque token after a word such as `reset`, a webhook. Every value here is made up.

const HEX = '9f8c2d1a7b6e5f4c3d2a1b0c9e8f7a6d';
const UUID = '123e4567-e89b-42d3-a456-426614174000';
const OPAQUE = 'AbC9dEf2GhI7jKl4MnO8pQr1';
const HOOK = 'Zq8Xw3Lm9Rt2Vb7Nc5Hd4Jf6';
/** The shapes of the password reset of Django and of the address verification of Laravel. */
const DJANGO = `c3x9ab-${HEX}`;
const LARAVEL = '0123456789abcdef0123456789abcdef01234567';
/** A primary key that is a UUID, as Django writes it in a reset address. */
const LONG_UID = Buffer.from(UUID).toString('base64url');
/** Built from parts, so that no scanner reads a token in this file. */
const ENCODED_TOKEN = 'gh' + 'p%5F' + 'a1B2'.repeat(9);

describe('a credential or an email address in a path is masked', () => {
  it.each([
    // pairs that are encoded, or set between slashes
    ['/a%3Bjsessionid=ABC123DEF456', '/REDACTED'],
    ['/a%3Bjsessionid%3DABC123DEF456', '/REDACTED'],
    ['/a%253Bjsessionid%253DABC123DEF456', '/REDACTED'],
    ['/a/token=ABC123DEF456', '/a/token=REDACTED'],
    ['/a/token:ABC123DEF456', '/a/token:REDACTED'],
    ['/u/jane@163.example.test', '/u/REDACTED'],
    // `user:password@host` inside a path, plain and encoded
    ['/go/https%3A%2F%2Fuser%3Apass%40host.test', '/go/REDACTED'],
    ['/go/https%253A%252F%252Fuser%253Apass%2540host.test', '/go/REDACTED'],
    ['/go/user:pass@localhost', '/go/REDACTED'],
    ['/go/user%3Apass%40localhost', '/go/REDACTED'],
    ['/go/user%253Apass%2540localhost%253A8080/x', '/go/REDACTED/x'],
    ['/go/app:s3cret!@db', '/go/REDACTED'],
    ['/go/app%3As3cret!%40db.internal', '/go/REDACTED'],
    ['/go/app%3Ap%40ss%24%40redis', '/go/REDACTED'],
    ['/go/%3As3cret%40redis', '/go/REDACTED'],
    ['GET http://h.test/go/user:pass@localhost.', 'GET http://h.test/go/REDACTED'],
    // a name longer than a shape's mask would leave it: the first pass must see what a second would
    [`/go/${'a'.repeat(80)}:pass@db`, '/go/REDACTED'],
    // a plain pair in the same segment does not excuse an encoded one
    ['/x/a%3Btoken%3Dtopsecret1;jsessionid=abc1', '/x/REDACTED'],
    ['/x/token=abc1&q%3Dz%26password%3Dtopsecret1', '/x/REDACTED'],
    ['/u/jane@example.md', '/u/REDACTED'],
    ['/a/apiKey=ABC123DEF456/next', '/a/apiKey=REDACTED/next'],
    ['/a/token%3DABC123DEF456', '/a/REDACTED'],
    ['/go/%3Ftoken%3DABC123DEF456', '/go/REDACTED'],
    ['/proxy/https%3A%2F%2Fci%3Ahunter2%40host.test%2Fx', '/proxy/REDACTED'],
    // an opaque token after a word that says what it is
    [`/reset/${HEX}`, '/reset/REDACTED'],
    [`/invite/${UUID}`, '/invite/REDACTED'],
    [`/verify/${OPAQUE}`, '/verify/REDACTED'],
    [`/reset-password/${HEX}`, '/reset-password/REDACTED'],
    [`/auth/magic-link/${UUID}`, '/auth/magic-link/REDACTED'],
    [`/account/confirmEmail/${UUID}`, '/account/confirmEmail/REDACTED'],
    [`/email_verification/${OPAQUE}`, '/email_verification/REDACTED'],
    [`/unsubscribe/${HEX}/done`, '/unsubscribe/REDACTED/done'],
    [`/share/12345678901234567890`, '/share/REDACTED'],
    [`/activate/${OPAQUE}`, '/activate/REDACTED'],
    [`/recover/${HEX}`, '/recover/REDACTED'],
    [`/token/${OPAQUE}`, '/token/REDACTED'],
    [`http://shop.test/reset/${UUID}?next=1`, 'http://shop.test/reset/REDACTED?next=1'],
    [`http://shop.test/#/reset/${UUID}`, 'http://shop.test/#/reset/REDACTED'],
    [`failed to open /reset/${UUID}.`, 'failed to open /reset/REDACTED.'],
    // one short id between the word and the token: the id stays
    [`/reset/MQ/${DJANGO}/`, '/reset/MQ/REDACTED/'],
    [`/reset/MTIzNDU2Nw/${DJANGO}/`, '/reset/MTIzNDU2Nw/REDACTED/'], // the user 1234567
    [`/reset/MTIzNDU2Nzg5MDEy/${DJANGO}/`, '/reset/MTIzNDU2Nzg5MDEy/REDACTED/'], // the user 123456789012
    [`/email/verify/1/${LARAVEL}`, '/email/verify/1/REDACTED'],
    [`/invite/1234567890/${UUID}`, '/invite/1234567890/REDACTED'],
    [`/reset/v2/${HEX}`, '/reset/v2/REDACTED'],
    [`/reset-password/Mjk/${DJANGO}?next=1`, '/reset-password/Mjk/REDACTED?next=1'],
    // a part that is masked itself is the id between: a second pass would read its mask as one
    [`/reset/${UUID}/${UUID}`, '/reset/REDACTED/REDACTED'],
    [`/verify/jane@example.test/${LARAVEL}`, '/verify/REDACTED/REDACTED'],
    [`/reset/${LONG_UID}/${DJANGO}`, '/reset/REDACTED/REDACTED'],
    [`/reset/${ENCODED_TOKEN}/${UUID}`, '/reset/REDACTED/REDACTED'],
    [`/invite/https%3A%2F%2Fu%3Ap%40h.test/${UUID}`, '/invite/REDACTED/REDACTED'],
    // the webhook shape
    [`/services/T00000000/B00000000/${HOOK}`, '/services/T00000000/B00000000/REDACTED'],
    // an email address, plain or encoded
    ['/u/jane@example.test', '/u/REDACTED'],
    ['/u/jane%40example.test', '/u/REDACTED'],
    ['/u/jane%2540example.test', '/u/REDACTED'],
    ['/u/jane.doe+x@mail.example.co.uk/orders', '/u/REDACTED/orders'],
    ['GET http://shop.test/api/users/jane@example.test 404', 'GET http://shop.test/api/users/REDACTED 404'],
  ])('%s', (text, masked) => {
    expect(redactText(text)).toBe(masked);
    expect(redactText(masked)).toBe(masked);
  });
});

describe('one pass masks all that a second would', () => {
  // `report.json` is masked twice and a request log or a pack once: the two must not differ
  const segments = [
    'reset', 'share', '1', 'MQ', 'abc', UUID, HEX, LONG_UID, 'jane@example.test', ENCODED_TOKEN, 'token=x1', 'a;sid=1', 'user:pass@db',
    'https%3A%2F%2Fu%3Ap%40h', 'REDACTED', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlMTIz',
  ];

  it('holds for every path of up to four such segments', () => {
    let paths = [''];
    const differs: string[] = [];
    for (let length = 1; length <= 4; length += 1) {
      paths = paths.flatMap((path) => segments.map((segment) => `${path}/${segment}`));
      for (const path of paths) {
        const once = redactText(path);
        if (redactText(once) !== once) differs.push(path);
      }
    }

    expect(differs.slice(0, 5)).toEqual([]);
  });
});

describe('a query value that holds a credential, plain or encoded, is masked whole', () => {
  it.each([
    ['/a?next=ci%3Ahunter2%40host.test', '/a?next=REDACTED'],
    ['/a?next=ci:hunter2@host.test&tab=1', '/a?next=REDACTED&tab=1'],
    ['/a?next=ci%253Ahunter2%2540localhost', '/a?next=REDACTED'],
    ['/a?data=token%3DS3CRETVALUE&tab=1', '/a?data=REDACTED&tab=1'],
    ['/a?data=token%253DS3CRETVALUE', '/a?data=REDACTED'],
    ['/a?data=token=S3CRETVALUE', '/a?data=REDACTED'],
    [`/a?next=%2Freset%2F${HEX}`, '/a?next=REDACTED'],
    [`/a?next=%252Freset%252FMQ%252F${DJANGO}`, '/a?next=REDACTED'],
    ['/a?u=%2Fusers%2Fjane%40example.test', '/a?u=REDACTED'],
    ['/a?x=%zz%3Dq&data=password%3Dabc%E0%A4', '/a?x=%zz%3Dq&data=REDACTED'],
    ['http://shop.test/#/a?data=apiKey%3Dabc', 'http://shop.test/#/a?data=REDACTED'],
  ])('%s', (text, masked) => {
    expect(redactText(text)).toBe(masked);
    expect(redactText(masked)).toBe(masked);
  });

  it.each([
    [`/a?next=%2Fproducts%2F${UUID}`],
    ['/a?return=https%3A%2F%2Fshop.test%2Flogin'],
    // an address alone is no credential: only one in a path is masked
    ['/a?email=jane%40example.test'],
    ['/a?sort=price%3Aasc'],
    ['/a?scope=auth%3Aread'],
    ['/a?pkg=npm%3Areact%40latest'],
    ['/a?q=%zz%E0%A4%A'],
    ['/a?q=red%20shoe&page=2'],
  ])('leaves %s as it is', (text) => {
    expect(redactText(text)).toBe(text);
  });
});

describe('an ordinary path stays as it is written', () => {
  it.each([
    [`/product/${UUID}`],
    [`/orders/${UUID}`],
    [`/files/${HEX}`],
    ['/reset/how-to-reset-your-password'],
    ['/share/my-2024-summer-vacation-photos'],
    [`/reset/${HEX.slice(0, 19)}`],
    [`/share/${HEX}.png`],
    ['/shared/chunks/app.js'],
    ['/tokens/list'],
    ['/reset/REDACTED'],
    ['https://auth.shop.test:8443/login'],
    ['//auth.shop.test:8443/login'],
    ['http://h/assets/session.js:12:5'],
    ['at http://h/auth:12:5'],
    ['/npm/vue@3.4.21/dist/vue.js'],
    ['/npm/@scope/pkg@1.0.0-rc.1/x.js'],
    ['/npm/react@18.3.0-canary.abc/index.js'],
    ['/npm/svelte@5.0.0-next.alpha/'],
    // the run's own files of a page pass: `redactDeep` reads every path of a report
    ['screenshots/shop@1440.png'],
    ['snapshots/shop@1440.yml'],
    ['traces/shop@375-flows.zip'],
    ['traces/item-q1a2b3c@375-v1a2b3c-flows.zip'],
    ['requests/shop@375.json'],
    ['/run/snapshots/shop@375-judge-narrow.yml'],
    // the verbs of an API that names them after a colon
    ['/v1/tokens:revoke'],
    ['/v1/sessions:create'],
    ['/v1/password:resetNow'],
    // a package and its version or tag, as a module CDN writes them
    ['/npm:react@18.2.0/index.js'],
    ['/npm:react@latest'],
    ['/npm:@types/node@20'],
    ['/jsr:@std/path@1.0.0/mod.ts'],
    ['/img/logo@2x.png'],
    ['/img/logo@1.5x.webp'],
    ['/img/icon@dark.svg'],
    ['/@vite/client'],
    ['/design/tokens.css'],
    ['/users/:token/edit'],
    ['mailto:jane@example.test'],
    ['write to jane@example.test about it'],
    ['/wiki/Category:Design'],
    ['/search?q=a%20b&lang=en'],
    ['/sale/50%25-off'],
    ['/a/%zz/%E0%A4%A'],
    ['/author=jane'],
    // an ordinary word, or two ids, between the word and the value
    [`/share/products/${UUID}`],
    [`/share/items/${UUID}`],
    [`/reset/1/2/${UUID}`],
    [`/orders/1/${UUID}`],
    ['/verify/1/how-to-verify-your-address'],
    // longer than a short id, and no number in base64 as Django writes one
    [`/share/MyProject/${UUID}`],
    [`/verify/HowItWorks/${UUID}`],
    [`/share/MTIzNDU2Nx-draft/${UUID}`],
  ])('%s', (text) => {
    expect(redactText(text)).toBe(text);
  });
});

describe('redactForIdentity', () => {
  // what tells one finding from another must not change with a wider mask
  it.each([
    [`/reset/${HEX}`],
    ['/a/token=ABC123DEF456'],
    ['/u/jane@example.test'],
    ['/a%3Bjsessionid=ABC123DEF456'],
    [`/reset/MQ/${DJANGO}`],
    ['/a?next=ci%3Ahunter2%40host.test'],
  ])('leaves %s as it was before the path rules', (text) => {
    expect(redactForIdentity(text)).toBe(text);
  });

  it('still masks what a query and a known shape give away', () => {
    expect(redactForIdentity('/a?token=abc')).toBe('/a?token=REDACTED');
    expect(redactForIdentity('/a;jsessionid=abc')).toBe('/a;jsessionid=REDACTED');
  });
});

describe('the path rules on long hostile text', () => {
  it.each([
    ['/reset/', `${'a'.repeat(30)}1`],
    ['/', 'a@a.'],
    ['/', '%40'],
    ['/a=', 'b;'],
    ['/services/T000000/', 'B000000'],
    ['/a?b=', '%25'],
    ['&a=', 'b:'],
  ])('finishes a 200k run of %s%s in linear time', (lead, unit) => {
    const text = (lead + unit).repeat(Math.ceil(200_000 / (lead.length + unit.length)));

    const started = performance.now();
    redactText(text);

    // generous for a loaded machine; a quadratic rule takes minutes on this
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
