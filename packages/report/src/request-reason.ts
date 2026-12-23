/**
 * What happened to one request, in plain words (D407). This is the one place that says whether a request failed: a request the
 * browser stopped (`ERR_ABORTED`) with no status of 400 or more is cancelled, not failed, as the `failed-requests` check has
 * it. The words say what the data proves (a status, a browser error); a usual cause is named as a usual cause. No input gives
 * a bare "failed": every answer has a reason, and the raw status or error is shown beside it (`requestRaw`).
 */

/** `failed` is a status of 400 or more, a browser error other than an abort, or a CORS block; `unknown` is a request with nothing recorded. */
export type RequestOutcome = 'failed' | 'cancelled' | 'pending' | 'ok' | 'unknown';

export interface RequestFacts {
  status?: number;
  failure?: string;
  resourceType?: string;
  /** how long a request that had neither finished nor failed had been open when the page check ended */
  pendingMs?: number;
  /** the browser console said that a CORS rule blocked it; such a request has no status and no error of its own */
  corsBlocked?: boolean;
  /** the request for a page that did not load: the run has a finding that says so, so an abort here is a failure */
  pageDidNotLoad?: boolean;
}

export interface RequestReason {
  outcome: RequestOutcome;
  title: string;
  reason: string;
}

type Words = readonly [title: string, sentence: string];

const ABORTED = 'ERR_ABORTED';
const FIRST_FAILING_STATUS = 400;
const FIRST_SERVER_ERROR = 500;
const FIRST_NON_STANDARD = 600;
const FIRST_REDIRECT = 300;
const MS_PER_SECOND = 1000;
/** The most characters of an unknown browser error that a sentence repeats. */
const QUOTED_MAX = 120;
/** A connection of these kinds is meant to stay open. */
const OPEN_KINDS = new Set(['eventsource', 'websocket']);

const CANCEL_CAUSES = 'This usually means that the page moved on, its own code cancelled the call, or a download started. It is not counted as a failure.';

/** The sentence follows "The server answered N: ". */
const STATUS: Readonly<Record<number, Words>> = {
  400: ['Bad request', 'it could not read or accept the request. The usual cause is a wrong address or wrong data sent by the page.'],
  401: ['Sign-in needed', 'it does not know who is asking. The usual cause is a missing or expired sign-in.'],
  403: ['Not allowed', 'it understood the request and refused to do it. The usual cause is a sign-in without the right to do this, or a rule that blocks the caller.'],
  404: ['Not found', 'there is nothing at this address. The usual causes are a wrong link, a moved or deleted file, or a record that does not exist.'],
  405: ['Method not allowed', 'this address does not accept this method (such as GET or POST). The usual cause is that the page and the server disagree about how to call it.'],
  408: ['The server stopped waiting', 'it stopped waiting for the request to arrive. The usual cause is a slow or dropped connection.'],
  409: ['Conflict', 'the request clashes with what the server already has. The usual cause is that something was already changed or already exists.'],
  410: ['Gone', 'what was at this address has been removed for good.'],
  413: ['Too large', 'what was sent is larger than the server accepts. The usual cause is a large file or body.'],
  415: ['Format not accepted', 'it does not accept the format of what was sent. The usual cause is a wrong Content-Type header.'],
  422: ['Data refused', 'it could read the request but did not accept the data in it. The usual cause is a value that does not pass a check on the server.'],
  429: ['Too many requests', 'it refused because too many requests came in a short time.'],
  500: ['Server error', 'it hit an error while it answered. The cause is on the server, and the server log usually has it.'],
  501: ['Not supported by the server', 'it does not support what was asked.'],
  502: ['Bad gateway', 'a server in front got a bad answer from the server behind it. The usual cause is that the app behind is down or restarting.'],
  503: ['Service unavailable', 'it cannot answer at the moment. The usual causes are that it is overloaded, down or being updated.'],
  504: ['Gateway timeout', 'a server in front waited too long for the server behind it. The usual cause is slow or hung work in the app.'],
};

const TIMED_OUT: Words = ['Timed out', 'No answer came in time. The usual causes are a server that is too busy or an address that cannot be reached.'];
const CUT_SHORT = 'Answer cut short';

/** A reset, an empty answer and a broken HTTP/2 stream are also how some sites turn a browser away (D454). */
const REFUSAL = 'Some sites also cut off automated browsers this way.';

