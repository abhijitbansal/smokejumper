import { describe, expect, it } from 'vitest';
import { fc, it as prop } from '@fast-check/vitest';
import { findSecrets, maskCutShapes, maskSecrets, redactText, SECRET_SHAPES, SHOWN_CHARS, type SecretKind } from '../src/index';

// every secret-shaped string is built from parts, so no committed file holds one
const pem = (word: string): string => [`-----BEGIN`, word, 'KEY-----'].join(' ');
const pemEnd = (word: string): string => pem(word).replace('BEGIN', 'END');
const AWS = 'AK' + 'IA' + 'A1B2C3D4E5F6G7H8';
const JWT = ['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.');

const TRIGGERS: Array<[SecretKind, string, string]> = [
  ['pem-private-key', `${pem('RSA PRIVATE')}\n${'MIIB'.repeat(12)}\n${pemEnd('RSA PRIVATE')}`, 'PEM private key ----…REDACTED'],
  ['aws-access-key-id', AWS, 'AWS access key id AKIA…REDACTED'],
  ['github-token', 'gh' + 'p_' + 'a1B2'.repeat(9), 'GitHub token ghp_…REDACTED'],
  ['stripe-live-secret-key', 'sk' + '_live_' + 'a1B2'.repeat(6), 'Stripe live secret key sk_l…REDACTED'],
  ['slack-token', 'xo' + 'xb-' + '1234567890-abcdefghij', 'Slack token xoxb…REDACTED'],
  ['google-api-key', 'AI' + 'za' + 'a1B2_'.repeat(7), 'Google API key AIza…REDACTED'],
  ['jwt', JWT, 'JWT eyJa…REDACTED'],
];
const MUST_NOT: string[] = [
  pem('PUBLIC'),
  'AK' + 'IA' + 'A1B2C3D4E5F6G7H',
  AWS.toLowerCase(),
  'gh' + 'p_' + 'a1B2'.repeat(8),
  'pk' + '_live_' + 'a1B2'.repeat(6),
  'pk' + '_test_' + 'a1B2'.repeat(6),
  'sk' + '_test_' + 'a1B2'.repeat(6),
  'xo' + 'xb-' + '12345',
  'AI' + 'za' + 'a1B2_'.repeat(6),
  ['eyJ' + 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)].join('.'),
];

