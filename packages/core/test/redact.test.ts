import { describe, expect, it } from 'vitest';
import { fc, it as prop } from '@fast-check/vitest';
import { createHash } from 'node:crypto';
import { capText, redactAndCut, redactDeep, redactText } from '../src/index';
import { isSensitiveQueryName } from '../src/redact';

// built from parts, so no committed file holds a secret-shaped string
const AWS = 'AK' + 'IA' + 'A1B2C3D4E5F6G7H8';
const JWT = ['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.');

describe('redactText on secret shapes', () => {
  it('masks an AWS key id in text that holds none of ? @ # ;', () => {
    expect(redactText(`console: key ${AWS} leaked`)).toBe('console: key AKIA…REDACTED leaked');
  });

  it('masks a JWT under a harmless parameter name, keeping the name', () => {
    expect(redactText(`/a?data=${JWT}`)).toBe('/a?data=eyJa…REDACTED');
  });

  it('redacts a JWT under a sensitive parameter name whole', () => {
    expect(redactText(`/a?token=${JWT}`)).toBe('/a?token=REDACTED');
  });

  it('gives the same text on a second pass', () => {
    const once = redactText(`/a?data=${JWT} and ${AWS}`);
    expect(redactText(once)).toBe(once);
  });

  it('masks a shape inside a nested details object', () => {
    expect(redactDeep({ details: { list: [`x ${AWS}`] } })).toEqual({ details: { list: ['x AKIA…REDACTED'] } });
  });
});

