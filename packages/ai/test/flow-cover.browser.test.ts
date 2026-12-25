import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { coverNote } from '../src/flow-cover';

const TEXT = '<main><h1>Shop</h1><p>Lamps, chairs and tables for every room of the house, sent to your door.</p></main>';
const OVER = 'position:fixed;inset:0;background:#fff;z-index:9';

describe('what covers the page of a journey', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser.close();
  });

  async function noteOf(body: string): Promise<string> {
    const context = await browser.newContext();
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      await page.setContent(`<!doctype html><html lang="en"><title>t</title><body>${body}</body></html>`);
      return await coverNote(page);
    } finally {
      await context.close();
    }
  }

  it.each([
    ['a full-page advert in a frame', `${TEXT}<iframe id="advert" srcdoc="Win" style="${OVER};width:100%;height:100%;border:0"></iframe>`, '<iframe id="advert">'],
    ['a dialog over its backdrop', `${TEXT}<div style="${OVER}"></div><div role="dialog" aria-label="Join our list" style="position:fixed;inset:20%;background:#fff;z-index:10">Mail</div>`, '<div> "Join our list"'],
    ['an open modal dialog', `${TEXT}<dialog id="offer">Ten percent off</dialog><script>document.querySelector('dialog').showModal()</script><style>dialog{width:95vw;height:95vh;max-width:none;max-height:none}</style>`, '<dialog id="offer"> "Ten percent off"'],
  ])('names %s', async (_what, body, box) => {
    expect(await noteOf(body)).toBe(`; the page is covered by ${box}`);
  });

  it('masks a token in the words of the box', async () => {
    const token = ['ghp', 'a1B2c3D4e5F6g7H8i9J0a1B2c3D4e5F6g7H8'].join('_');
    const note = await noteOf(`${TEXT}<div id="x" style="${OVER}">${token}</div>`);
    expect(note).toContain('covered by <div id="x">');
    expect(note).not.toContain(token);
  });

  it('masks a token that the end of the shown words would cut in two', async () => {
    const token = ['ghp', 'a1B2c3D4e5F6g7H8i9J0a1B2c3D4e5F6g7H8'].join('_');
    const note = await noteOf(`${TEXT}<div id="x" role="dialog" style="${OVER}">Welcome back to the shop, your own token is ${token}</div>`);
    expect(note).toContain('Welcome back to the shop');
    expect(note).not.toContain('a1B2c3');
  });

  it('puts the name of a box on one line', async () => {
    expect(await noteOf(`${TEXT}<div role="dialog" aria-label="Join\n  our list" style="${OVER}">Mail</div>`)).toBe('; the page is covered by <div> "Join our list"');
  });

  it.each([
    ['a page with nothing over it', TEXT],
    ['a fixed header', `<header style="position:fixed;inset:0 0 auto 0;height:60px">Shop</header>${TEXT}`],
    ['the fixed shell of an app', `<div style="${OVER};overflow:auto">${TEXT}</div>`],
    ['a notice at the foot of the window', `${TEXT}<div style="position:fixed;inset:auto 0 0 0;height:120px;background:#eee">We use cookies</div>`],
  ])('says nothing of %s', async (_what, body) => {
    expect(await noteOf(body)).toBe('');
  });
});