// both sides of every length bound, and every prefix the patterns list
const fine = 'fineGrained_'.repeat(7).slice(0, 82);
/** The fewest characters that count as a key body. */
const BODY = 'MIIB'.repeat(4);
const BOUNDARY_HITS: Array<[string, SecretKind, string]> = [
  ['the temporary AWS prefix', 'aws-access-key-id', 'AS' + 'IA' + 'A1B2C3D4E5F6G7H8'],
  ['a GitHub OAuth token', 'github-token', 'gh' + 'o_' + 'x'.repeat(36)],
  ['a GitHub user token', 'github-token', 'gh' + 'u_' + 'x'.repeat(36)],
  ['a GitHub server token', 'github-token', 'gh' + 's_' + 'x'.repeat(36)],
  ['a GitHub refresh token', 'github-token', 'gh' + 'r_' + 'x'.repeat(36)],
  ['a GitHub token of 255 characters', 'github-token', 'gh' + 'p_' + 'x'.repeat(255)],
  ['a fine-grained GitHub token of 82 characters', 'github-token', 'github' + '_pat_' + fine],
  ['a Stripe key of exactly 24 characters', 'stripe-live-secret-key', 'sk' + '_live_' + 'x'.repeat(24)],
  ['a Stripe restricted key', 'stripe-live-secret-key', 'rk' + '_live_' + 'x'.repeat(24)],
  ['a Slack token of exactly 10 characters', 'slack-token', 'xo' + 'xp-' + 'x'.repeat(10)],
  ['a Slack app token', 'slack-token', 'xo' + 'xa-' + 'x'.repeat(10)],
  ['a Slack refresh token', 'slack-token', 'xo' + 'xr-' + 'x'.repeat(10)],
  ['a Slack workspace token', 'slack-token', 'xo' + 'xs-' + 'x'.repeat(10)],
  ['a JWT with three segments of exactly the shortest length', 'jwt', ['eyJ' + 'a'.repeat(8), 'eyJ' + 'b'.repeat(8), 'c'.repeat(8)].join('.')],
  ['an unnamed private key', 'pem-private-key', `${pem('PRIVATE')}\n${BODY}`],
  ['an EC private key', 'pem-private-key', `${pem('EC PRIVATE')}\n${BODY}`],
  ['a DSA private key', 'pem-private-key', `${pem('DSA PRIVATE')}\n${BODY}`],
  ['an OpenSSH private key', 'pem-private-key', `${pem('OPENSSH PRIVATE')}\n${BODY}`],
  ['an encrypted private key', 'pem-private-key', `${pem('ENCRYPTED PRIVATE')}\n${BODY}`],
  ['a body of exactly 16 characters on the header line', 'pem-private-key', `${pem('PRIVATE')}${BODY}`],
  ['a traditional encrypted key, with its two header lines', 'pem-private-key', `${pem('RSA PRIVATE')}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${'0F'.repeat(16)}\n\n${BODY}`],
  ['a key shown with <br> line breaks', 'pem-private-key', `${pem('PRIVATE')}<br>${BODY}<br/>${BODY}<br />${pemEnd('PRIVATE')}`],
  ['a key in JSON with escaped slashes', 'pem-private-key', `${pem('PRIVATE')}\\nMIIB\\/IIBMIIBMIIB\\/IIB`],
];
const BOUNDARY_MISSES: Array<[string, string]> = [
  ['an AWS key id of 17 characters', `${AWS}9`],
  ['an AWS key id inside a longer upper-case word', `Z${AWS}`],
  ['a GitHub token of 35 characters', 'gh' + 'p_' + 'x'.repeat(35)],
  ['a GitHub token of 256 characters', 'gh' + 'p_' + 'x'.repeat(256)],
  ['a GitHub token inside a longer word', 'a' + 'gh' + 'p_' + 'x'.repeat(36)],
  ['a fine-grained GitHub token of 81 characters', 'github' + '_pat_' + fine.slice(1)],
  ['a fine-grained GitHub token of 83 characters', 'github' + '_pat_' + fine + 'x'],
  ['a Stripe key of 23 characters', 'sk' + '_live_' + 'x'.repeat(23)],
  ['a Stripe key inside a longer word', 'ri' + 'sk' + '_live_' + 'x'.repeat(24)],
  ['a Slack token of 9 characters', 'xo' + 'xb-' + 'x'.repeat(9)],
  ['a Slack token inside a longer word', 'a' + 'xo' + 'xb-' + 'x'.repeat(10)],
  ['a Google key of 36 characters', 'AI' + 'za' + 'x'.repeat(36)],
  ['a Google key inside a longer word', 'a' + 'AI' + 'za' + 'x'.repeat(35)],
  ['a JWT header of 7 characters', ['eyJ' + 'a'.repeat(7), 'eyJ' + 'b'.repeat(8), 'c'.repeat(8)].join('.')],
  ['a JWT payload of 7 characters', ['eyJ' + 'a'.repeat(8), 'eyJ' + 'b'.repeat(7), 'c'.repeat(8)].join('.')],
  ['a JWT signature of 7 characters', ['eyJ' + 'a'.repeat(8), 'eyJ' + 'b'.repeat(8), 'c'.repeat(7)].join('.')],
  ['a certificate', pem('CERTIFICATE').replace(' KEY', '')],
  // a key counts only with a key body: a page that quotes the header line holds no key
  ['a header line alone', pem('PRIVATE')],
  ['a header line quoted in prose', `the file starts with ${pem('RSA PRIVATE')} and then the internationalization notes`],
  ['a header line with a body of 15 characters', `${pem('PRIVATE')}\n${BODY.slice(1)}`],
  ['a header line and its end line with nothing between', `${pem('PRIVATE')}\n${pemEnd('PRIVATE')}`],
];

