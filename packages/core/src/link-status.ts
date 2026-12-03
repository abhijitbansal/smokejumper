import type { APIRequestContext } from 'playwright';
import type { LinkStatus, LinkStatusCache } from './types';

const MAX_REDIRECTS = 5;

export function createLinkStatusCache(
  request: APIRequestContext,
  opts: { timeoutMs?: number } = {},
): LinkStatusCache {
  const timeout = opts.timeoutMs ?? 10_000;
  const inFlight = new Map<string, Promise<LinkStatus>>();

  async function probe(url: string, method: 'HEAD' | 'GET'): Promise<LinkStatus> {
    const res = await request.fetch(url, { method, maxRedirects: MAX_REDIRECTS, timeout, failOnStatusCode: false });
    const status = res.status();
    const contentType = res.headers()['content-type'];
    const finalUrl = res.url();
    await res.dispose();
    return contentType === undefined ? { status, finalUrl, method } : { status, contentType, finalUrl, method };
  }

  async function resolve(url: string): Promise<LinkStatus> {
    try {
      const head = await probe(url, 'HEAD');
      if (head.status !== null && head.status < 400) return head;
    } catch {
      // fall through to GET
    }
    try {
      return await probe(url, 'GET');
    } catch (e) {
      return { status: null, error: (e as Error).message.split('\n')[0] as string, method: 'GET' };
    }
  }

  return {
    check(url: string): Promise<LinkStatus> {
      let p = inFlight.get(url);
      if (!p) {
        p = resolve(url);
        inFlight.set(url, p);
      }
      return p;
    },
  };
}
