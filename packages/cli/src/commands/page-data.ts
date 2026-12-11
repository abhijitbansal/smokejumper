import { captureAriaSnapshot, guardOrigin, httpContextOptions, sendAccessTo } from '@smokejumper/core';
import type { HttpOptions } from '@smokejumper/spec';
import type { Browser } from 'playwright';

export interface Crawled {
  url: string;
  pathname: string;
  title: string;
  ariaSnapshot: string;
  links: string[];
  screenshot?: Buffer;
}

/** The start of the `error` of a page that was refused because it ended on, or was sent to, another origin. */
export const OFF_ORIGIN_ERROR = 'redirected to another origin';

export async function visit(
  browser: Browser,
  url: string,
  withScreenshot: boolean,
  http?: HttpOptions,
): Promise<Crawled | { status: number | null; error?: string }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...httpContextOptions(http) });
  try {
    // the protected preview's headers and credentials go to the visited page's origin only (D154)
    await sendAccessTo(context, http, new URL(url).origin);
    // a page that sends the visitor to another origin is never opened: the planner would draft the other site
    const guard = await guardOrigin(context, new URL(url).origin);
    const page = await context.newPage();
    const elsewhere = (origin: string) => ({ status: null, error: `${OFF_ORIGIN_ERROR} (${origin})` });
    let response;
    try {
      response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
    } catch (e) {
      const blocked = guard.takeBlocked();
      return blocked !== null ? elsewhere(blocked) : { status: null, error: (e as Error).message.split('\n')[0] as string };
    }
    const status = response?.status() ?? null;
    const type = (response?.headers()['content-type'] ?? '').toLowerCase();
    if (status === null || status >= 400 || !type.includes('html')) return { status };
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
    const links = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => (a as HTMLAnchorElement).href));
    // a script may have sent the page on while it settled; the check precedes any snapshot or screenshot
    const foreign = guard.foreignOrigin(page);
    if (foreign !== null) return elsewhere(foreign);
    const final = new URL(page.url());
    return {
      url: page.url(),
      pathname: final.pathname.length > 1 ? final.pathname.replace(/\/+$/, '') : final.pathname,
      title: await page.title(),
      // the whole text: a caller that writes it somewhere redacts first and cuts after (a cut first can split user info before its "@", D232); the planner prompts cut it themselves
      ariaSnapshot: await captureAriaSnapshot(page, Infinity),
      links,
      ...(withScreenshot ? { screenshot: await page.screenshot({ type: 'png' }) } : {}),
    };
  } finally {
    await context.close();
  }
}
