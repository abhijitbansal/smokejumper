import type { Page } from 'playwright';

export async function captureAriaSnapshot(page: Page, maxChars = 12_000): Promise<string> {
  const snapshot = await page.locator('body').ariaSnapshot();
  return snapshot.length > maxChars ? `${snapshot.slice(0, maxChars)}\n[truncated]` : snapshot;
}
