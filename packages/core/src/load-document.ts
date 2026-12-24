import type { Page, Response } from 'playwright';

/**
 * `page.goto` that always loads the document. A `goto` to an address with a `#` that the page already holds, or that
 * differs from it only after the `#`, loads nothing, so a hash app keeps the state it has. For a hash page the page is
 * first sent to `about:blank`, which asks the app for nothing; a reload after the `goto` would first run the app's
 * route handler on the old state. Every other address is asked once, as before.
 */
export async function loadDocument(page: Page, url: string, options: { waitUntil: 'load'; timeout: number }): Promise<Response | null> {
  // `#/` with nothing behind it too: it names the document, and yet a `goto` to it from another hash loads nothing
  if (/^#!?\//.test(new URL(url).hash)) await page.goto('about:blank', options);
  return page.goto(url, options);
}
