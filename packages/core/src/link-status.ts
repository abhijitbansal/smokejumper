import type { APIRequestContext } from 'playwright';
import type { LinkStatus, LinkStatusCache } from './types';

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type ProbeOptions = { timeoutMs?: number; skip?: (url: URL) => boolean };

// Redirects are followed by hand so the probe never sends a request to another origin: the first Location that
// leaves the origin of the probed URL ends the probe and is reported as `finalUrl`. `opts.skip` is tested on every
// URL before it is requested, the first included; a URL it names is never sent and is reported as `finalUrl`.
// `reached` is told every URL a redirect leads on to.
async function probe(request: APIRequestContext, opts: ProbeOptions, url: string, method: 'HEAD' | 'GET', reached?: (url: string) => void): Promise<LinkStatus> {
  const timeout = opts.timeoutMs ?? 10_000;
  const origin = new URL(url).origin;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (opts.skip?.(new URL(current))) return { status: null, finalUrl: current, method, skipped: true };
    const res = await request.fetch(current, { method, maxRedirects: 0, timeout, failOnStatusCode: false });
    const status = res.status();
    const contentType = res.headers()['content-type'];
    const location = res.headers()['location'];
    const finalUrl = res.url();
    await res.dispose();
    if (!REDIRECT_STATUSES.has(status) || location === undefined) {
      return contentType === undefined ? { status, finalUrl, method } : { status, contentType, finalUrl, method };
    }
    const next = new URL(location, current);
    if (next.origin !== origin) {
      return { status, finalUrl: next.href, method, leftOrigin: true };
    }
    current = next.href; // the loop head tests `skip` on it before it is requested
    reached?.(current);
  }
  throw new Error(`too many redirects (more than ${MAX_REDIRECTS}) from ${url}`);
}

async function resolve(request: APIRequestContext, opts: ProbeOptions, url: string): Promise<LinkStatus> {
  try {
    const head = await probe(request, opts, url, 'HEAD');
    if (head.skipped) return head;
    if (head.status !== null && head.status < 400) return head;
  } catch {
    // fall through to GET
  }
  let lastUrl: string | undefined;
  try {
    return await probe(request, opts, url, 'GET', (reached) => {
      lastUrl = reached;
    });
  } catch (e) {
    const error = (e as Error).message.split('\n')[0] as string;
    return { status: null, error, method: 'GET', ...(lastUrl === undefined ? {} : { lastUrl }) };
  }
}

export function createLinkStatusCache(request: APIRequestContext, opts: ProbeOptions = {}): LinkStatusCache {
  const inFlight = new Map<string, Promise<LinkStatus>>();
  return {
    check(url: string, again = false): Promise<LinkStatus> {
      let p = again ? undefined : inFlight.get(url);
      if (!p) {
        p = resolve(request, opts, url);
        inFlight.set(url, p);
      }
      return p;
    },
  };
}
