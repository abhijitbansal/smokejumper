/** The places a page pass records (D545). The oracle of a box is the picture itself: the pixels of the element in the saved file. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { pagePlacesSchema, runPagePass, type PagePassInput, type PagePlaces } from '../src/index';
import { createInput } from './page-pass-harness';

/** A button in a colour that nothing else on the page has. */
const pink = (style: string, text = 'Target'): string => `<button style="width:120px;height:40px;border:0;margin:0;padding:0;background:#f0f;color:#f0f;${style}">${text}</button>`;
const tall = '<div style="height:3000px"></div>';
const html = (body: string): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>t</title></head><body style="margin:0">${body}</body></html>`;

describe('the places of the texts of a page', () => {
  let browser: Browser;
  let base: TestServer;
  let runDir = '';
  beforeAll(async () => {
    browser = await connectBrowser();
    base = await startServer({ routes: {} });
  });
  afterAll(async () => {
    await browser.close();
    await base.close();
  });
  const input = createInput(() => ({ browser, server: base }), (dir) => {
    runDir = dir;
  });

  async function placesOf(body: string, over: Partial<PagePassInput> = {}): Promise<PagePlaces> {
    const server = await startServer({ routes: { '/': respond.html(html(body)) } });
    try {
      const result = await runPagePass(await input({ url: `${server.url}/`, route: '/', key: 'index@375', width: 375, checks: [], fullPage: true, ...over }));
      expect(result.warnings).toEqual([]);
      return pagePlacesSchema.parse(JSON.parse(readFileSync(join(runDir, 'snapshots/index@375.places.json'), 'utf8')));
    } finally {
      await server.close();
    }
  }

  /** Where the pink pixels are in a picture, in the px the places give the picture; null when it shows none. */
  async function pinkIn(picture: PagePlaces['pictures'][number]): Promise<Record<string, number> | null> {
    const page = await browser.newPage();
    try {
      return await page.evaluate(async ({ src, width, height }) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
        const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
        pen.drawImage(image, 0, 0);
        const { data } = pen.getImageData(0, 0, image.width, image.height);
        let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] !== 255 || data[i + 1] !== 0 || data[i + 2] !== 255) continue;
          const [x, y] = [(i / 4) % image.width, Math.floor(i / 4 / image.width)];
          [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + 1), Math.max(bottom, y + 1)];
        }
        if (right < 0) return null;
        const [across, down] = [width / image.width, height / image.height];
        return { x: left * across, y: top * down, width: (right - left) * across, height: (bottom - top) * down };
      }, { src: `data:image/png;base64,${readFileSync(join(runDir, picture.path)).toString('base64')}`, width: picture.width, height: picture.height });
    } finally {
      await page.close();
    }
  }

  it.each([
    ['on the first screen', pink('position:absolute;left:30px;top:200px') + tall, 3],
    ['below a part as high as the screen', `<div style="height:100vh"></div>${pink('display:block')}${tall}`, 2],
    ['in the second slice', pink('position:absolute;left:30px;top:1500px') + tall, 2],
    ['on a bar that is fixed to the foot of the screen', pink('position:fixed;left:0;bottom:0') + tall, 3],
    ['on a sticky bar', `<div style="height:300px"></div>${pink('position:sticky;top:0;display:block')}${tall}`, 3],
    ['on a page that is wider than the screen', `<div style="width:900px;height:20px"></div>${pink('position:absolute;left:500px;top:1500px')}${tall}`, 2],
  ])('has the box where the pictures show the element: %s', async (_where, body, showing) => {
    const places = await placesOf(body.replace('>Target<', ' aria-label="Target box">Target<'));
    const [target] = places.texts.filter((t) => t.text === 'Target box');
    const box = target?.box as NonNullable<typeof target>['box'];
    expect(box).toMatchObject({ width: 120, height: 40 });
    let shown = 0;
    for (const picture of places.pictures) {
      const pixels = await pinkIn(picture);
      if (pixels === null) continue;
      shown += 1;
      for (const side of ['x', 'y'] as const) expect(Math.abs((pixels[side] as number) + picture[side] - (box?.[side] as number)), `${picture.path} ${side}`).toBeLessThanOrEqual(1);
      expect(pixels.width, picture.path).toBeCloseTo(120, 0);
    }
    expect(shown).toBe(showing); // each picture that should show it does
  });

  it('gives each piece of text its own box, and the sentence of several pieces one more', async () => {
    const { texts } = await placesOf('<div style="width:300px"><span>Pro plan</span> <b>$12 / month</b></div><p>Read <a href="/x">the terms</a> first</p>');
    const boxOf = (text: string) => texts.find((t) => t.text === text)?.box;
    expect(boxOf('$12 / month')?.x).toBeGreaterThan(boxOf('Pro plan')?.x as number);
    expect(boxOf('$12 / month')?.width).toBeLessThan(150);
    expect(texts.filter((t) => t.whole).map((t) => t.text)).toEqual(['Pro plan $12 / month', 'Read the terms first']);
  });

  it('leaves out what no picture shows, and gives no box to what is cut off', async () => {
    const { texts } = await placesOf(
      '<h1>Seen</h1><p style="display:none">None</p><p style="visibility:hidden">Hidden</p><div style="opacity:0"><p>Clear</p></div>' +
        '<span style="position:absolute;width:1px;height:1px;overflow:hidden">Reader only</span><p style="position:absolute;left:-9999px">Far left</p>' +
        '<div style="width:200px;height:30px;overflow:hidden;white-space:nowrap"><span style="display:inline-block;width:190px">Slide one</span><span style="display:inline-block;width:190px">Slide two</span></div><script>var x = "Code";</script>',
    );
    expect(texts.map((t) => [t.text, t.box !== undefined])).toEqual([['Seen', true], ['Slide one', true], ['Slide two', false], ['Slide oneSlide two', false]]);
  });

  it('has the text a field, a list and a placeholder show, and not what a filled field hides or a password', async () => {
    const { texts } = await placesOf('<input value="kim@shop.test" placeholder="Mail"><input placeholder="Name"><input type="password" value="hunter2"><select><option>EUR</option><option selected>USD</option></select><textarea>Notes</textarea>');
    expect(texts.map((t) => [t.text, t.box !== undefined])).toEqual([['kim@shop.test', true], ['Name', true], ['USD', true], ['Notes', true]]);
  });

  it('gives no box to what lies under something else, and one to what a see-through link lies over', async () => {
    const over = (style: string, tag = 'div') => `<div style="position:relative;width:200px;height:40px"><span>${tag === 'a' ? 'Under a link' : 'Under a dialog'}</span><${tag} style="position:absolute;inset:0;${style}"></${tag}></div>`;
    const dialogs = ['background:#fff', 'background:#000', 'background:rgb(255 0 0 / 0.9)'].map((style) => over(style)).join('');
    const { texts } = await placesOf(dialogs + over('', 'a') + over('background:rgb(0 0 0 / 0)', 'a'));
    expect(texts.map((t) => [t.text, t.box !== undefined])).toEqual([['Under a dialog', false], ['Under a dialog', false], ['Under a dialog', false], ['Under a link', true], ['Under a link', true]]);
  });

  it('sees a cover that lies under a see-through layer, and one inside the element of the text', async () => {
    const layer = (style: string) => `<i style="position:absolute;inset:0;${style}"></i>`;
    const { texts } = await placesOf(`<div style="position:relative;width:200px"><span>Two layers</span>${layer('background:#000')}${layer('')}</div><div style="position:relative;width:200px">Own child${layer('background:#000')}</div><button aria-label="Close"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20"></button>`);
    expect(texts.map((t) => [t.text, t.box !== undefined])).toEqual([['Two layers', false], ['Own child', false], ['Close', true]]);
  });

  it('has the text that a web component shows in its slot, where it stands', async () => {
    const { texts } = await placesOf(`<x-card>Slotted <b slot="end">price</b></x-card><script>customElements.define('x-card', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<p>Own</p><slot></slot><p><slot name="end"></slot></p><slot name="none">Fallback</slot>'; } });</script>`);
    expect(texts.map((t) => [t.text, t.box !== undefined])).toEqual([['Own', true], ['Slotted', true], ['price', true], ['Fallback', true]]);
  });

  it('gives no box to what `capture.hide` leaves out of the pictures', async () => {
    const { texts } = await placesOf('<h1>Shop</h1><div class="chat"><b>Chat with us</b></div>', { hide: ['.chat'] });
    expect(texts.map((t) => [t.text, t.box !== undefined])).toEqual([['Shop', true], ['Chat with us', false]]);
  });

  it('says that a page shows a frame, whose words are not in the list', async () => {
    expect((await placesOf('<h1>Shop</h1><iframe srcdoc="<p>USD</p>"></iframe>')).unread).toBe(true);
    expect((await placesOf('<h1>Shop</h1>')).unread).toBeUndefined();
  });

  it('is not held up by a page that changes the measure of an element', async () => {
    const { texts } = await placesOf("<p id='t'>Trap</p><script>document.getElementById('t').getBoundingClientRect = () => { for (;;) {} };</script>");
    expect(texts.map((t) => t.text)).toEqual(['Trap']);
  });

  it('has no box for a text that moves while the page is pictured', async () => {
    const { texts } = await placesOf(`<h1>Still</h1><p id="m" style="position:absolute;top:100px">Mover</p>${tall}<script>addEventListener('scroll', () => { document.getElementById('m').style.top = '300px'; });</script>`);
    expect(texts.find((t) => t.text === 'Mover')).toEqual({ text: 'Mover' });
    expect(texts.find((t) => t.text === 'Still')?.box).toBeDefined(); // control
  });

  // the browser draws such a block when it is within some thousand px of the screen. Drawn for the pictures at its real height, such a block moves what stands below it: the page reads it elsewhere than they show it
  it('has no box in a wrong place below a block that the page draws only in view', async () => {
    const block = '<section style="content-visibility:auto;contain-intrinsic-size:0 200px"><div style="height:900px"></div></section>';
    const places = await placesOf(`<div style="height:6000px"></div>${block}${pink('display:block')}`);
    expect(places.texts.find((t) => t.text === 'Target')).toEqual({ text: 'Target' });
  });

  it('masks the texts as it masks the page text', async () => {
    const { texts } = await placesOf('<p>mail https://ann:hunter2@shop.test/a</p><p>for kim</p>', { scrub: (text) => text.replaceAll('kim', 'REDACTED') });
    const said = JSON.stringify(texts);
    expect(said).not.toContain('hunter2');
    expect(said).toContain('for REDACTED');
    const split = JSON.stringify((await placesOf('<code>ghp_<wbr>aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5</code>')).texts);
    expect(split).toContain('REDACTED');
    expect(split).not.toContain('aB3dE5');
  });

  it('lists only the first screen for a page that scrolls inside a box, and says when a page holds too much', async () => {
    const shell = await placesOf(`<div style="height:100vh;overflow:auto"><h1>Shell</h1>${tall}</div>`);
    expect(shell.pictures.map((p) => p.path)).toEqual(['screenshots/index@375.png']);
    expect(shell.capped).toBeUndefined();
    const large = await placesOf(`<script>document.body.append(...Array.from({ length: 8100 }, (_, i) => Object.assign(document.createElement('p'), { textContent: 'Row ' + i })))</script>`);
    expect(large).toMatchObject({ capped: true, texts: [] }); // a part of the list would be of no use
  });

  it('writes no file for a page that did not load', async () => {
    const server = await startServer({ routes: { '/': respond.status(500) } });
    await server.close();
    await runPagePass(await input({ url: `${server.url}/`, route: '/', key: 'gone@375', width: 375, checks: [] }));
    expect(existsSync(join(runDir, 'snapshots/gone@375.places.json'))).toBe(false);
  });
});
