import { describe, expect, it } from 'vitest';
import { redactText } from '../src/index';

/**
 * `redactText` is order-independent (D291): every rule reads the original text, and what two rules both cover is masked
 * once. These tests put every pair of secret shapes next to each other, with each of 6 separators, and read what is printed.
 */

const BODY = 'MIIBVgIBADANBgkqhkiG9w0BAQEFAASCAUAwggE8AgEAAkEAq7BFUpkGp3+LQmlQYx2eqzDV+xeG8kx/sYQ';
const BODY_2 = 'Zx9Qv7Lp3Rt5Wn1Mk8Hd6Jf4Gb2Vc0NyTr+Ws/Ue5Io3Pa1Sd7Fg9Hj';
// every secret-shaped string is built from parts, so no committed file holds one
const BEGIN = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
const KEY_CUT = `${BEGIN}\n${BODY}\n${BODY_2}`;
const KEY_FULL = `${KEY_CUT}\n${BEGIN.replace('BEGIN', 'END')}`;
const AWS = 'AK' + 'IA' + 'Q7ZX5M2LP9DN4HRT';
const GITHUB = 'gh' + 'p_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
// 82 characters after the prefix
const GITHUB_PAT = 'github' + '_pat_' + 'Qw3Er5Ty7Ui9Op1As2Df4Gh6Jk8Lz0Xc' + 'Vb2Nm4Qw6Er8Ty0Ui1Op3As5Df7Gh9Jk1Lz3Xc5Vb7N' + 'Mn8Bv5C';
const STRIPE = 'sk' + '_live_' + 'Zq8Xw3Lm9Rt2Vb7Nc5Hd4Jf6';
const SLACK = 'xo' + 'xb-' + '1234567890-0987654321-AbCdEfGhIjKlMnOpQrStUvWx';
const GOOGLE = 'AI' + 'za' + 'SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY';
const JWT = ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIn0', 'dBjftJeZ4CVPmB92K27uhbUJU1p1rwW1gFWFOEjXk'].join('.');
const USER_INFO_SECRET = 'admin:hun!ter2';
const USER_INFO = `https://${USER_INFO_SECRET}@db.test/`;
const QUERY_SECRET = 'Tn6Yk2Wc8Bv4Mz0Rq';
const QUERY = `?token=${QUERY_SECRET}`;

interface Shape {
  /** The text as written. */
  readonly text: string;
  /** The part that must not be printed beyond its first `shown` characters. */
  readonly secret: string;
  /** The characters of the secret that may be printed (D283: 4 for a shape, none for a URL rule). */
  readonly shown: number;
}

const SHAPES: Record<string, Shape> = {
  // the body is the secret; the header is public, and its dashes can be read as the end of whatever stands before it
  'key without an END line': { text: KEY_CUT, secret: `${BODY}\n${BODY_2}`, shown: 0 },
  'key with an END line': { text: KEY_FULL, secret: `${BODY}\n${BODY_2}`, shown: 0 },
  'AWS key id': { text: AWS, secret: AWS, shown: 4 },
  'GitHub token': { text: GITHUB, secret: GITHUB, shown: 4 },
  'GitHub fine-grained token': { text: GITHUB_PAT, secret: GITHUB_PAT, shown: 4 },
  'Stripe key': { text: STRIPE, secret: STRIPE, shown: 4 },
  'Slack token': { text: SLACK, secret: SLACK, shown: 4 },
  'Google key': { text: GOOGLE, secret: GOOGLE, shown: 4 },
  JWT: { text: JWT, secret: JWT, shown: 4 },
  'URL with a password': { text: USER_INFO, secret: USER_INFO_SECRET, shown: 0 },
  'query token': { text: QUERY, secret: QUERY_SECRET, shown: 0 },
};

/** The windows of a secret, past what may be shown, as long as `WINDOW`: any of them in the output is a leak. */
const WINDOW = 6;
function leaked(output: string, { secret, shown }: Shape): string | undefined {
  for (let at = shown; at + WINDOW <= secret.length; at += 1) {
    const piece = secret.slice(at, at + WINDOW);
    if (output.includes(piece)) return piece;
  }
  return undefined;
}

/**
 * The documented limit of D283 (docs/checks.md "Not recognised"): a shape right after a character of its own alphabet is
 * not recognised, and (AWS, GitHub, Google) neither is one right before such a character. These are the alphabets, written
 * out; a secret that is not recognised is left out of the check, and the cases are pinned as printed below.
 */
const ALPHABET_BEFORE: Record<string, RegExp> = {
  'AWS key id': /[A-Z0-9]/,
  'GitHub token': /[A-Za-z0-9_]/,
  'GitHub fine-grained token': /[A-Za-z0-9_]/,
  'Stripe key': /[A-Za-z0-9_]/,
  'Slack token': /[A-Za-z0-9-]/,
  'Google key': /[A-Za-z0-9_-]/,
  JWT: /[A-Za-z0-9_-]/,
};
const ALPHABET_AFTER: Record<string, RegExp> = {
  'AWS key id': /[A-Z0-9]/,
  'GitHub token': /[A-Za-z0-9_]/,
  'GitHub fine-grained token': /[A-Za-z0-9_]/,
  'Google key': /[A-Za-z0-9_-]/,
};
/** Whether the shape is read: the character before it and the one after it are not of its alphabet. */
const isRecognised = (name: string, before: string, after: string): boolean =>
  !(ALPHABET_BEFORE[name]?.test(before) ?? false) && !(ALPHABET_AFTER[name]?.test(after) ?? false);

