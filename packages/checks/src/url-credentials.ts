/**
 * What in a URL counts as a credential for `secret-in-url` (D286). This decides a `high` finding, so it matches whole
 * names and whole words. The redactor of `core` keeps its wider substring list: over-redacting costs nothing, a false
 * finding does.
 */

/** A whole name, written with no separators, that means a credential. */
const CREDENTIAL_NAMES = new Set(
  ['key', 'apikey', 'xapikey', 'appkey', 'authkey', 'accesskey', 'secretkey', 'privatekey', 'subscriptionkey', 'auth', 'authorization', 'authcode', 'authorizationcode', 'accesscode', 'codeverifier']
    .concat(['sig', 'hmac', 'otp', 'session', 'sessionid', 'sessid', 'jsessionid', 'phpsessid'])
    .concat(['accesstoken', 'authtoken', 'idtoken', 'refreshtoken', 'sessiontoken', 'apitoken', 'clientsecret', 'apisecret']),
);
/** A word that means a credential wherever it stands in a name (`client_secret`, `userPassword`). */
const CREDENTIAL_WORDS = new Set(['token', 'secret', 'password', 'passwd', 'pwd', 'passcode', 'jwt', 'bearer', 'credential', 'credentials', 'apikey', 'signature']);
/** Names that hold such a word and carry a cursor or a de-duplication id. */
const NOT_CREDENTIALS = new Set(['pagetoken', 'nextpagetoken', 'nexttoken', 'continuationtoken', 'synctoken', 'paginationtoken', 'cursortoken', 'idempotencykey']);
// between words: a separator, `aB`, or the last capital of a run that starts a word (`APIKey`)
const WORD_BREAK = /[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/;

const joined = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export function isCredentialName(name: string): boolean {
  const whole = joined(name);
  if (NOT_CREDENTIALS.has(whole)) return false;
  return CREDENTIAL_NAMES.has(whole) || name.split(WORD_BREAK).some((word) => CREDENTIAL_WORDS.has(word.toLowerCase()));
}

/** Hosts that Google's own scripts and embeds send a browser key to: Maps, YouTube, reCAPTCHA, Firebase. */
export const isGoogleHost = (url: URL): boolean =>
  /(?:^|\.)(?:googleapis\.com|google\.com|gstatic\.com|youtube\.com|youtube-nocookie\.com|recaptcha\.net|firebaseapp\.com|firebaseio\.com)$/.test(url.hostname);

const isMapboxHost = (url: URL): boolean => /(?:^|\.)mapbox\.com$/.test(url.hostname);

/**
 * A key that its vendor means to be seen: a publishable Stripe key or a PostHog project key anywhere, a Mapbox public
 * token on the way to Mapbox, a browser key on the way to Google. Each is matched as a whole value.
 */
export const isPublicValue = (url: URL, value: string): boolean =>
  /^(?:pk_(?:live|test)|phc)_[A-Za-z0-9]+$/.test(value) || (isMapboxHost(url) && value.startsWith('pk.eyJ')) || (isGoogleHost(url) && value.startsWith('AIza'));

// each group is what one kind of presigned URL always carries, the signature first
const SIGNED_URL_MARKS = [['x-amz-signature'], ['x-goog-signature'], ['signature', 'key-pair-id'], ['signature', 'awsaccesskeyid'], ['sig', 'sv']] as const;
const SIGNING_PARAM = /^(?:x-(?:amz|goog)-.*|signature|key-pair-id|awsaccesskeyid|policy|sig|sv)$/i;
/** Shorter than any real signature: `?x-amz-signature=1` signs nothing. */
const MIN_SIGNATURE_CHARS = 16;

/** Whether `name` is part of the signature of a presigned URL, which is made to be handed out. */
export function signingParamsOf(url: URL): (name: string) => boolean {
  const values = new Map(Array.from(url.searchParams, ([name, value]) => [name.toLowerCase(), value]));
  const presigned = SIGNED_URL_MARKS.some(
    ([signature, ...rest]) => (values.get(signature)?.length ?? 0) >= MIN_SIGNATURE_CHARS && rest.every((mark) => values.has(mark)),
  );
  return (name) => presigned && SIGNING_PARAM.test(name);
}

// 16 or more letters and digits with at least one of each, and no separator: an id of hyphenated words stays
const OPAQUE_RUN = /(?<![A-Za-z0-9])(?=[A-Za-z]*[0-9])(?=[0-9]*[A-Za-z])[A-Za-z0-9]{16,}/g;

/**
 * A path as it may be shown: a webhook or bot path holds its secret with no known shape and no name, so long mixed runs
 * go, and so does a whole long segment with a `:` in it (`bot123456:AAH…`).
 */
export function shortenOpaque(path: string): string {
  return path
    .split('/')
    .map((segment) => (segment.length >= 20 && /:|%3a/i.test(segment) ? 'REDACTED' : segment.replace(OPAQUE_RUN, 'REDACTED')))
    .join('/');
}
