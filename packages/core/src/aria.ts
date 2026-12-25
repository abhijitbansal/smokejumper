import type { Page } from 'playwright';
import { pause } from './pause';

/** How long the page has to say that it has no body; one that is too busy to say is read as a page that has one. */
const NO_BODY_MS = 2000;

/** Whether the document is no HTML page and so has no `body`, such as a drawing opened by itself. */
async function hasNoBody(page: Page): Promise<boolean> {
  const asked = page.evaluate(() => document.body === null).catch(() => false);
  return Promise.race([asked, pause(page, NO_BODY_MS).then(() => false)]);
}

/**
 * The page's accessibility snapshot, cut at `maxChars` with a `[truncated]` marker; `timeoutMs` bounds the capture
 * (Playwright's default otherwise). It is asked of the page and not of its `body`: a locator waits for ever once the page
 * started a navigation that was answered with 204, and a document without a body has none to wait for.
 */
export async function captureAriaSnapshot(page: Page, maxChars = 12_000, timeoutMs?: number): Promise<string> {
  const options = timeoutMs === undefined ? {} : { timeout: timeoutMs };
  const snapshot = await ((await hasNoBody(page)) ? page.locator(':root').ariaSnapshot(options) : page.ariaSnapshot(options));
  return snapshot.length > maxChars ? `${snapshot.slice(0, maxChars)}\n[truncated]` : snapshot;
}
