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

  it('holds for the shapes of frameworks and services, in paths of up to three segments', () => {
    const shapes = [
      ...segments, 'key', 'aB3xY9QkaB3xY9Qk.aB3xY9Qk', `MQ-c3x1ab-${HEX}`, 'password:Xk9mQ2vL7pRt', 'ci:pw@10.0.0.1',
      `bot123456789:${'AAExample'.repeat(4)}`, 'main.css.gz',
    ];
    let paths = [''];
    const differs: string[] = [];
    for (let length = 1; length <= 3; length += 1) {
      paths = paths.flatMap((path) => shapes.map((segment) => `${path}/${segment}`));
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

// base64 of no real key: one unbroken run of mixed classes
const RUN = 'aB3xY9Qk'.repeat(5);
/** Built from parts, so that no scanner reads a bot or a webhook token in this file. */
const BOT = ['AAExample', 'ExampleExample', 'ExampleExample'].join('');

describe('an ordinary address of a shop, a blog, a wiki, a doc or a package stays', () => {
  it.each([
    // a slug of words with a part that mixes letters and digits, after a word such as `shared` or `reset`
    '/shared/iphone15-pro-max-silicone-case',
    '/shared/galaxy-s24-ultra-leather-wallet',
    '/shared/with-me/iphone15-pro-max-silicone-case',
    '/shared/2024-annual-report-Q3-final-v2b',
    '/shared/Documents/Q3-2024-board-meeting-notes',
    '/share/how-to-share-your-screen-on-teams',
    '/share/dQw4w9WgXcQ',
    '/help/reset/how-to-reset-2fa-on-your-phone',
    '/help/reset/smart-tv/how-to-reset-2023-models-4k',
    '/help/reset/smart-watch/how-to-reset-series9-watch',
    '/recover/files-from-windows11-laptop',
    '/recover/windows-11/restore-files-from-win11-backup',
    '/recovery/post-surgery-week1-exercises-guide',
    '/docs/verify/step-2b-check-your-domain-name',
    '/docs/tokens/oauth2-access-token-lifetimes',
    '/docs/tokens/color-primary-500-hover-state',
    '/docs/tokens/spacing-2xl-and-3xl-examples',
    '/docs/tokens/openid.connect.discovery-metadata',
    '/docs/reset/api~v2.reference~overview',
    '/token/erc20-usd-coin-on-ethereum',
    // the address of a contract: public, and always 0x and 40 hex
    '/token/0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    '/blog/share-your-story/covid19-stories-from-the-team',
    '/magic-the-gathering/black-lotus-1993-alpha-psa10',
    '/magic/mtg-modern-horizons3-booster-box',
    '/confirmation/order-2025-000123456-thanks',
    '/invite/summer-party-2025-07-14-berlin',
    '/verify/www.my-shop-domain123.com',
    '/shared/assets/main-chunk-B3xK9aQz.js:12:5',
    // packages, their versions, refs and digests
    '/npm/react@18.2.0/umd/react.js',
    '/npm/vue@next/dist/vue.js',
    '/npm/lodash@release.next/x.js',
    '/gh/user/repo@main.branch/x',
    '/r/library/nginx:1.25@sha256:abcdef',
    // a social name, and files named with an `@`
    '/@jane@mastodon.social',
    '/img/photo@home.heic',
    '/img/clip@hd.mp3',
    '/font/inter@latest.ttf',
    '/wasm/core@next.wasm',
    // a colon that names a page, a key of music, a pin of a map or a verb of an API
    '/wiki/Key:Value_store',
    '/wiki/Token:Definition',
    '/wiki/Session:2024-01',
    '/wiki/Code:Python3',
    '/genre/key:c-major',
    '/maps/pin:12.5,13.2',
    '/v1/tokens:v2revoke',
    '/v1/sessions:create-now',
    '/x?q=token:erc20',
    '/x?next=/reset/how-to-reset-2fa-on-your-phone',
    // a file of any short ending, after a word such as `shared`, with or without its line and column
    '/src/shared/ProductCardSkeleton.astro:14:3',
    '/docs/tokens/SemanticColorTokensV2.mdx',
    '/shared/useLocalStorageState.mts',
    '/assets/shared/main-B3xK9aQzB3xK.css.gz',
    `/share/${HEX}.zip`,
  ])('%s', (text) => {
    expect(redactText(text)).toBe(text);
  });
});

describe('a token in the shape a framework or a service gives it is masked', () => {
  it.each([
    // django-allauth: the signed key of a confirmation, and the reset key behind `key`
    [`/accounts/confirm-email/MjQ:1rXyZa:${RUN.slice(0, 27)}/`, '/accounts/confirm-email/REDACTED/'],
    [`/accounts/confirm-email/MjQ%3A1rXyZa%3A${RUN.slice(0, 27)}/`, '/accounts/confirm-email/REDACTED/'],
    [`/accounts/password/reset/key/MQ-c3x1ab-${HEX}/`, '/accounts/password/reset/key/REDACTED/'],
    [`/accounts/password/reset/key/1-c3x1ab-${HEX}/`, '/accounts/password/reset/key/REDACTED/'],
    // `.`, `~` and an encoded `=` inside the token
    [`/reset/${RUN}.${RUN}`, '/reset/REDACTED'],
    [`/reset/${RUN}~x`, '/reset/REDACTED'],
    [`/reset/${RUN}%3D%3D`, '/reset/REDACTED'],
    [`/reset/${RUN}==`, '/reset/REDACTED=='],
    [`failed to open /reset/${RUN}.${RUN}.`, 'failed to open /reset/REDACTED.'],
    // short parts and no word among them
    ['/verify/aB3x-Y9kQ-p7Lm-2nZt-5rWq', '/verify/REDACTED'],
    // random base64url that holds a word by chance: a short part of mixed case is no word beside it
    ['/reset/gNbEXU-tXgGhmkW1P-TUCQ', '/reset/REDACTED'],
    ['/invite/f8TlvYGd-Lxb-qYMK-c2pGueDseHJr8-', '/invite/REDACTED'],
    ['/reset/GDps-N9-PRS-LqpKq-3hhg', '/reset/REDACTED'],
    ['/invite/Ed-WNBEUiy-son-WD_cPg0qyuOBx4rX5', '/invite/REDACTED'],
    ['/accounts/confirm-email/MjQ:Osgv96:DvdskzL3ASNmBjxRwZjxBh1-kg4_ixIBK-VdhdB-uqc/', '/accounts/confirm-email/REDACTED/'],
    // user info before an IP address
    ['/proxy/ci:hunter2pw@10.0.0.1/x', '/proxy/REDACTED/x'],
    ['/proxy/ci%3Ahunter2pw%4010.0.0.1', '/proxy/REDACTED'],
    ['/proxy/ci:hunter2pw@[::1]/x', '/proxy/REDACTED/x'],
    // webhooks
    [`/api/webhooks/123456789012345678/${RUN}${RUN.slice(0, 28)}`, '/api/webhooks/123456789012345678/REDACTED'],
    [`/api/v10/webhooks/123456789012345678/${RUN}`, '/api/v10/webhooks/123456789012345678/REDACTED'],
    [`/bot123456789:${BOT}/sendMessage`, '/REDACTED/sendMessage'],
    [`/webhookb2/${UUID}@${UUID}/IncomingWebhook/${HEX}/${UUID}`, `/webhookb2/${UUID}@${UUID}/IncomingWebhook/REDACTED/${UUID}`],
    [`/triggers/T00000000/1234567890123/${HEX}`, '/triggers/T00000000/1234567890123/REDACTED'],
    // a value after a colon that reads as a token
    ['/a/password:Xk9mQ2vL7pRt', '/a/password:REDACTED'],
  ])('%s', (text, masked) => {
    expect(redactText(text)).toBe(masked);
    expect(redactText(masked)).toBe(masked);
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
    ['dots', `/reset/${'aB3.'.repeat(50_000)}`],
    ['line and column', `/reset/a.js${':1'.repeat(100_000)}x`],
    ['a value behind a colon', `/a/token:${'aB3.'.repeat(50_000)}`],
  ])('finishes one long segment of %s in linear time', (_name, text) => {
    const started = performance.now();
    redactText(text);

    expect(performance.now() - started).toBeLessThan(10_000);
  });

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
