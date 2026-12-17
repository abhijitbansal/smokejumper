import { chromium, type Browser, type BrowserContext } from 'playwright';
import { inject } from 'vitest';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function connectBrowser(): Promise<Browser> {
  return chromium.connect(inject('wsEndpoint'));
}

/**
 * The time limits of attaching to the shared browser over CDP: of `connectOverCDP` itself (30 s by default) and of the
 * `beforeAll` around it (10 s by default), which is longer so that the attach's own error is the one shown. Attaching
 * waits for every page of the browser to answer, the pages of other test files included, and the stall tests keep a
 * page in a loop for longer than 10 s (measured: an attach beside a 14 s loop took 13.8 s).
 */
export const ATTACH_TIMEOUT_MS = 50_000;
export const ATTACH_HOOK_MS = 60_000;

export async function blockNonLoopback(context: BrowserContext): Promise<void> {
  await context.route('**/*', (route) => {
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
