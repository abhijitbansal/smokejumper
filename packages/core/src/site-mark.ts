/**
 * What a run keeps of the site it looked at (D543): the title and the description of the first page as short plain text, and
 * its icon. The icon is asked of the page's own origin, once, when the recording of the pass is closed, so no check and no log
 * holds the request. It is drawn in a page of its own with no network and saved as a PNG: the file of the site, which may be an
 * SVG with a script, never reaches the report.
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { request as pwRequest } from 'playwright';
import { isDestructivePath } from './destructive-paths';
import { apiContextOptions, httpContextOptions } from './http-access';
import { bounded, ReadTimeout, type PagePassState } from './page-pass-state';
import { showHiddenCharacters } from './page-text';
import { redactText } from './redact';
import type { RunSite } from './types';

const MAX_TITLE = 120;
const MAX_TAGLINE = 200;
/** What is read of the page's words, before they are masked and cut. */
const MAX_READ = 2000;
const MAX_LINKS = 20;
const MAX_ICON_BYTES = 1_000_000;
/** The longest icon address that is read; a picture inside the page is one. */
const MAX_HREF = 400_000;
const ICON_PX = 64;
const ICON_MS = 5000;
const ICON_FILE = 'screenshots/site-icon.png';

export interface IconLink {
  href: string;
  sizes: string;
}

export interface SiteRead {
  title?: string;
  tagline?: string;
  icons: IconLink[];
}

