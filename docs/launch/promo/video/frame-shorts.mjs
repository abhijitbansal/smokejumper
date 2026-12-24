// Makes the upright stills of the three short-*.film.json from two run folders. Usage: node frame-shorts.mjs <practice site run folder> <shop run folder> <shop address> <assets folder>
// Every picture is a part of a real page or a real report, photographed as it is at phone width. Nothing is drawn or retyped.
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../../..');
const [studio, shop, address, out] = process.argv.slice(2).map((p) => (/^http/.test(p) ? p : path.resolve(p)));
const { chromium } = createRequire(`${root}/packages/cli/package.json`)('playwright');
const browser = await chromium.launch();
const save = (name) => path.join(out, `${name}.png`);

async function open(file, width, height = 900) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 3, colorScheme: 'light' });
  await page.goto(`file://${file}`);
  return page;
}
/** The top of a finding card, down to the end of its first picture. */
async function card(run, title, name) {
  const page = await open(`${run}/report.html`, 480, 1400);
  await page.click('#tab-findings');
  const el = page.locator('.tab:not([hidden]) article', { hasText: title }).first();
  await el.evaluate((e) => e.querySelectorAll('details').forEach((d) => { d.open = /show the picture$/i.test(d.querySelector('summary')?.textContent?.trim() ?? ''); }));
  await el.evaluate((e) => e.scrollIntoView());
  await page.waitForTimeout(400);
  const box = await el.boundingBox();
  const picture = await el.locator('img').first().boundingBox();
  await page.screenshot({ path: save(name), clip: { ...box, height: picture.y + picture.height - box.y + 10 } });
  await page.close();
}
try {
  await card(studio, 'Something covers', 'cover-card');
  await card(shop, 'Content does not fit', 'overflow-card');
  const report = await open(`${shop}/report.html`, 480, 1100);
  const top = (await report.getByText(/problems must be fixed/i).first().boundingBox()).y - 20;
  await report.screenshot({ path: save('report-phone'), fullPage: true, clip: { x: 0, y: top, width: 480, height: 480 } });
  const phone = await browser.newPage({ viewport: { width: 375, height: 700 }, deviceScaleFactor: 3 });
  await phone.goto(`${address}/compare`, { waitUntil: 'networkidle' });
  await phone.screenshot({ path: save('shop-phone') });
} finally {
  await browser.close();
}
