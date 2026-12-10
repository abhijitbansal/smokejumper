import type { Page } from 'playwright';

/** The page's accessibility snapshot, cut at `maxChars` with a `[truncated]` marker; `timeoutMs` bounds the capture (Playwright's default otherwise). */
export async function captureAriaSnapshot(page: Page, maxChars = 12_000, timeoutMs?: number): Promise<string> {
  const snapshot = await page.locator('body').ariaSnapshot(timeoutMs === undefined ? {} : { timeout: timeoutMs });
  return snapshot.length > maxChars ? `${snapshot.slice(0, maxChars)}\n[truncated]` : snapshot;
}