describe('redactText on a percent-encoded secret', () => {
  const ENCODED_JWT = JWT.replaceAll('.', '%2E');
  const KEY = `-----BEGIN ${'PRIVATE'} KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw+Zx/AB==\n`;

  it.each([
    ['a harmless parameter', `http://h/p.png?payload=${ENCODED_JWT}&x=1`, 'http://h/p.png?payload=REDACTED&x=1'],
    ['a path segment', `http://h/reset/${ENCODED_JWT}/done`, 'http://h/reset/REDACTED/done'],
    ['encoded twice', `/a?d=${JWT.replaceAll('.', '%252E')}`, '/a?d=REDACTED'],
    ['after a byte that is no UTF-8', `/a?d=%FF${'%3D'}${ENCODED_JWT}`, '/a?d=REDACTED'],
    ['an AWS key id glued to an encoded character', `/a?d=x%3D${AWS}`, '/a?d=REDACTED'],
    ['a private key', `/a?d=${encodeURIComponent(KEY)}`, '/a?d=REDACTED'],
    ['a private key in a form body, spaces as +', `d=${encodeURIComponent(KEY).replaceAll('%20', '+')}`, 'd=REDACTED'],
    ['in a sentence', `GET /p/${ENCODED_JWT} failed`, 'GET /p/REDACTED failed'],
  ])('replaces the run that decodes to one: %s', (_name, text, expected) => {
    expect(redactText(text)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  });

  // a browser leaves `/`, `+` and `=` of a key raw in a URL and encodes only the spaces and line breaks
  const BEGIN = `-----BEGIN ${'PRIVATE'} KEY-----`;
  const SLASH_EARLY = `${BEGIN}\nMIIE/vQIBADANBgkqhkiG9w0BAQEFAASC\n`;
  const PLUS_EARLY = `${BEGIN}\nMIIE+vQIBADANBgkqhkiG9w0BAQEFAASC\n`;

  it.each([
    ['as encodeURI writes it', `/a?d=${encodeURI(KEY)}&x=1`, '/a?d=REDACTED&x=1'],
    ['as a URL object writes it', new URL(`http://h/a?d=${KEY}`).href, 'http://h/a?d=REDACTED'],
    ['with a / early in its body', `/a?d=${encodeURI(SLASH_EARLY)}`, '/a?d=REDACTED'],
    ['with a + early in its body', `/a?d=${encodeURI(PLUS_EARLY)}`, '/a?d=REDACTED'],
    ['in a path', `http://h/p/${encodeURI(SLASH_EARLY)}`, 'REDACTED'],
  ])('leaves nothing of a private key %s', (_name, text, expected) => {
    expect(redactText(text)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  });

  it.each([
    ['percent-encoded text with no secret', '/search?q=100%25%20sure&next=%2Fa%2Fb&ok=%E2%9C%93'],
    ['a lone percent sign', 'loaded 50% of 100%'],
    ['a shape already masked beside an encoded space', '/a?q=AKIA…REDACTED%20x'],
  ])('leaves %s as it is', (_name, text) => {
    expect(redactText(text)).toBe(text);
  });

  it('keeps the masked form of a plain shape that sits beside an encoded character', () => {
    expect(redactText(`/a?q=${AWS}%20x`)).toBe('/a?q=AKIA…REDACTED%20x');
  });

  // a token whose plain start already has its shape: masking it as written would leave the encoded rest
  const SLACK = 'xo' + 'xb-' + '1234567890';
  const STRIPE = 'sk' + '_live_' + 'a1B2'.repeat(6);

  it.each([
    ['a Slack token with encoded dashes', `/a?d=${SLACK}%2D9876543210%2DSECRETPART`, '/a?d=REDACTED'],
    ['a JWT with one encoded letter in its signature', `/a?d=${JWT.slice(0, -3)}%63${JWT.slice(-2)}`, '/a?d=REDACTED'],
    ['a Stripe key that goes on encoded', `/a?d=${STRIPE}%41TAILTAIL`, '/a?d=REDACTED'],
    ['the same in prose', `failed for ${STRIPE}%41TAILTAIL today`, 'failed for REDACTED today'],
  ])('leaves no tail of %s', (_name, text, expected) => {
    expect(redactText(text)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  });

  it('masks a private key written as it is, with an encoded character in its body, to its end', () => {
    const block = `${BEGIN}\nMIIEvQIBADANBgkqhkiG9w0B%2BQEFAASCBKcwggSj\nQmFzQmFzQmFz%2FQmFz\n`;
    expect(redactText(block)).toBe('----…REDACTED');
  });
});

// The header of a key holds spaces and a parameter value ends at one, so a rule that replaces the value of `key=` must
// not run before the key is masked: it would take the header away and leave the body with nothing to know it by
describe('redactText on a private key that stands as a parameter value', () => {
  const LINES = [`-----BEGIN ${'PRIVATE'} KEY-----`, 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'SECRETBODYSECRETBODY', `-----END ${'PRIVATE'} KEY-----`];
  const real = LINES.join('\n');

  it.each([
    ['in a console message', `POST /sign?key=${real} failed`, 'POST /sign?key=REDACTED failed'],
    ['after ; with breaks written as text', `GET /p;key=${LINES.join('\\n')} done`, 'GET /p;key=REDACTED done'],
    ['in a fragment with <br> breaks', `back to #access_token=${LINES.join('<br>')} now`, 'back to #access_token=REDACTED now'],
    ['under a harmless name, which masks it', `POST /sign?data=${real} failed`, 'POST /sign?data=----…REDACTED failed'],
  ])('leaves no body %s', (_name, text, expected) => {
    expect(redactText(text)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  });

  it('leaves no body in a cut message', () => {
    expect(redactAndCut(`POST /sign?key=${real} failed`, 200)).toBe('POST /sign?key=REDACTED failed');
  });

  prop.prop([fc.constantFrom('?', '&', '&amp;', '#', ';'), fc.constantFrom('key', 'token', 'client_secret', 'auth', 'data', 'q'), fc.constantFrom('\n', '\r\n', '\\n', '<br>')])(
    'leaves no body after any separator, name and line break',
    (separator, name, lineBreak) => {
      expect(redactText(`x${separator}${name}=${LINES.join(lineBreak)}`)).not.toContain('SECRETBODY');
    },
  );
});

describe('redactText on a form body', () => {
  it('redacts a pair after & in a text that holds no ?, @, # or ;', () => {
    expect(redactText('grant_type=x&client_secret=abcdefgh123&page=2')).toBe('grant_type=x&client_secret=REDACTED&page=2');
  });
});

describe('redactAndCut', () => {
  const SHOWN = 40;

  it('leaves a short text whole and marks a cut one', () => {
    expect([redactAndCut('short', SHOWN), redactAndCut('y'.repeat(SHOWN + 1), SHOWN)]).toEqual(['short', `${'y'.repeat(SHOWN)}...`]);
  });

  it('masks a secret across the cut before it cuts', () => {
    const out = redactAndCut(`${'x '.repeat(10)}${JWT} tail`, SHOWN);
    expect(out).toBe(`${'x '.repeat(10)}eyJa…REDACTED tail`);
  });

  // a long first value shrinks when it is masked, which slides the far end of the text into view
  it('brings no cut-off secret into view when what stands before it shrinks', () => {
    const before = `/a?token=${'k'.repeat(99_960)} `;
    const out = redactAndCut(`${before}${AWS}${'9'.repeat(10)} ${JWT}`, SHOWN);
    expect(out).toBe('/a?token=REDACTED ...');
    const split = redactAndCut(`${before}${'z '.repeat(10)}${JWT}`, SHOWN);
    expect(split.includes(JWT.slice(0, 5))).toBe(false);
  });

  // a password may hold `$` or `:`, so a cut made before the last run of token characters could fall before its `@`
  it('shows nothing of a password that the searched part would end inside', () => {
    expect(redactAndCut(`see https://svc:pa$sw0rd$${'x'.repeat(100_000)}@h.test/`, SHOWN)).toBe('see ...');
  });

  it('shows nothing of one token that is longer than what is searched', () => {
    expect(redactAndCut('k'.repeat(100_001), SHOWN)).toBe('...');
  });
});

// Playwright quotes an element in an error with its attributes cut at 500 characters and its text at 50, each with `…`
describe('redactText on a secret that a library cut with an ellipsis', () => {
  const START = 'gh' + 'p_' + 'a1B2a1B2a1B2a1B2a1B2';

  it('masks the prefix of a token cut at the start of an element preview', () => {
    expect(redactText(`strict mode violation: <code>Your key: ${START}…</code> resolved to 2 elements`)).toBe(
      'strict mode violation: <code>Your key: ghp_…REDACTED…</code> resolved to 2 elements',
    );
  });

  it('masks the prefix of a JWT cut inside its payload', () => {
    expect(redactText(`<a data-token="${JWT.slice(0, 25)}…" id="x">`)).toBe('<a data-token="eyJa…REDACTED…" id="x">');
  });

  it('masks a secret cut with three dots as well', () => {
    expect(redactText(`<input value="${START}...">`)).toBe('<input value="ghp_…REDACTED...">');
  });

  it('is idempotent and leaves the ellipsis of a mask alone', () => {
    const once = redactText(`<code>${START}…</code>`);
    expect(redactText(once)).toBe(once);
  });

  it('leaves a prefix that is not cut, and an ellipsis that follows other text, as they are', () => {
    expect(redactText('docs say a token starts with ghp_ and then a long run')).toBe('docs say a token starts with ghp_ and then a long run');
    expect(redactText('loading… please wait')).toBe('loading… please wait');
  });
});

// Playwright cuts an attribute at 500 characters, so the cut can fall anywhere in a token: the start is masked from 4
// characters after its first character to the cut, whatever the length, up to the longest length the shape has
describe('redactText on a token cut at any length (D291)', () => {
  const PAT_BODY = 'Qw3Er5Ty7Ui9Op1As2Df4Gh6Jk8Lz0Xc'.repeat(3).slice(0, 82);
  const PAT = 'github_' + 'pat_' + PAT_BODY;
  const HEADER = 'eyJ' + 'hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
  const PAYLOAD = 'eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiZW1haWwiOiJqb2huQGV4YW1wbGUuY29tIiwiaWF0IjoxNTE2MjM5MDIyfQ';
  const SIGNATURE = 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const mask = (text: string, mark: string): string => redactText(`<input value="${text}${mark}">`);

  // the reviewer measured 65 to 81 characters after the prefix as printing most of the token; 82 is the whole token
  it.each([1, 64, 65, 70, 80, 81, 82])('masks a fine-grained GitHub token cut %i characters after its prefix', (kept) => {
    const start = PAT.slice(0, 'github_pat_'.length + kept);
    expect(mask(start, '…')).toBe('<input value="gith…REDACTED…">');
    expect(mask(start, '...')).toBe('<input value="gith…REDACTED...">');
  });

  it('prints a fine-grained GitHub token with a character more than its longest length before the cut (a limit, listed under Not recognised)', () => {
    expect(mask(`${PAT}x`, '…')).toBe(`<input value="${PAT}x…">`);
  });

  it.each([40, 64, 65, 70, 100, 110])('masks a JWT cut %i characters into its payload', (kept) => {
    const start = `${HEADER}.${PAYLOAD.slice(0, kept)}`;
    expect(mask(start, '…')).toBe('<input value="eyJh…REDACTED…">');
    expect(mask(start, '...')).toBe('<input value="eyJh…REDACTED...">');
  });

  it.each([0, 1, 3, 7, 8, 43])('masks a JWT cut %i characters into its signature, whatever its payload', (kept) => {
    const start = `${HEADER}.${PAYLOAD}.${SIGNATURE.slice(0, kept)}`;
    expect(mask(start, '…')).toBe('<input value="eyJh…REDACTED…">');
    expect(mask(start, '...')).toBe('<input value="eyJh…REDACTED...">');
  });

  it('masks a JWT with a payload of 5,000 characters, which no length bound covers', () => {
    expect(mask(`${HEADER}.eyJ${'a1B2'.repeat(1250)}`, '…')).toBe('<input value="eyJh…REDACTED…">');
  });

  it.each([
    ['a GitHub token', 'gh' + 'p_', 255, 256, 'ghp_'],
    ['an AWS key id', 'AK' + 'IA', 64, 65, 'AKIA'],
    ['a temporary AWS key id', 'AS' + 'IA', 64, 65, 'ASIA'],
    ['a Google key', 'AI' + 'za', 64, 65, 'AIza'],
  ])('masks %s cut at its longest length and prints it one character longer', (_name, prefix, longest, over, shown) => {
    expect(mask(prefix + 'a1B2'.repeat(70).slice(0, longest), '…')).toBe(`<input value="${shown}…REDACTED…">`);
    const printed = `<input value="${prefix + 'a1B2'.repeat(70).slice(0, over)}…">`;
    expect(redactText(printed)).toBe(printed);
  });

  it('still masks a token that has a prefix of its own kind earlier in the same run', () => {
    expect(mask('gh' + 'p_gh' + 'p_a1B2a1B2', '…')).toBe('<input value="ghp_…REDACTED…">');
  });

  it('leaves a word that holds no known prefix, however long, before a cut', () => {
    const word = `<p>${'a1B2'.repeat(300)}…</p>`;
    expect(redactText(word)).toBe(word);
  });

  it('is idempotent on a token cut at any length', () => {
    const once = mask(PAT.slice(0, 70), '…');
    expect(redactText(once)).toBe(once);
  });
});

describe('capText', () => {
  const SHOWN = 40;

  it('leaves a text within the limit whole', () => {
    expect(capText('y'.repeat(SHOWN), SHOWN)).toBe('y'.repeat(SHOWN));
  });

  it('cuts a longer text and says how many characters it left out, with a hash of the whole', () => {
    expect(capText('y'.repeat(SHOWN + 7), SHOWN)).toBe(`${'y'.repeat(SHOWN)}…[+7 characters #${createHash('sha256').update('y'.repeat(SHOWN + 7)).digest('hex').slice(0, 8)}]`);
  });

  it('masks a JWT that the cut would split, and shows what is left of the room', () => {
    const out = capText(`${'x '.repeat(10)}${JWT} tail`, SHOWN);
    expect(out).toBe(`${'x '.repeat(10)}eyJa…REDACTED tail`);
  });

  it('masks a token that the cut would split before its shape is whole', () => {
    const token = 'gh' + 'p_' + 'a1B2'.repeat(9);
    const out = capText(`${'x'.repeat(20)} ${token}`, SHOWN);
    expect(out).toBe(`${'x'.repeat(20)} ghp_…REDACTED`);
  });

  it('masks a secret in a text that stays over the limit once it is masked, and cuts only what is masked', () => {
    const out = capText(`${'x '.repeat(30)}${JWT}`, SHOWN);
    expect(out.startsWith(`${'x '.repeat(20)}…[+`)).toBe(true);
    expect(out).not.toContain('eyJ');
  });

  // the cut can leave a known prefix right before the `…` of the note, which a later redactText reads as a cut secret
  it('gives a text that a second redactText leaves as it is, whatever the limit', () => {
    const texts = ['xxxxx ' + 'gh' + 'p_…', '<a data-t="' + JWT.slice(0, 20) + '…" id="x">', 'k=' + 'AK' + 'IA' + 'A1B2C3D4E5F6G7H8 and more'];
    const changed = texts.flatMap((text) => Array.from({ length: text.length }, (_, i) => i + 1).filter((max) => redactText(capText(text, max)) !== capText(text, max)).map((max) => `${text} at ${max}`));
    expect(changed).toEqual([]);
  });

  it('cuts before a mask that the cut would split, so that no known prefix is left before the note', () => {
    expect(capText('xxxxx ' + 'gh' + 'p_…', 10)).toMatch(/^xxxxx …\[\+14 characters #[0-9a-f]{8}\]$/);
  });

  it('masks a known prefix that the cut leaves in plain text, with the note after it', () => {
    expect(capText('gh' + 'p_abc', 4)).toMatch(/^ghp_…REDACTED…\[\+3 characters #[0-9a-f]{8}\]$/);
  });

  // `/a?token=REDACTED&b=vvv…` is 70 characters once masked: the first 20 are `/a?token=REDACTED&b=`. A cut inside or right after
  // the mask puts `…[+N` next to the value of `token`, and a second pass would read it as the rest of that value
  it.each([9, 10, 13, 16, 17, 18])('keeps the note whole when the cut of a masked query value falls at %i', (max) => {
    const out = capText(`/a?token=${'T'.repeat(50)}&b=${'v'.repeat(50)}`, max);
    const note = /…\[\+(\d+) characters #[0-9a-f]{8}\]$/.exec(out);
    expect(note).not.toBeNull();
    const shown = out.slice(0, note?.index);
    expect(shown.length + Number(note?.[1])).toBe(70);
    expect(`/a?token=REDACTED&b=${'v'.repeat(50)}`.startsWith(shown)).toBe(true);
    expect(redactText(out)).toBe(out);
  });
});

describe('redactAndCut', () => {
  it('gives a text that a second redactText leaves as it is, whatever the limit', () => {
    const texts = ['zz ' + 'gh' + 'p_…...', 'zz ' + 'gh' + 'p_a1B2a1B2a1B2a1B2a1B2 end'];
    const changed = texts.flatMap((text) => Array.from({ length: text.length }, (_, i) => i + 1).filter((shown) => redactText(redactAndCut(text, shown)) !== redactAndCut(text, shown)).map((shown) => `${text} at ${shown}`));
    expect(changed).toEqual([]);
  });
});

describe('isSensitiveQueryName', () => {
  it.each(['api_key', 'access_token', 'X-Amz-Signature', '%74oken'])('is true for %s', (name) => {
    expect(isSensitiveQueryName(name)).toBe(true);
  });

  it.each(['page', 'q'])('is false for %s', (name) => {
    expect(isSensitiveQueryName(name)).toBe(false);
  });
});

describe('redactText', () => {
  it.each([
    ['token', 'http://h/a?token=abc123', 'http://h/a?token=REDACTED'],
    ['access_token', 'http://h/a?access_token=abc123', 'http://h/a?access_token=REDACTED'],
    ['key', 'http://h/a?key=abc123', 'http://h/a?key=REDACTED'],
    ['apiKey in any case', 'http://h/a?ApiKey=abc123', 'http://h/a?ApiKey=REDACTED'],
    ['secret', 'http://h/a?client_secret=abc123', 'http://h/a?client_secret=REDACTED'],
    ['password', 'http://h/a?password=abc123', 'http://h/a?password=REDACTED'],
    ['auth', 'http://h/a?auth=abc123', 'http://h/a?auth=REDACTED'],
    ['sig', 'http://h/a?sig=abc123', 'http://h/a?sig=REDACTED'],
    ['signature (an S3 URL)', 'https://b.s3.amazonaws.com/o?X-Amz-Signature=abc123&X-Amz-Expires=60', 'https://b.s3.amazonaws.com/o?X-Amz-Signature=REDACTED&X-Amz-Expires=60'],
    ['code', 'http://h/cb?code=abc123&state=xyz', 'http://h/cb?code=REDACTED&state=xyz'],
    ['a percent-encoded name', 'http://h/a?access%5Ftoken=abc123', 'http://h/a?access%5Ftoken=REDACTED'],
    ['a bare path', 'GET /api/export?access_token=abc123 returned 500', 'GET /api/export?access_token=REDACTED returned 500'],
    ['a value with = padding', 'http://h/a?token=YWJj==&x=1', 'http://h/a?token=REDACTED&x=1'],
    ['the second parameter', 'http://h/a?tab=2&token=abc123#top', 'http://h/a?tab=2&token=REDACTED#top'],
    ['an HTML attribute with &amp;', '<a href="/a?x=1&amp;token=abc123&amp;y=2">', '<a href="/a?x=1&amp;token=REDACTED&amp;y=2">'],
    ['an empty value', 'http://h/a?token=&x=1', 'http://h/a?token=REDACTED&x=1'],
    ['an OAuth implicit-flow fragment', 'http://h/cb#access_token=eyJabc.def&state=xyz', 'http://h/cb#access_token=REDACTED&state=xyz'],
    ['an id_token fragment', 'http://h/cb#id_token=abc', 'http://h/cb#id_token=REDACTED'],
    ['a fragment in bare text', 'redirected to /cb#access_token=abc123 and stopped', 'redirected to /cb#access_token=REDACTED and stopped'],
    ['a fragment after a query', 'http://h/a?tab=2#access_token=abc', 'http://h/a?tab=2#access_token=REDACTED'],
    ['a path parameter', 'http://h/a;jsessionid=ABC123', 'http://h/a;jsessionid=REDACTED'],
    ['a path parameter before a query (the value rule takes the query too)', 'http://h/a;jsessionid=ABC123?x=1', 'http://h/a;jsessionid=REDACTED'],
    ['a value with a closing bracket inside', 'http://h/a?token=ab)cd&x=1', 'http://h/a?token=REDACTED&x=1'],
    ['a value with a square bracket inside', 'http://h/a?token=ab]cd&x=1', 'http://h/a?token=REDACTED&x=1'],
    ['a value with a quote inside', "http://h/a?token=ab'cd&x=1", 'http://h/a?token=REDACTED&x=1'],
    ['a closing bracket around a URL', '(see /a?token=abc)', '(see /a?token=REDACTED)'],
    ['a quoted URL in a list', "['/a?token=abc']", "['/a?token=REDACTED']"],
    ['a double-quoted URL', '"/a?token=abc"', '"/a?token=REDACTED"'],
    ['a bracketed URL in prose', 'see [http://h/a?key=abc]', 'see [http://h/a?key=REDACTED]'],
    ['a bracket then a comma and a space', 'was (/a?token=abc), then stopped', 'was (/a?token=REDACTED), then stopped'],
    ['a secret inside a percent-encoded value', 'http://h/login?next=%2Fa%3Ftoken%3Dabc&x=1', 'http://h/login?next=REDACTED&x=1'],
    ['a fragment secret inside a percent-encoded value', 'http://h/login?next=%2Fcb%23access_token%3Dabc', 'http://h/login?next=REDACTED'],
    ['a secret inside a double-encoded value', 'http://h/login?next=%252Fa%253Ftoken%253Dabc', 'http://h/login?next=REDACTED'],
    ['a secret inside a triple-encoded value', 'http://h/login?next=%25252Fa%25253Ftoken%25253Dabc&x=1', 'http://h/login?next=REDACTED&x=1'],
    ['a bracket name (Rails, PHP)', 'http://h/a?user[password]=secret&x=1', 'http://h/a?user[password]=REDACTED&x=1'],
    ['a bracket name holding a token', 'http://h/a?session[token]=abc', 'http://h/a?session[token]=REDACTED'],
    ['a bracket name after &amp;', '<a href="/a?x=1&amp;user[password]=s&amp;y=2">', '<a href="/a?x=1&amp;user[password]=REDACTED&amp;y=2">'],
    ['a bracket name with an index', 'http://h/a?items[0]=x&token=abc', 'http://h/a?items[0]=x&token=REDACTED'],
    ['a quoted URL followed by a brace', "fetch('/a?token=abc')}", "fetch('/a?token=REDACTED')}"],
    ['a bracketed URL followed by a link target', 'see [http://h/a?key=abc](link)', 'see [http://h/a?key=REDACTED](link)'],
    ['a bracket name with an unclosed suffix', 'http://h/a?token[=abc', 'http://h/a?token[=REDACTED'],
    ['a bracket name with an unclosed suffix after a word', 'http://h/a?session[id=abc&x=1', 'http://h/a?session[id=REDACTED&x=1'],
    ['a closing bracket kept before &, a documented one-character leak (D178)', 'http://h/a?token=abc)&b=2', 'http://h/a?token=REDACTED)&b=2'],
    ['a trailing closing bracket kept before whitespace, a documented one-character leak (D178)', 'GET /a?token=ab) failed', 'GET /a?token=REDACTED) failed'],
  ])('redacts the value of a sensitive parameter: %s', (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it.each([
    ['user and password', 'https://ci:s3cret@preview.example.com/a', 'https://REDACTED@preview.example.com/a'],
    ['a user only', 'http://token123@host.test:3000/', 'http://REDACTED@host.test:3000/'],
    ['after a dotted prefix', 'see 1.https://ci:s3cret@h/a', 'see 1.https://REDACTED@h/a'],
    ['inside a sentence', 'Run against https://ci:s3cret@preview.example.com. Done', 'Run against https://REDACTED@preview.example.com. Done'],
    ['a password holding an at sign (the user info runs to the last @ of the authority)', 'https://ci:p@ss@host/x', 'https://REDACTED@host/x'],
    ['a password holding two at signs', 'https://ci:p@s@s@host.test:3000/x?a=1', 'https://REDACTED@host.test:3000/x?a=1'],
    ['a password with an at sign, then an e-mail address after a space', 'at https://ci:p@ss@host and me@example.com', 'at https://REDACTED@host and me@example.com'],
    ['a password with an at sign before a query', 'https://ci:p@ss@host?x=a@b', 'https://REDACTED@host?x=a@b'],
    // a password written raw, as people write it in a .env: the first `/`, `?` or `#` of it is not the end of the authority
    ['a password holding a slash', 'https://ci:pa/ss@host/x', 'https://REDACTED@host/x'],
    ['a password holding a question mark', 'https://ci:pa?ss@host/x', 'https://REDACTED@host/x'],
    ['a password holding a hash sign', 'https://ci:pa#ss@host/x', 'https://REDACTED@host/x'],
    ['a password holding all three', 'https://ci:a/b?c#d@host/x', 'https://REDACTED@host/x'],
    ['a password holding a slash, a host with a port and a query', 'https://ci:p/w@host.test:3000/x?a=1', 'https://REDACTED@host.test:3000/x?a=1'],
    ['a password holding a slash, inside a sentence', 'Run against https://ci:p/w@preview.example.com. Done', 'Run against https://REDACTED@preview.example.com. Done'],
    ['a password holding a slash, a host with an underscore and a port', 'postgres://u:pa/ss@my_db:5432/x', 'postgres://REDACTED@my_db:5432/x'],
    ['a password holding a slash, an IPv6 host with a port', 'https://ci:pa/ss@[::1]:3000/x', 'https://REDACTED@[::1]:3000/x'],
    ['a password holding an at sign and a slash: only the part up to the slash, a documented limit (D302)', 'https://ci:p@s/w@host/x', 'https://REDACTED@s/w@host/x'],
    ['a password holding a slash, in a quoted attribute', '<a href="https://ci:p/w@host/x">go</a>', '<a href="https://REDACTED@host/x">go</a>'],
    ['a password holding a slash, in a value that is percent-encoded', 'http://h/login?next=https%3A%2F%2Fci%3Apa%2Fss%40host%2Fx', 'http://h/login?next=REDACTED'],
    // an at sign after the first slash: the whole of it goes, up to the last at sign that has a host after it (P25 review F5)
    ['a password holding an at sign after its slash, and a bang', 'https://ci:pa/ss@w0rd!@host.test/x', 'https://REDACTED@host.test/x'],
    ['a password holding an at sign after its slash, and a dot', 'https://ci:p/a@b.c@host.test/x', 'https://REDACTED@host.test/x'],
    ['a password holding an at sign after two slashes', 'https://ci:pa/ss@w0rd/x@host.test/x', 'https://REDACTED@host.test/x'],
    ['a password holding an at sign after its slash, and a colon', 'https://ci:pa/ss@w:x@host.test/x', 'https://REDACTED@host.test/x'],
    ['a host that starts with an underscore', 'https://ci:pa/ss@_host/x', 'https://REDACTED@_host/x'],
    ['a host followed by a percent-encoded slash', 'https://ci:pa/ss@host%2Fx', 'https://REDACTED@host%2Fx'],
    ['a host followed by a closing bracket', 'see (https://ci:p/w@host.test) and more', 'see (https://REDACTED@host.test) and more'],
    ['a host followed by a comma', 'https://ci:p/w@host.test, then', 'https://REDACTED@host.test, then'],
    ['a password holding a slash, next to a URL after a comma: the window runs on (a documented over-redaction)', 'http://a:b/x,http://c@d.test', 'http://REDACTED@d.test'],
    ['a port made of digits and a letter, taken for a password (a documented over-redaction)', 'http://h:80x/@a', 'http://REDACTED@a'],
  ])('redacts user info: %s',(_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  // `capText` and `redactAndCut` need one more pass to change nothing
  it.each([
    'https://ci:pa/ss@w0rd!@host.test/x',
    'https://ci:p/a@b.c@host.test/x',
    'https://ci:pa/ss@w0rd/x@host.test/x',
    'https://ci:pa/ss@w:x@host.test/x',
  ])('leaves what it wrote for %s as it is when it runs again', (input) => {
    const once = redactText(input);

    expect(redactText(once)).toBe(once);
  });

  // a user info that holds `/`, `?` or `#` must not be taken from text that only has a port or a path before its `@`
  it.each([
    ['a port, then an at sign in the path', 'http://localhost:3100/@scope/pkg'],
    ['a port, a path and an at sign in a later segment', 'https://host.test:8443/a/b@c.test/x'],
    ['a port and an at sign in the query', 'https://host.test:3000?next=a@b.test'],
    ['a port and an at sign in the fragment', 'https://host.test:3000#a@b.test'],
    ['a 5-digit port, then an at sign in the path', 'https://host.test:65535/a@b.test'],
    ['an IPv6 host with a port, then an at sign in the path', 'http://[::1]:3000/@me'],
    ['a colon and an at sign in the path', 'https://host.test/a:b/c@d.test'],
    ['a colon and an at sign in the query', 'https://host.test/a?next=x:y/z@w.test'],
    ['an e-mail address after a URL with a port', 'see https://host.test:3000/ and write to me@example.com'],
    ['an e-mail address after a URL with a path and a colon', 'see https://host.test/a:b and write to me@example.com'],
    // P25 review F7: ordinary text that has a colon before its first slash
    ['a MongoDB host list and an at sign in the query', 'mongodb://h1:27017,h2:27017/db?x=a@b.c'],
    ['a Windows file URL with a versioned folder', 'file://C:/dir/pkg@1.2.3'],
    ['a Windows file URL with a longer path', 'file://C:/Users/me/pkg@1.2.3/x'],
    ['a HOST:PORT placeholder', 'http://HOST:PORT/@scope/pkg'],
    ['a $PORT placeholder', 'https://registry:$PORT/@scope/pkg'],
    ['a ${PORT} placeholder', 'https://registry:${PORT}/@scope/pkg'],
    ['a {host}:{port} placeholder', 'https://{host}:{port}/a@b.test'],
    ['an empty port', 'https://example.com:/@x'],
    ['an IPv6 address with no brackets', 'http://fe80::1/x@y.test'],
    ['an IPv6 address with no brackets and a longer start', 'http://2001:db8::1/x@y.test'],
  ])('keeps a URL with no user info: %s', (_name, input) => {
    expect(redactText(input)).toBe(input);
  });

  it.each([
    ['an ordinary URL', 'http://localhost:3100/a?tab=2&page=3#top'],
    ['an e-mail address', 'write to me@example.com'],
    ['a path with an at sign', 'http://h/@scope/pkg'],
    ['an at sign in the path, no user info', 'https://host/a@b'],
    ['an at sign in the query, no user info', 'https://host?x=a@b'],
    ['an at sign in the fragment, no user info', 'https://host#a@b'],
    ['a query-looking sentence', 'did you mean a?b=c'],
    ['text with nothing in it', 'Page did not load'],
    ['an empty string', ''],
    ['a bare fragment', 'see #top'],
    ['a fragment link in markup', '<a href="#section">x</a>'],
    ['a hash sign in prose', 'issue #12 key=1'],
    ['a CSS selector in an a11y message', '#login[data-token="x"]'],
    ['an image data URI', '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAsigAA=">'],
    ['an image data URI beside a query (the guard on ? does not hide it)', '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAsigAA="> from /a?tab=2'],
    ['a text data URI', 'data:text/plain;base64,a2V5PXRva2Vu'],
    ['a header with a semicolon', 'Content-Type: text/html; charset=utf-8'],
    ['an encoded URL without a secret', 'http://h/login?next=%2Fcart%3Ftab%3D2'],
    ['an encoded path', 'http://h/login?next=%2Fcart'],
    ['an undecodable value', 'http://h/a?q=100%'],
    ['a harmless bracket name', 'http://h/a?filter[status]=open&page[0]=1'],
  ])('leaves %s as it is', (_name, input) => {
    expect(redactText(input)).toBe(input);
  });

  it.each([
    'http://h/cb#access_token=eyJabc.def&state=xyz',
    'http://h/a;jsessionid=ABC123?x=1',
    '(see /a?token=abc)',
    'http://h/login?next=%2Fa%3Ftoken%3Dabc&x=1',
    'http://h/a?token=ab)cd&x=1',
    'http://h/login?next=%252Fa%253Ftoken%253Dabc',
    'http://h/a?user[password]=secret&x=1',
  ])('a second pass over %s changes nothing', (input) => {
    const once = redactText(input);
    expect(once).not.toBe(input);
    expect(redactText(once)).toBe(once);
  });

  prop.prop([fc.stringMatching(/^[A-Za-z0-9._~-]{1,40}$/), fc.constantFrom('token', 'access_token', 'key', 'secret', 'password', 'sig', 'code', 'auth')])(
    'a secret value never survives in a sensitive parameter, and a second pass changes nothing',
    (secret, name) => {
      const text = `GET /api/x?a=1&${name}=${secret}&b=2 failed`;
      const once = redactText(text);
      expect(once).toBe(`GET /api/x?a=1&${name}=REDACTED&b=2 failed`);
      expect(redactText(once)).toBe(once);
    },
  );

  // a closing bracket or quote at the very end of a secret is told apart from one around the URL only by what follows, so the
  // secret starts and ends with a plain character and keeps the odd ones inside
  const SECRET_WITH_DELIMITERS = /^[A-Za-z0-9_~-](?:[A-Za-z0-9._~)'\]-]{0,30}[A-Za-z0-9_~-])?$/;
  const NAMES = ['token', 'access_token', 'key', 'secret', 'password', 'sig', 'code', 'auth'] as const;

  prop.prop([fc.stringMatching(SECRET_WITH_DELIMITERS), fc.constantFrom(...NAMES)])(
    'a secret holding ) ] \' or . never survives in a query parameter, and a second pass changes nothing',
    (secret, name) => {
      const text = `GET /api/x?a=1&${name}=${secret}&b=2 failed`;
      const once = redactText(text);
      expect(once).toBe(`GET /api/x?a=1&${name}=REDACTED&b=2 failed`);
      expect(redactText(once)).toBe(once);
    },
  );

  prop.prop([fc.stringMatching(SECRET_WITH_DELIMITERS), fc.constantFrom(...NAMES)])(
    'a secret after # never survives, and a second pass changes nothing',
    (secret, name) => {
      const text = `redirected to /cb#${name}=${secret}&state=2 and stopped`;
      const once = redactText(text);
      expect(once).toBe(`redirected to /cb#${name}=REDACTED&state=2 and stopped`);
      expect(redactText(once)).toBe(once);
    },
  );
});

// The text is page-controlled (console messages, request URLs, a11y HTML), so no input may crash it or make it slow.
describe('redactText on long hostile input', () => {
  const LONG = 100_000;

  it('returns a 100 KB chain of ?a= pairs as it is', () => {
    const chain = '?a='.repeat(Math.ceil(LONG / 3));
    expect(redactText(chain)).toBe(chain);
  });

  it('returns a 100 KB chain of encoded ?a= pairs as it is', () => {
    const chain = 'x?a=' + '%3Fa%3D'.repeat(Math.ceil(LONG / 7));
    expect(redactText(chain)).toBe(chain);
  });

  it('still redacts a secret before a 100 KB chain', () => {
    const chain = '?a='.repeat(Math.ceil(LONG / 3));
    expect(redactText(`x?token=abc&${chain}`)).toBe(`x?token=REDACTED&${chain}`);
  });

  it('still redacts a secret at the end of a 100 KB chain, by replacing the value of the first pair', () => {
    expect(redactText(`${'?a='.repeat(Math.ceil(LONG / 3))}?token=abc`)).toBe('?a=REDACTED');
  });

  it('finishes a 200k run of ) after a secret in linear time', () => {
    const start = performance.now();
    const out = redactText(`?token=a${')'.repeat(200_000)}x`);
    expect(out).toBe('?token=REDACTED');
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("finishes a 200k run of ' after a harmless parameter in linear time", () => {
    const start = performance.now();
    const input = `?q=${"'".repeat(200_000)}x`;
    expect(redactText(input)).toBe(input);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  // a scheme-shaped run (letters then `.`, `+` or `-`) that never reaches `://` must not be rescanned from every letter
  it.each([
    ['#', 'a.'],
    [';', 'a.'],
    ['#', 'a+'],
    ['?', 'a-'],
    ['@', 'a.'],
  ])('finishes a 200k run of %s followed by %s without a scheme in linear time', (lead, unit) => {
    const input = `${lead}${unit.repeat(100_000)}`;
    const start = performance.now();
    expect(redactText(input)).toBe(input);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  // A password that holds a slash is searched for from every `://` that has a colon before its first `/`, and each search
  // may read up to 256 characters. The `@%` at the end lets the text pass the check for `? & @ # ;` (without one, the
  // regex never runs) and has no host after it, so nothing matches and every search reads its whole window. With no limit
  // on the window each search would read to the end of the 800,000 characters (proved by mutation: the limit `{0,256}`
  // replaced by `*`, see the fix report).
  it('finishes 100,000 URLs with a colon and a slash, in one run with no space, in linear time', () => {
    const input = `${'x://a:b/'.repeat(100_000)}@%`;
    const start = performance.now();
    expect(redactText(input)).toBe(input);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  // every search has about 120 at signs to try, each with a host after it that does not end an authority
  it('finishes 20,000 URLs whose window holds 120 at signs, in linear time', () => {
    // the `!` keeps the last host from ending the text
    const input = `${`x://a:b/${'@a'.repeat(120)}`.repeat(20_000)}!`;
    const start = performance.now();
    const out = redactText(input);
    // compared as a boolean: a failure would print 5 MB
    expect(out === input).toBe(true);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('finishes 5,000 URLs whose password holds a slash in linear time, and hides each', () => {
    const start = performance.now();
    const out = redactText('https://a:b/c@d.test '.repeat(5_000));
    expect(out).toBe('https://REDACTED@d.test '.repeat(5_000));
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('leaves what it wrote for a password that holds a slash as it is when it runs again', () => {
    const once = redactText('https://ci:a/b?c#d@host/x');

    expect(redactText(once)).toBe(once);
  });

  it('still redacts user info after a long scheme-shaped run', () => {
    const run = 'a.'.repeat(50_000);
    expect(redactText(`#${run}https://u:p@h/`)).toBe(`#${run}https://REDACTED@h/`);
  });

  it.each([
    ['%', '%'],
    ['%41', '%41'],
    ['%25 in one run', '%25'],
    ['short encoded runs', '%41 '],
  ])('finishes a long text of %s in linear time', (_name, unit) => {
    const input = unit.repeat(100_000);
    const start = performance.now();
    expect(redactText(input)).toBe(input);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('finishes a 200k run of [ after a separator in linear time', () => {
    const start = performance.now();
    const input = `?a${'['.repeat(200_000)}`;
    expect(redactText(input)).toBe(input);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('redactDeep', () => {
  it('redacts every string of an object, array and nested object, keeps keys, numbers and booleans, and does not mutate the input', () => {
    const input = { url: 'http://h/a?token=x', list: ['http://u:p@h/', 3, true, null], nested: { message: 'GET /b?key=y', n: 1 } };
    const copy = structuredClone(input);
    expect(redactDeep(input)).toEqual({
      url: 'http://h/a?token=REDACTED',
      list: ['http://REDACTED@h/', 3, true, null],
      nested: { message: 'GET /b?key=REDACTED', n: 1 },
    });
    expect(input).toEqual(copy);
  });
});