/** One line of at most `max` characters, masked before it is cut; undefined for what is no text or empty. */
export function siteText(value: unknown, max: number, scrub: (text: string) => string = (text) => text): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = [...showHiddenCharacters(redactText(scrub(value))).replace(/\s+/g, ' ').trim()];
  if (text.length === 0) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).join('')}…` : text.join('');
}

const isDrawnLarge = ({ sizes }: IconLink): boolean => /\bany\b/i.test(sizes) || (sizes.match(/\d+(?=x)/gi) ?? []).some((n) => Number(n) >= ICON_PX / 2);

/**
 * The one address the icon is read from: a picture inside the page, or an address of the page's own origin that the run may
 * request; one of 32 px or more first, then the first of the page, then `/favicon.ico`.
 */
export function iconSource(links: readonly IconLink[], pageUrl: string, isSkipped: (pathname: string) => boolean): string | undefined {
  const { origin } = new URL(pageUrl);
  const allowed = (href: string): string | undefined => {
    if (/^data:image\//i.test(href)) return href;
    if (!URL.canParse(href, pageUrl)) return undefined;
    const url = new URL(href, pageUrl);
    if (url.origin !== origin || url.username !== '' || url.password !== '') return undefined;
    return isSkipped(url.pathname) || isDestructivePath(url.pathname) ? undefined : url.href;
  };
  const named = [...links.filter(isDrawnLarge), ...links.filter((link) => !isDrawnLarge(link) && link.sizes === ''), ...links];
  for (const { href } of [...named, { href: '/favicon.ico' }]) {
    const source = allowed(href);
    if (source !== undefined) return source;
  }
  return undefined;
}

const SIGNATURES: ReadonlyArray<readonly [type: string, starts: (bytes: Buffer) => boolean]> = [
  ['image/png', (b) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'],
  ['image/jpeg', (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff'],
  ['image/gif', (b) => /^GIF8[79]a/.test(b.toString('latin1', 0, 6))],
  ['image/webp', (b) => /^RIFF[\s\S]{4}WEBP/.test(b.toString('latin1', 0, 12))],
  ['image/x-icon', (b) => b.subarray(0, 4).toString('hex') === '00000100'],
  ['image/svg+xml', (b) => /^\ufeff?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!doctype svg[^>]*>\s*)*<svg[\s/>]/i.test(b.toString('utf8', 0, 4000))],
];

/** The kind of a picture as its bytes say it: a server also answers an icon with its error page. */
export const imageTypeOf = (bytes: Buffer): string | undefined => SIGNATURES.find(([, starts]) => starts(bytes))?.[0];

/** The words and the icon links of the page. What it gives back is text of the page, and may be of any shape. */
export async function readSite(st: PagePassState): Promise<SiteRead | undefined> {
  const { input } = st;
  if (!(input.readAppVersion === true && st.navigated && st.landing === null && !st.stalled && new URL(st.page.url()).origin === st.origin)) return undefined;
  try {
    const read: unknown = await bounded(
      st.page.evaluate(
        ([maxText, maxLinks, maxHref]) => {
          const links = [...document.querySelectorAll('link[rel~="icon" i]')].slice(0, maxLinks);
          return JSON.stringify({
            title: String(document.title).slice(0, maxText),
            tagline: String(document.querySelector('meta[name="description" i]')?.getAttribute('content') ?? '').slice(0, maxText),
            icons: links.map((link) => ({ href: link.getAttribute('href') ?? '', sizes: (link.getAttribute('sizes') ?? '').slice(0, 100) })).filter((link) => link.href !== '' && link.href.length <= maxHref),
          });
        },
        [MAX_READ, MAX_LINKS, MAX_HREF] as const,
      ),
      st.readMs,
    );
    const said = JSON.parse(String(read)) as { title?: unknown; tagline?: unknown; icons?: unknown };
    const title = siteText(said.title, MAX_TITLE, input.scrub);
    const tagline = siteText(said.tagline, MAX_TAGLINE, input.scrub);
    const icons = (Array.isArray(said.icons) ? said.icons : []).filter((link): link is IconLink => typeof link?.href === 'string' && typeof link?.sizes === 'string');
    return { ...(title === undefined ? {} : { title }), ...(tagline === undefined ? {} : { tagline }), icons: icons.slice(0, MAX_LINKS) };
  } catch (e) {
    // a page that is stuck is closed, as `readAppVersion` does; the words are an extra, so nothing is said of it
    if (e instanceof ReadTimeout) await bounded(st.page.close(), st.readMs).catch(() => undefined);
    return undefined;
  }
}

/** The bytes at `source`: no redirect is followed, no cookie is sent, and only `http` of the config goes with it. */
async function iconBytes(st: PagePassState, source: string, timeout: number): Promise<Buffer | undefined> {
  if (source.startsWith('data:') || source.startsWith('DATA:')) {
    const comma = source.indexOf(',');
    if (comma < 0) return undefined;
    const body = source.slice(comma + 1);
    return /;base64$/i.test(source.slice(0, comma)) ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body));
  }
  const api = await pwRequest.newContext(apiContextOptions(st.input.http, st.origin));
  try {
    const answer = await api.get(source, { maxRedirects: 0, timeout });
    return answer.ok() ? await answer.body() : undefined;
  } finally {
    await api.dispose();
  }
}

/** Whether a decoded picture shows anything. Runs in the page; one the browser does not let it read counts as shown. */
async function isVisible(node: Element): Promise<boolean> {
  const image = node as HTMLImageElement;
  await image.decode();
  const { width, height } = image.getBoundingClientRect();
  const pen = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
  if (pen === null) return true;
  pen.drawImage(image, 0, 0, width, height);
  try {
    return pen.getImageData(0, 0, width, height).data.some((value, i) => i % 4 === 3 && value > 0);
  } catch {
    return true;
  }
}

/**
 * Draws the picture through an `<img>` of an empty page that is offline: a script of an SVG does not run there, and it loads
 * nothing. False, and no file, for a picture that shows nothing.
 */
async function drawIcon(st: PagePassState, bytes: Buffer, type: string, timeout: number): Promise<boolean> {
  const context = await st.input.browser.newContext({ ...httpContextOptions(st.input.http), viewport: { width: ICON_PX, height: ICON_PX }, offline: true });
  try {
    const page = await context.newPage();
    const style = `display:block;width:${ICON_PX}px;height:${ICON_PX}px;object-fit:contain`;
    await page.setContent(`<body style="margin:0"><img style="${style}" src="data:${type};base64,${bytes.toString('base64')}">`, { timeout });
    if (!(await page.locator('img').evaluate(isVisible, undefined, { timeout }))) return false;
    await mkdir(join(st.input.runDir, 'screenshots'), { recursive: true });
    await page.screenshot({ path: join(st.input.runDir, ICON_FILE), omitBackground: true, scale: 'css', timeout });
    return true;
  } finally {
    await bounded(context.close(), timeout).catch(() => undefined);
  }
}

/** Saves the icon and gives its file, or undefined: an icon that is not there or cannot be drawn is no fault of a run. */
async function takeIcon(st: PagePassState, icons: readonly IconLink[]): Promise<string | undefined> {
  const timeout = st.input.timeouts?.iconMs ?? ICON_MS;
  const work = async (): Promise<string | undefined> => {
    const source = iconSource(icons, st.input.url, st.isSkippedPath);
    const bytes = source === undefined ? undefined : await iconBytes(st, source, timeout);
    const type = bytes === undefined || bytes.length > MAX_ICON_BYTES ? undefined : imageTypeOf(bytes);
    if (bytes === undefined || type === undefined) return undefined;
    return (await drawIcon(st, bytes, type, timeout)) ? ICON_FILE : undefined;
  };
  return bounded(work(), 3 * timeout).catch(() => undefined);
}

/** The site of a pass, from what `readSite` read before the recording was closed. Undefined when there is nothing to say. */
export async function siteOf(st: PagePassState, read: SiteRead | undefined): Promise<RunSite | undefined> {
  if (read === undefined) return undefined;
  const { icons, ...words } = read;
  const icon = await takeIcon(st, icons);
  const site = { ...words, ...(icon === undefined ? {} : { icon }) };
  return Object.keys(site).length === 0 ? undefined : site;
}
