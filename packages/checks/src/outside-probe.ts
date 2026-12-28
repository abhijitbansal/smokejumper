// The requests of `outside-links` (D600): HEAD, a GET to be sure, redirects by hand, each hop held to the rules of the
// first, and nothing of the user's with it. `node:http` and not the browser: no cookie, sign-in or configured header
// can come along, and the connection goes to the very address that was judged.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { systemResolve, type Network } from './outside-dns';
import { bareHost, isPublicAddress, neverRequested, type RequestRules } from './outside-guard';

export const USER_AGENT = 'smokejumper';
export const MAX_ADDRESSES = 100;
const MAX_REDIRECTS = 5;
const AT_ONCE = 4;
const ADDRESS_MS = 10_000;
const STEP_MS = 60_000;
const TLS_ERROR = /^(?:ERR_TLS|ERR_SSL|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|HOSTNAME_MISMATCH|EPROTO)/;

export type NotChecked = 'refused' | 'server-error' | 'timeout' | 'tls' | 'network' | 'redirects' | 'never-requested' | 'other';
export type Verdict =
  | { state: 'alive' }
  /** `status` null: the host name does not exist. */
  | { state: 'dead'; status: number | null }
  | { state: 'not-checked'; why: NotChecked };

export interface ProbeOptions {
  rules: RequestRules;
  /** Tests alone pass their own; a user cannot reach this. */
  network?: Network;
  addressMs?: number;
  stepMs?: number;
  /** When the run must end, in ms since the epoch. */
  deadline?: number;
}

interface Answer {
  status: number;
  location?: string;
}

const skip = (why: NotChecked): Verdict => ({ state: 'not-checked', why });

/** Runs the work of one host after what already waits for that host. */
type HostQueue = <T>(host: string, work: () => Promise<T>) => Promise<T>;

function hostQueue(): HostQueue {
  const last = new Map<string, Promise<unknown>>();
  return (host, work) => {
    const next = (last.get(host) ?? Promise.resolve()).then(work);
    last.set(host, next.catch(() => undefined));
    return next;
  };
}

interface Shared {
  queue: HostQueue;
  step: AbortSignal;
}

function sharedOf(options: ProbeOptions): Shared {
  const left = options.deadline === undefined ? Infinity : options.deadline - Date.now();
  return { queue: hostQueue(), step: AbortSignal.timeout(Math.max(0, Math.min(options.stepMs ?? STEP_MS, left))) };
}

/** `work`, or a rejection when `signal` ends first: a DNS question cannot be called off. */
function within<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const ended = (): void => reject(new Error('time limit'));
    signal.addEventListener('abort', ended, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', ended));
  });
}

const pinned =
  (addresses: readonly string[]): LookupFunction =>
  (_name, options, callback) => {
    const found = addresses.map((address) => ({ address, family: isIP(address) }));
    if (options.all) callback(null, found);
    else callback(null, found[0]!.address, found[0]!.family);
  };

/** One request. Its body is never read: the connection is dropped once the status line and the headers are in. */
function send(url: URL, method: string, addresses: readonly string[], signal: AbortSignal): Promise<Answer> {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const headers = { accept: '*/*', 'user-agent': USER_AGENT };
  return new Promise((resolve, reject) => {
    const sent = request(url, { method, agent: false, signal, headers, lookup: pinned(addresses) }, (response) => {
      resolve({ status: response.statusCode ?? 0, location: response.headers.location });
      response.destroy();
    });
    sent.on('error', reject);
    sent.end();
  });
}

function fromError(e: unknown, signal: AbortSignal): Verdict {
  if (signal.aborted) return skip('timeout');
  const code = (e as NodeJS.ErrnoException).code ?? '';
  if (code === 'ENOTFOUND') return { state: 'dead', status: null };
  return skip(TLS_ERROR.test(code) ? 'tls' : 'network');
}

/** One request of one hop: the addresses of the name first, every one of which has to be allowed. */
async function ask(url: URL, method: string, options: ProbeOptions, signal: AbortSignal): Promise<Answer | Verdict> {
  if (signal.aborted) return skip('timeout');
  const host = bareHost(url);
  const resolve = options.network?.resolve ?? ((name: string) => systemResolve(name));
  try {
    const addresses = isIP(host) !== 0 ? [host] : await within(signal, resolve(host));
    if (addresses.length === 0) return skip('network');
    if (!addresses.every(options.network?.allowed ?? isPublicAddress)) return skip('never-requested');
    return await send(url, method, addresses, signal);
  } catch (e) {
    return fromError(e, signal);
  }
}

/** Follows the redirects of one method from the link to the answer at the end. */
async function follow(link: URL, method: string, options: ProbeOptions, asking: (url: URL, method: string) => Promise<Answer | Verdict>): Promise<Answer | Verdict> {
  let url = link;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (neverRequested(url, options.rules, options.network?.allowed) !== null) return skip('never-requested');
    const answer = await asking(url, method);
    if ('state' in answer || answer.status < 300 || answer.status > 399 || answer.location === undefined) return answer;
    if (!URL.canParse(answer.location, url)) return skip('other');
    url = new URL(answer.location, url);
    url.hash = '';
  }
  return skip('redirects');
}

function judged(status: number): Verdict {
  if (status >= 200 && status < 300) return { state: 'alive' };
  if (status === 404 || status === 410) return { state: 'dead', status };
  if ([401, 403, 405, 429].includes(status)) return skip('refused');
  return skip(status >= 500 && status < 600 ? 'server-error' : 'other');
}

/** What one address answers. 405, 501 and 404 to HEAD are asked again with GET: many servers get HEAD wrong. */
export async function probeAddress(link: URL, options: ProbeOptions, shared: Shared = sharedOf(options)): Promise<Verdict> {
  let limit: AbortSignal | undefined;
  // the time limit of the address starts with its first request, not while it waits for its host
  const asking = (url: URL, method: string): Promise<Answer | Verdict> =>
    shared.queue(url.hostname, () => {
      limit ??= AbortSignal.any([shared.step, AbortSignal.timeout(options.addressMs ?? ADDRESS_MS)]);
      return ask(url, method, options, limit);
    });
  let answer = await follow(link, 'HEAD', options, asking);
  if (!('state' in answer) && [404, 405, 501].includes(answer.status)) answer = await follow(link, 'GET', options, asking);
  return 'state' in answer ? answer : judged(answer.status);
}

export interface Probed {
  /** By address, in the order the addresses were given. */
  verdicts: Map<string, Verdict>;
  /** The addresses past the most that one run asks. */
  leftOut: string[];
}

function byHost(links: readonly URL[]): URL[][] {
  const hosts = new Map<string, URL[]>();
  for (const link of links) hosts.set(link.hostname, [...(hosts.get(link.hostname) ?? []), link]);
  return [...hosts.values()];
}

/** Asks the first 100 addresses, at most four at once and one a host, within the time limit of the step. */
export async function probeAll(links: readonly URL[], options: ProbeOptions): Promise<Probed> {
  const asked = links.slice(0, MAX_ADDRESSES);
  const shared = sharedOf(options);
  const hosts = byHost(asked);
  const found = new Map<URL, Verdict>();
  const worker = async (): Promise<void> => {
    for (let group = hosts.shift(); group !== undefined; group = hosts.shift()) {
      for (const link of group) found.set(link, await probeAddress(link, options, shared));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return {
    verdicts: new Map(asked.map((link) => [link.href, found.get(link)!])),
    leftOut: links.slice(MAX_ADDRESSES).map((link) => link.href),
  };
}