describe('SECRET_SHAPES', () => {
  it('lists the seven kinds in order, and only the JWT is not looked for in a page', () => {
    expect(SECRET_SHAPES.map((s) => [s.kind, s.inPage])).toEqual([
      ['pem-private-key', true],
      ['aws-access-key-id', true],
      ['github-token', true],
      ['stripe-live-secret-key', true],
      ['slack-token', true],
      ['google-api-key', true],
      ['jwt', false],
    ]);
  });
});

// a library that shortens a value ends it with `...`: what is left has no shape, but it is the start of the secret
describe('maskCutShapes', () => {
  it.each([
    ['a GitHub token', 'gh' + 'p_a1B2a1B2a1B2a1B2', 'ghp_…REDACTED'],
    ['a fine-grained GitHub token', 'github_' + 'pat_11ABCDEFG', 'gith…REDACTED'],
    ['a Stripe key', 'sk' + '_live_a1B2a1B2a1B2', 'sk_l…REDACTED'],
    ['a restricted Stripe key', 'rk' + '_live_a1B2a1B2a1B2', 'rk_l…REDACTED'],
    ['a Slack token', 'xo' + 'xb-123456789012345', 'xoxb…REDACTED'],
    ['a Google key', 'AI' + 'zaSyA-1234567890abc', 'AIza…REDACTED'],
    ['an AWS key id', 'AK' + 'IAA1B2C3D4E5', 'AKIA…REDACTED'],
    ['a JWT cut in its second part', 'ey' + 'JhbGciOi.eyJzdWIiOi', 'eyJh…REDACTED'],
  ])('masks the start of %s that was cut', (_name, start, shown) => {
    expect(maskCutShapes(`<input data-key="${start}..." id="q">`)).toBe(`<input data-key="${shown}..." id="q">`);
    expect(maskCutShapes(`x="Bearer ${start}..."`)).toBe(`x="Bearer ${shown}..."`);
  });

  it.each([
    ['a prefix that nothing was cut after', 'gh' + 'p_a1B2a1B2 and more...'],
    ['a shortened value of another kind', '<a title="Read the whole st...">'],
    ['a masked token that was cut', 'ghp_…REDACTED...'],
  ])('leaves %s', (_name, text) => {
    expect(maskCutShapes(text)).toBe(text);
  });
});

describe('a private key in other written forms', () => {
  const BEGIN = pem('RSA PRIVATE');
  const END = pemEnd('RSA PRIVATE');
  const LINES = ['MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/', 'SECRETBODYSECRETBODY'];

  // a text snapshot collapses every run of whitespace to one space
  it.each([
    ['both header lines of a traditional encrypted key', 'Proc-Type: 4,ENCRYPTED DEK-Info: AES-128-CBC,0F0F0F0F0F0F0F0F0F0F0F0F0F0F0F0F'],
    ['a space after the comma of a header', 'Proc-Type: 4, ENCRYPTED DEK-Info: AES-256-CBC, 0F0F0F0F'],
  ])('masks a key on one line with %s', (_name, headers) => {
    expect(maskSecrets(`<pre>${BEGIN} ${headers} ${LINES.join(' ')} ${END}</pre>`)).toBe('<pre>----…REDACTED</pre>');
  });

  it.each([
    ['\\x0a', '\\x0a'],
    ['\\x0d\\x0a', '\\x0d\\x0a'],
    ['&#10;', '&#10;'],
    ['&#xA;', '&#xA;'],
    ['%0A', '%0A'],
  ])('masks a key whose line breaks are written as %s', (_name, lineBreak) => {
    expect(maskSecrets(`k = "${[BEGIN, ...LINES, END].join(lineBreak)}"`)).toBe('k = "----…REDACTED"');
  });
});