/** Chromium's error codes, by their exact name. */
const ERRORS: ReadonlyMap<string, Words> = new Map<string, Words>([
  ['ERR_CONNECTION_REFUSED', ['Connection refused', 'Nothing accepted the connection at that address. The usual causes are that the server is not running or that the port is wrong.']],
  ['ERR_CONNECTION_RESET', ['Connection reset', `The connection was cut while it was in use. The usual causes are a server that stopped or restarted, or something in between that dropped it. ${REFUSAL}`]],
  ['ERR_CONNECTION_CLOSED', ['Connection closed', 'The other side closed the connection. The usual causes are a server that stopped or a proxy that dropped it.']],
  ['ERR_CONNECTION_TIMED_OUT', TIMED_OUT],
  ['ERR_TIMED_OUT', TIMED_OUT],
  ['ERR_NAME_NOT_RESOLVED', ['Server name not found', 'The browser could not find the name of the server (DNS). The usual causes are a mistyped host name or a name that does not exist.']],
  ['ERR_INTERNET_DISCONNECTED', ['No network connection', 'The computer that ran the check had no network connection.']],
  ['ERR_ADDRESS_UNREACHABLE', ['Address unreachable', 'The browser found no network path to the server. The usual causes are a wrong address or a firewall or network rule.']],
  ['ERR_EMPTY_RESPONSE', ['Empty answer', `The connection was closed without sending anything. The usual cause is a server that stopped while it handled the request. ${REFUSAL}`]],
  ['ERR_TOO_MANY_REDIRECTS', ['Too many redirects', 'The address kept sending the browser on to another address. The usual cause is a redirect loop.']],
  ['ERR_BLOCKED_BY_CLIENT', ['Blocked in the browser', 'The browser blocked it before it was sent. The usual cause is a blocking rule or extension in the browser or in the tool that ran the check.']],
  ['ERR_BLOCKED_BY_RESPONSE', ["Blocked by the answer's own rules", 'The headers of the answer told the browser not to use it on this page. The usual cause is a cross-origin rule of the other server.']],
  ['ERR_BLOCKED_BY_ORB', ['Blocked as the wrong kind of content', 'The browser blocked an answer from another site because its content did not fit what was asked for. The usual cause is an error page where an image or script was expected.']],
  ['ERR_HTTP2_PROTOCOL_ERROR', ['Protocol error', `The HTTP/2 connection broke a rule of the protocol. The usual cause is a fault in the server or in a proxy. ${REFUSAL}`]],
  ['ERR_INCOMPLETE_CHUNKED_ENCODING', [CUT_SHORT, 'The answer ended before its last part arrived. The usual cause is a server that stopped while sending.']],
  ['ERR_CONTENT_LENGTH_MISMATCH', [CUT_SHORT, 'The size of the answer did not match the size the server announced. The usual cause is a server that stopped while sending.']],
  ['ERR_FAILED', ['The browser refused or lost the request', 'The browser gives only a general error here. This is usually a cross-origin (CORS) block: the other server did not allow this page to read the answer.']],
  ['ERR_BLOCKED_BY_CSP', ['Blocked by the content policy of the page', 'The content security policy of the page does not allow this request, so the browser did not make it or did not use the answer. The usual cause is an address that is missing from the policy.']],
  ['ERR_NETWORK_CHANGED', ['The network changed', 'The network of the computer that ran the check changed while the request was on its way. The usual causes are a VPN or Wi-Fi that switched.']],
  ['ERR_QUIC_PROTOCOL_ERROR', ['Protocol error', 'The HTTP/3 (QUIC) connection broke a rule of the protocol. The usual causes are a fault in the server or a network that blocks or cuts this kind of connection.']],
]);

/** Families of error codes that have one explanation. */
const FAMILIES: ReadonlyArray<readonly [prefix: string, words: Words]> = [
  ['ERR_CERT_', ['Certificate problem', "The browser did not trust the server's certificate. The usual causes are a certificate that expired, is self-signed or is for another name."]],
  ['ERR_SSL_', ['Secure connection failed', 'The browser could not set up a secure connection (TLS). The usual cause is a server that is not set up correctly for https.']],
];

const CORS: Words = ['Blocked by a CORS rule', 'The browser blocked the answer because the other server did not allow this page to read it.'];

const hasStatus = (status: number | undefined): status is number => status !== undefined && status > 0;
const isFailingStatus = (status: number | undefined): boolean => hasStatus(status) && status >= FIRST_FAILING_STATUS;

export function requestOutcome(facts: RequestFacts): RequestOutcome {
  if (isFailingStatus(facts.status) || facts.corsBlocked === true || facts.pageDidNotLoad === true) return 'failed';
  if (facts.failure !== undefined) return facts.failure.includes(ABORTED) ? 'cancelled' : 'failed';
  if (facts.pendingMs !== undefined) return 'pending';
  return hasStatus(facts.status) ? 'ok' : 'unknown';
}

