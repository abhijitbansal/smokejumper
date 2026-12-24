// Draws public/og.png from og.html, with the Playwright of the workspace. Run from site/:  node scripts/og/draw.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../../../packages/cli/package.json', import.meta.url))('playwright');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(new URL('./og.html', import.meta.url).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: fileURLToPath(new URL('../../public/og.png', import.meta.url)) });
} finally {
  await browser.close();
}
