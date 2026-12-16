// The sign-in window of `auth login` (D278): the bundled Chromium, headed, with a fresh context. A port of make-demo's
// `untilClosed` and `login`. Nothing here prints, and a browser error never leaves with its text (D276).
import { chromium, type Browser, type Page } from 'playwright';
import { httpContextOptions, sendAccessTo, type StorageState } from '@smokejumper/core';
import type { HttpOptions } from '@smokejumper/spec';
import { ciIsSet } from '../commands/report';
import type { Io } from '../io';
import { NothingSaved } from './chrome-attach';

export const LOGIN_TIMEOUT_MS = 15 * 60_000;
export const WINDOW_OPENED =
  'A browser window opened. Sign in, then close the window (it waits 15 minutes). Nothing is saved until you do.';
export const NO_DISPLAY =
  'auth login needs a display to open a browser window on, and found none (CI is set, or neither DISPLAY nor WAYLAND_DISPLAY is). Use a setup script here: auth.<name>.setup in the config';
export const WS_REFUSAL =
  'auth login opens a window on this computer and cannot use the browser of SMOKEJUMPER_BROWSER_WS: unset it';
export const NO_WINDOW = 'could not open a browser window. Install the browser with: npx playwright install chromium';

export const openSignInWindow = (): Promise<Browser> => chromium.launch({ headless: false });

/**
 * The browser of the check before saving. Playwright's handlers of SIGINT, SIGTERM and SIGHUP are off: the ones of
 * SIGTERM and SIGHUP only close the browser and leave the process running, so the check would end as "did not load" and
 * the command would go on to save. The command listens for the signals itself (`interrupt.ts`).
 */
export const launchCheckBrowser = (): Promise<Browser> =>
  chromium.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });

/** False in CI (the rule of `report`), and on Linux with neither DISPLAY nor WAYLAND_DISPLAY set. */
export function canOpenWindow(io: Pick<Io, 'env' | 'platform'>): boolean {
  if (ciIsSet(io.env)) return false;
  return io.platform !== 'linux' || Boolean(io.env.DISPLAY) || Boolean(io.env.WAYLAND_DISPLAY);
}

/** Resolves when every page of the page's context is closed; rejects with NothingSaved after `timeoutMs`. */
export function untilClosed(page: Pick<Page, 'context'>, { timeoutMs = LOGIN_TIMEOUT_MS } = {}): Promise<void> {
  const context = page.context();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new NothingSaved(`the window was not closed within ${Math.round(timeoutMs / 60_000)} minutes`)),
      timeoutMs,
    );
    const check = (): void => {
      if (context.pages().length > 0) return;
      clearTimeout(timer);
      resolve();
    };
    const watch = (opened: Page): void => void opened.on('close', check);
    context.pages().forEach(watch);
    context.on('page', watch);
    check(); // the window may have closed before the watchers were attached: no close event would ever come
  });
}

/**
 * A fresh context of `browser` with the `http` access of a page pass: opens baseURL, waits for `untilDone`, and returns
 * the whole state, IndexedDB included. The state is taken in memory, never with a `path`.
 */
export async function readWindowState(input: {
  browser: Browser;
  baseURL: string;
  http?: HttpOptions;
  untilDone: (page: Page) => Promise<void>;
}): Promise<StorageState> {
  const { browser, baseURL, http, untilDone } = input;
  const context = await browser.newContext(httpContextOptions(http)).catch(() => {
    throw new NothingSaved('the page did not open');
  });
  try {
    let page: Page;
    try {
      await sendAccessTo(context, http, new URL(baseURL).origin);
      page = await context.newPage();
      await page.goto(baseURL, { waitUntil: 'commit' }); // a slow page is the person's to wait for
    } catch {
      throw new NothingSaved('the page did not open');
    }
    await untilDone(page);
    try {
      return await context.storageState({ indexedDB: true });
    } catch {
      throw new NothingSaved('the browser was closed before the sign-in could be read');
    }
  } finally {
    await context.close().catch(() => {});
  }
}
