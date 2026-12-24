// Makes the stills of walkthrough-0.5.0.film.json from two report folders. Usage: node frame-0.5.0.mjs <studio report.html> <shop report.html> <assets folder> [names]
// The report parts are photographed as they are. Only the red bar and the page of site names are drawn; the names come from site/src/content.ts.
// Needs the site's packages (font) and a Playwright browser.
import { createRequire } from 'node:module';
import fs from 'node:fs'; import path from 'node:path';
const R = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const [studio, shop, out, only] = process.argv.slice(2); const want = (n) => !only || only.split(',').includes(n);
const { chromium } = createRequire(R + '/packages/cli/package.json')('playwright');
const F = path.join(R, 'site/node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2');
const css = `@font-face{font-family:A;src:url(data:font/woff2;base64,${fs.readFileSync(F).toString('base64')});font-weight:100 900;font-stretch:62% 125%}*{margin:0;box-sizing:border-box}body{width:1920px;height:1080px;background:#f6f3ea;font-family:A;color:#111;overflow:hidden}
.bar{height:95px;background:#da291c;color:#f3eee3;display:flex;justify-content:space-between;align-items:center;padding:0 45px;font:900 59px A;font-stretch:75%}.in{height:985px;display:flex;align-items:center;justify-content:center;gap:60px;padding:40px 60px}img{display:block}`;
const b = await chromium.launch(); const url = (buf) => `data:image/png;base64,${buf.toString('base64')}`;
async function still(name, title, body, tag = 'NEW IN 0.5.0') {
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 });
  await p.setContent(`<style>${css}</style><div class=bar><span>${tag}</span><span>${title}</span></div><div class=in>${body}</div>`); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(200);
  await p.screenshot({ path: path.join(out, name + '.png') }); await p.close(); console.log(name);
}
async function report(file, tab, width) { const p = await b.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 4, colorScheme: 'light' }); await p.goto('file://' + file); if (tab) await p.click(tab); await p.waitForTimeout(300); return p; }
// the part of a card from its top to the end of the row that starts with `last`
async function top(p, title, last) {
  const card = p.locator('.tab:not([hidden]) article', { hasText: title }).first(); await card.scrollIntoViewIfNeeded();
  const c = await card.boundingBox(); const l = await card.getByText(last, { exact: true }).first().evaluate((e) => { let x = e; while (x.parentElement && x.parentElement.getBoundingClientRect().height < 120 && x.parentElement.tagName !== 'ARTICLE') x = x.parentElement; return x.getBoundingClientRect().bottom; });
  return { card, buf: await p.screenshot({ clip: { x: c.x, y: c.y, width: c.width, height: l - c.y } }) };
}
async function picture(card, i = 0) { await card.evaluate((e) => e.querySelectorAll('details').forEach((d) => { if (/picture/i.test(d.querySelector('summary')?.textContent ?? '')) d.open = true; })); await card.page().waitForTimeout(500); return card.locator('details img').nth(i).screenshot(); }
if (want('new-colour')) { const p = await report(studio, '#tab-findings', 760); const { card, buf } = await top(p, 'Text is hard to read', 'What to do'); const pic = await picture(card, 1); await still('new-colour', 'A colour that works', `<div><img src="${url(buf)}" style="width:1800px"><div style="width:1800px;height:400px;margin-top:40px;overflow:hidden;border:3px solid #111"><img src="${url(pic)}" style="width:1800px;margin-top:-215px"></div></div>`); }
if (want('new-cover')) { const p = await report(studio, '#tab-findings', 430); const { card, buf } = await top(p, 'Something covers', 'What to do'); const pic = await picture(card); await still('new-cover', 'What covers what', `<img src="${url(buf)}" style="width:1040px"><img src="${url(pic)}" style="width:720px;border:3px solid #111">`); }
if (want('new-first')) { const p = await report(shop, null, 900); const h = p.locator('h2,h3,h4').filter({ hasText: /^\s*fix these first/i }).first(); const y = (await h.boundingBox()).y; await p.evaluate((y) => scrollTo(0, y - 12), y); await p.waitForTimeout(200); await still('new-first', 'Worst first', `<img src="${url(await p.screenshot({ clip: { x: 20, y: 0, width: 860, height: 440 } }))}" style="width:1840px">`); }
if (want('sites')) { const text = fs.readFileSync(path.join(R, 'site/src/content.ts'), 'utf8'); const lists = [...text.matchAll(/\n\s+sites: \[([^\]]*)\]/g)].map((x) => [...x[1].matchAll(/'([^']+)'/g)].map((y) => y[1].split('/')[0].replace(/^with-bugs\./, ''))); if (lists.length !== 2) throw new Error(`expected two lists of sites in site/src/content.ts, found ${lists.length}`); const [s, n] = lists;
  const col = (t, l) => `<div style="flex:1;align-self:flex-start;padding-top:20px"><p style="display:inline-block;background:#111;color:#f3eee3;font:800 44px A;padding:8px 18px;margin-bottom:26px">${t}</p>${l.map((x) => `<p style="font:800 58px/1.36 A;font-stretch:75%">${x}</p>`).join('')}</div>`;
  await still('sites', '14 public sites', `${col('Nine we learned from', s)}<div style="flex:1;align-self:stretch;display:flex;flex-direction:column">${col('Five it had never seen', n)}<p style="font:500 32px/1.35 A;margin-bottom:16px">Not partners of smokejumper. The pages were only read.</p></div>`, 'TESTED ON'); }
if (want('new-ai')) { const p = await report(shop, null, 900); const h = p.locator('h2,h3,h4').filter({ hasText: /^\s*ai suggestions/i }).first(); const y = (await h.boundingBox()).y; await p.evaluate((y) => scrollTo(0, y - 12), y); await p.waitForTimeout(200); await still('new-ai', 'AI tips up front', `<img src="${url(await p.screenshot({ clip: { x: 20, y: 0, width: 860, height: 415 } }))}" style="width:1840px">`); }
await b.close();
