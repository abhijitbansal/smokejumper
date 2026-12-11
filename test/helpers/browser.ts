import { chromium, type Browser, type BrowserContext } from 'playwright';
import { inject } from 'vitest';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function connectBrowser(): Promise<Browser> {
  return chromium.connect(inject('wsEndpoint'));
}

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