/** The status and the browser error as the data has them. */
export function requestRaw({ status, failure }: RequestFacts): string {
  const parts = [hasStatus(status) ? `status ${status}` : '', failure ?? ''].filter((part) => part !== '');
  return parts.length === 0 ? 'no status or error recorded' : parts.join(', ');
}

const quoted = (text: string): string => {
  const chars = Array.from(text);
  return chars.length <= QUOTED_MAX ? text : `${chars.slice(0, QUOTED_MAX - 1).join('')}…`;
};

function statusWords(status: number): Words {
  const known = STATUS[status];
  if (known !== undefined) return [`${known[0]} (${status})`, `The server answered ${status}: ${known[1]}`];
  if (status >= FIRST_NON_STANDARD) return [`Unusual status (${status})`, `The server answered ${status}, which is not a standard web status.`];
  const server = status >= FIRST_SERVER_ERROR;
  return [
    `${server ? 'Server error' : 'Request refused'} (${status})`,
    `The server answered ${status}. This is a code for a problem ${server ? 'on the server' : 'with the request'}.`,
  ];
}

/** The words of a browser error; an error that is not listed is shown as it is. */
function errorWords(failure: string): Words {
  const code = /ERR_[A-Z0-9_]+/.exec(failure)?.[0] ?? '';
  const known = ERRORS.get(code) ?? FAMILIES.find(([prefix]) => code.startsWith(prefix))?.[1];
  if (known !== undefined) return known;
  const said = failure === '' ? 'an error with no text' : `"${quoted(failure)}"`;
  return ['Unrecognised browser error', `The browser reported ${said} and gave no more detail.`];
}

/** A page whose own request the browser stopped: it did not load, and the run says so. */
function unloadedPageWords({ status, failure }: RequestFacts): Words {
  const answered = hasStatus(status) ? `The server answered ${status}, but the browser` : 'The browser';
  return [
    'The page did not load',
    `${answered} stopped the request for the page itself (${quoted(failure ?? ABORTED)}), so the page did not load. The usual cause is an address that answers with a file to download.`,
  ];
}

function failedWords({ status, failure, corsBlocked, pageDidNotLoad }: RequestFacts): Words {
  if (isFailingStatus(status)) {
    const [title, sentence] = statusWords(status as number);
    return [title, failure === undefined || failure === '' ? sentence : `${sentence} The browser also reported ${quoted(failure)}.`];
  }
  if (pageDidNotLoad === true && (failure ?? ABORTED).includes(ABORTED)) return unloadedPageWords({ status, failure });
  if (failure === undefined) return corsBlocked === true ? CORS : errorWords('');
  const [title, sentence] = errorWords(failure);
  // a status below 400 and an error: the answer started, then broke off
  return [title, hasStatus(status) ? `The server answered ${status} and the answer started, but it then broke off (${quoted(failure)}). ${sentence}` : sentence];
}

function cancelledWords({ status, failure }: RequestFacts): Words {
  const what = hasStatus(status)
    ? `The server answered ${status}, but the browser stopped the request before the whole answer had arrived`
    : 'The browser stopped the request before an answer arrived';
  return ['Cancelled by the browser', `${what} (${quoted(failure ?? ABORTED)}). ${CANCEL_CAUSES}`];
}

function pendingWords({ pendingMs, resourceType }: RequestFacts): Words {
  if (OPEN_KINDS.has(resourceType ?? '')) {
    return ['Still open', 'This connection was still open when the check of the page ended. A connection of this kind is meant to stay open.'];
  }
  const seconds = Math.round((pendingMs ?? 0) / MS_PER_SECOND);
  return ['Still waiting', `This request had not finished when the check of the page ended, ${seconds} s after it started.`];
}

function okWords(status: number): Words {
  if (status >= FIRST_REDIRECT) return ['Redirected', `The server answered ${status} and sent the browser to another address.`];
  return ['Answered', `The server answered ${status}.`];
}

function wordsOf(outcome: RequestOutcome, facts: RequestFacts): Words {
  switch (outcome) {
    case 'failed':
      return failedWords(facts);
    case 'cancelled':
      return cancelledWords(facts);
    case 'pending':
      return pendingWords(facts);
    case 'ok':
      return okWords(facts.status as number);
    case 'unknown':
      return ['Nothing recorded', 'The browser recorded no answer and no error for this request.'];
  }
}

export function requestReason(facts: RequestFacts): RequestReason {
  const outcome = requestOutcome(facts);
  const [title, reason] = wordsOf(outcome, facts);
  return { outcome, title, reason };
}