const SEPARATORS: ReadonlyArray<[string, string]> = [
  ['nothing', ''],
  ['a space', ' '],
  ['a new line', '\n'],
  ['an underscore', '_'],
  ['a dash', '-'],
  ['an equals sign', '='],
];

const PAIRS = Object.keys(SHAPES).flatMap((a) => Object.keys(SHAPES).map((b) => [a, b] as const));

describe('redactText on two secrets side by side', () => {
  it.each(PAIRS)('%s then %s: no more than the documented first characters of either is printed', (a, b) => {
    const first = SHAPES[a] as Shape;
    const second = SHAPES[b] as Shape;
    for (const [name, separator] of SEPARATORS) {
      const input = `${first.text}${separator}${second.text}`;
      const output = redactText(input);
      const beforeSecond = separator === '' ? (first.text.at(-1) as string) : separator;
      const afterFirst = separator === '' ? (second.text.at(0) as string) : separator;
      // the first one starts the text and the second one ends it, so only the neighbour between them can hide a shape
      const firstRead = isRecognised(a, '', afterFirst);
      const secondRead = isRecognised(b, beforeSecond, '');
      // two of one kind are the same text: a copy that is not read would put the other one's windows in the output
      expect(redactText(output), `idempotent: ${a} then ${b} after ${name}`).toBe(output);
      if (a === b && !(firstRead && secondRead)) continue;
      if (firstRead) expect(leaked(output, first), `${a} then ${b} after ${name}: ${output}`).toBeUndefined();
      if (secondRead) expect(leaked(output, second), `${a} then ${b} after ${name}: ${output}`).toBeUndefined();
    }
  });

  // docs/checks.md "Not recognised": each row is printed, and its positive control is the same secret on its own
  it.each([
    ['a GitHub token after a letter', `token${GITHUB}`, GITHUB, 'a1B2c3D4e5F6'],
    ['a GitHub token after an underscore', `x_${GITHUB}`, GITHUB, 'a1B2c3D4e5F6'],
    ['a GitHub token before an underscore', `${GITHUB}_old`, GITHUB, 'a1B2c3D4e5F6'],
    ['a JWT after a dash', `Bearer-${JWT}`, JWT, 'eyJzdWIiOiIx'],
    ['a JWT after a letter', `x${JWT}`, JWT, 'eyJzdWIiOiIx'],
    ['a Google key after a dash', `k-${GOOGLE}`, GOOGLE, 'SyD-9tSrke72'],
    ['a Google key before a dash', `${GOOGLE}-x`, GOOGLE, 'SyD-9tSrke72'],
    ['a Google key before a letter', `${GOOGLE}x`, GOOGLE, 'SyD-9tSrke72'],
    ['a Slack token after a dash', `t-${SLACK}`, SLACK, '1234567890'],
    ['an AWS key id after a digit', `9${AWS}`, AWS, 'Q7ZX5M2LP9DN'],
    ['a JWT with its dots written as \\u002e', JWT.replaceAll('.', '\\u002e'), JWT, 'eyJzdWIiOiIx'],
    ['a JWT with its dots written as &#46;', JWT.replaceAll('.', '&#46;'), JWT, 'eyJzdWIiOiIx'],
    ['a Slack token with its dashes written as \\u002d', SLACK.replaceAll('-', '\\u002d'), SLACK, '1234567890'],
    ['a GitHub token with its g written as \\u0067', GITHUB.replace('g', '\\u0067'), GITHUB, 'a1B2c3D4e5F6'],
    ['a GitHub token with its underscore written as &#95;', GITHUB.replace('_', '&#95;'), GITHUB, 'a1B2c3D4e5F6'],
  ])('prints %s', (_name, text, alone, fragment) => {
    expect(redactText(alone), `${fragment} when the secret stands alone`).not.toContain(fragment);
    expect(redactText(text)).toContain(fragment);
  });
});

describe('redactText on the cases the third review measured', () => {
  const TOKENS: Array<[string, string]> = [
    ['a GitHub token', GITHUB],
    ['a Stripe key', STRIPE],
    ['a fine-grained GitHub token', GITHUB_PAT],
    ['a JWT', JWT],
  ];

  it.each(TOKENS)('masks %s that follows a private key without an END line, tail included', (_name, token) => {
    const output = redactText(`${KEY_CUT} ${token}`);
    expect(output).toBe('----…REDACTED');
  });

  it('masks a password that follows a private key without an END line, up to the @', () => {
    const output = redactText(`${KEY_CUT} https://admin:hun!ter2@db.test/`);
    expect(output).not.toContain('ter2');
    expect(output).toBe('----…REDACTED@db.test/');
  });

  it('masks a password that follows a private key whose END line is missing, with a sentence around it', () => {
    expect(redactText(`before ${KEY_CUT} https://admin:hun!ter2@db.test/ after`)).toBe('before ----…REDACTED@db.test/ after');
  });
});