describe('findSecrets and maskSecrets', () => {
  it.each(TRIGGERS)('finds a %s and shows only its kind and first 4 characters', (kind, secret, shown) => {
    expect(findSecrets(`before ${secret} after`)).toEqual([{ kind, label: shown.split(' ').slice(0, -1).join(' '), shown }]);
  });

  it.each(TRIGGERS)('masks a %s in running text and leaves the rest', (_kind, secret) => {
    const masked = maskSecrets(`before ${secret} after`);
    expect(masked).toBe(`before ${secret.slice(0, 4)}…REDACTED after`);
    expect(maskSecrets(masked)).toBe(masked);
  });

  it.each(MUST_NOT)('leaves %j alone', (text) => {
    expect(findSecrets(text)).toEqual([]);
    expect(maskSecrets(`a ${text} b`)).toBe(`a ${text} b`);
  });

  it.each(BOUNDARY_HITS)('finds %s', (_name, kind, secret) => {
    expect(findSecrets(`(${secret})`).map((h) => h.kind)).toEqual([kind]);
    expect(maskSecrets(`(${secret})`)).toBe(`(${secret.slice(0, 4)}…REDACTED)`);
  });

  it.each(BOUNDARY_MISSES)('finds nothing in %s', (_name, text) => {
    expect(findSecrets(`(${text})`)).toEqual([]);
    expect(maskSecrets(`(${text})`)).toBe(`(${text})`);
  });

  // what stands before a secret in JSON text, an inline script or a coloured log line ends in a letter or a digit
  const ESCAPES: Array<[string, string]> = [
    ['an escaped newline', '\\n'],
    ['an escaped return', '\\r'],
    ['an escaped tab', '\\t'],
    ['a newline escaped twice, as JSON inside JSON', '\\\\n'],
    ['a unicode escape', '\\u0022'],
    ['a unicode escape of JSON inside JSON', '\\\\u000a'],
    ['a hex escape', '\\x22'],
    ['an ANSI colour code', '\u001b[31m'],
    ['an ANSI code with three numbers', '\u001b[1;38;5m'],
    ['an escaped quote', '\\"'],
  ];

  describe.each(ESCAPES)('after %s', (_name, escape) => {
    it.each(TRIGGERS)('a %s is found and masked', (kind, secret) => {
      const text = `{"env":"A=1${escape}${secret}${escape}B=2"}`;
      expect(findSecrets(text).map((h) => h.kind)).toEqual([kind]);
      expect(maskSecrets(text)).not.toContain(secret.slice(0, SHOWN_CHARS + 1));
    });
  });

  const KEY_BODY = 'MIIB'.repeat(12);
  const NEXT_LINE = 'QmFz'.repeat(12);

  it.each([
    ['line breaks escaped twice', '\\\\n'],
    ['line breaks escaped four times', '\\\\\\\\n'],
    ['unicode-escaped line breaks', '\\u000a'],
    ['unicode-escaped line breaks of JSON inside JSON', '\\\\u000D\\\\u000A'],
    ['a <br> with an attribute', '<br class="x">'],
    ['a <br> and then one with an attribute', '<br><br data-line="2">'],
  ])('masks a whole private key written with %s', (_name, lineBreak) => {
    const block = [pem('PRIVATE'), KEY_BODY, NEXT_LINE, pemEnd('PRIVATE')].join(lineBreak);
    const out = maskSecrets(`<${block}>`);
    expect(out).toBe('<----…REDACTED>');
  });

  // property: the same whatever escape precedes the secret, with nothing between the two
  prop.prop([fc.constantFrom(...TRIGGERS), fc.constantFrom(...ESCAPES.map(([, escape]) => escape)), fc.stringMatching(/^[ a-z.,:]*$/)])(
    'never leaves more than 4 characters of a secret that follows an escape',
    ([, secret], escape, before) => {
      expect(maskSecrets(`${before}${escape}${secret}`)).not.toContain(secret.slice(0, SHOWN_CHARS + 1));
    },
  );

  it('returns the hits in order of position, one per match', () => {
    expect(findSecrets(`${JWT} then ${AWS} then ${AWS}`).map((h) => h.kind)).toEqual(['jwt', 'aws-access-key-id', 'aws-access-key-id']);
  });

  it('masks the whole body of a private key block, not only its first line', () => {
    const block = TRIGGERS[0]![1];
    expect(maskSecrets(block)).toBe('----…REDACTED');
  });

  it('masks a private key block written with escaped line breaks, as in a JSON string', () => {
    const block = [pem('PRIVATE'), 'MIIB'.repeat(12), pemEnd('PRIVATE')].join('\\n');
    expect(maskSecrets(`{"k":"${block}"}`)).toBe('{"k":"----…REDACTED"}');
  });

  it('masks a private key block of 5,000,000 characters whole', () => {
    const block = `${pem('PRIVATE')}\n${'MIIB'.repeat(1_250_000)}\n${pemEnd('PRIVATE')}`;
    expect(maskSecrets(`<${block}>`)).toBe('<----…REDACTED>');
  });

  it('narrows to the kinds asked for', () => {
    const text = `${AWS} ${JWT}`;
    expect(findSecrets(text, { kinds: ['jwt'] }).map((h) => h.kind)).toEqual(['jwt']);
  });

  it('leaves out a secret whose exact text is also in the exempt text, and only that one', () => {
    const other = 'AK' + 'IA' + 'Z9Y8X7W6V5U4T3S2';
    expect(findSecrets(`a ${AWS} b ${other}`, { exempt: `<pre>${AWS}</pre>` }).map((h) => h.shown)).toEqual(['AWS access key id AKIA…REDACTED']);
    expect(findSecrets(`a ${AWS} b`, { exempt: `<pre>${AWS}</pre>` })).toEqual([]);
    expect(findSecrets(`a ${AWS} b`, { exempt: 'no secret here' })).toHaveLength(1); // positive control
  });

  // property: whatever surrounds a secret, no more than its first 4 characters survives.
  // The neighbours are drawn from an alphabet that cannot spell the first 5 characters of any trigger, and are
  // separated from the secret by spaces so a random neighbour cannot extend or break the token.
  const plain = fc.stringMatching(/^[ a-z.,:]*$/);
  prop.prop([fc.constantFrom(...TRIGGERS), plain, plain])('never leaves more than 4 characters of a secret', ([, secret], before, after) => {
    const text = `${before} ${secret} ${after}`;
    const out = maskSecrets(text) + findSecrets(text).map((h) => h.shown).join('');
    expect(out).not.toContain(secret.slice(0, SHOWN_CHARS + 1));
  });

  // property: the same where the secret is the value of a parameter, which the URL rules replace in their own way
  prop.prop([fc.constantFrom(...TRIGGERS), fc.constantFrom('?key=', '?data=', ';token=', '#access_token=', '?a=1&sig='), plain])(
    'never leaves more than 4 characters of a secret that is the value of a parameter',
    ([, secret], name, after) => {
      expect(redactText(`POST /p${name}${secret} ${after}`)).not.toContain(secret.slice(0, SHOWN_CHARS + 1));
    },
  );

  // every unit starts a match attempt: the work stays linear
  it.each([['xo' + 'xb-'], ['eyJ'], ['AK' + 'IA'], [pem('PRIVATE')], [`${pem('PRIVATE')}${' '.repeat(5_000)}`], [`${pem('PRIVATE')}\n${'DEK-Info: ,'.repeat(500)}`], ['sk' + '_live_'], ['gh' + 'p_'], ['AI' + 'za'], ['\\n' + 'eyJ'], ['\\u0022' + 'eyJaaaaaaaa.'], [`${pem('PRIVATE')}${'\\'.repeat(5_000)}`], [`${pem('PRIVATE')}<br `]])(
    'reads 200,000 characters of repeated %j in linear time',
    (unit) => {
      const text = unit.repeat(Math.ceil(200_000 / unit.length));
      const started = performance.now();
      maskSecrets(text);
      expect(performance.now() - started).toBeLessThan(2000); // quadratic work takes minutes here; the margin is far above 1 s of noise
    },
  );
});
