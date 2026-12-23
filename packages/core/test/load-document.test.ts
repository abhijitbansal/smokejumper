import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { loadDocument } from '../src/index';

const OPTIONS = { waitUntil: 'load', timeout: 4000 } as const;

/** A page that only records what it was sent to; the answer of a `goto` is the address, to tell which one came back. */
function recorder(): { page: Page; gone: string[] } {
  const gone: string[] = [];
  const page = {
    goto: (url: string) => {
      gone.push(url);
      return Promise.resolve(url);
    },
  };
  return { page: page as unknown as Page, gone };
}

// A `goto` to an address with a `#` that the page already holds, or that differs from it only after the `#`, loads no
// document: a hash app keeps its state. What the browser does with these calls is in flow-hash-fresh.browser.test.ts.
describe('loadDocument', () => {
  it.each(['http://localhost:3100/#/cart', 'http://localhost:3100/app/#!/cart?step=2', 'http://localhost:3100/#/'])('leaves the document first, then asks for the hash page %s', async (url) => {
    const { page, gone } = recorder();
    const response = await loadDocument(page, url, OPTIONS);
    expect(gone).toEqual(['about:blank', url]);
    expect(response).toBe(url);
  });

  it.each(['http://localhost:3100/cart', 'http://localhost:3100/docs#install', 'http://localhost:3100/search?q=%23%2Fx'])('asks once for %s, which is no hash page', async (url) => {
    const { page, gone } = recorder();
    await loadDocument(page, url, OPTIONS);
    expect(gone).toEqual([url]);
  });
});
