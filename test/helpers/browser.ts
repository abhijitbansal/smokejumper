import { chromium, type Browser, type BrowserContext } from 'playwright';
import { inject } from 'vitest';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function connectBrowser(): Promise<Browser> {
  return chromium.connect(inject('wsEndpoint'));
}

/**
 * Every URL but one plainly on a loopback host. The browser holds a request that matches a route until this process answers, so
 * `**\/*` made every timing in a test the timing of this process: on a loaded computer an even poll reached the network in
 * bunches. A URL with a user name (`http://localhost@other.test/`) matches, and the handler reads its real host.
 * Not covered, by Playwright's design: the hops of a redirect, and WebSockets.
 */
const NOT_PLAINLY_LOOPBACK = /^(?!(?:https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)|data:|blob:))/;

export async function blockNonLoopback(context: BrowserContext): Promise<void> {
  await context.route(NOT_PLAINLY_LOOPBACK, (route) => {
    let host = '';
    try {
      host = new URL(route.request().url()).hostname;
    } catch {
      host = '';
    }
    if (LOOPBACK.has(host) || route.request().url().startsWith('data:') || route.request().url().startsWith('blob:')) {
      return route.fallback();
    }
    return route.abort('blockedbyclient');
  });
}
