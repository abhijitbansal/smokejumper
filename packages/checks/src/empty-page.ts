/**
 * The rule `empty` of the `layout` check (D538): the page asked the app for data, the answers were 200 with empty lists, and
 * its main part shows nothing, not even a word that there is nothing.
 */
import type { Page, Response } from 'playwright';
import { evalInPage } from './in-page';
import { flagOf, numberOf, recordOf } from './scan-answer';

/** An answer longer than this holds something. */
const MAX_EMPTY_CHARS = 2000;
const MAX_CALLS = 20;
const MAX_DEPTH = 3;
/** The time the bodies of the answers are waited for once the page is read. */
const BODIES_MS = 3000;
/** A picture, a frame or a drawing of this size shows something. */
const MIN_PICTURE_PX = 60;

/** Names under which an answer says something of itself, not of what the page is about. */
const OF_THE_ANSWER = /^(?:status|code|message|query|q|search|sort|order|next|prev|previous|self|first|last|cursor|type|object|kind|version|locale|lang)$/i;

/** Whether a value holds a text of its own beside its lists, such as the name of an account whose list of roles is empty. */
const holdsText = (value: unknown, depth: number): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && depth > 0 &&
  Object.entries(value).some(([name, held]) => (typeof held === 'string' ? held !== '' && !OF_THE_ANSWER.test(name) : holdsText(held, depth - 1)));

const listsIn = (value: unknown, depth: number): unknown[][] => {
  if (Array.isArray(value)) return [value];
  if (typeof value !== 'object' || value === null || depth === 0) return [];
  return Object.values(value).flatMap((held) => listsIn(held, depth - 1));
};

/** Whether a JSON text holds a list, every list in it is empty, and it says nothing else. */
export function isEmptyList(text: string): boolean {
  try {
    const answer: unknown = JSON.parse(text);
    const lists = listsIn(answer, MAX_DEPTH);
    return lists.length > 0 && !holdsText(answer, MAX_DEPTH) && lists.every((list) => list.length === 0);
  } catch {
    // a body that is no JSON is no list
    return false;
  }
}

/** Hears the data calls of a page and keeps those that came back with empty lists. */
export class EmptyAnswers {
  private readonly reads: Promise<string | null>[] = [];

  /** `origins`: the page's own and those the config names as its API's. */
  constructor(private readonly origins: ReadonlySet<string>) {}

  listen(page: Page): void {
    page.on('response', (res) => {
      if (this.reads.length < MAX_CALLS && this.isData(res)) this.reads.push(this.read(res));
    });
  }

  private isData(res: Response): boolean {
    const req = res.request();
    const type = req.resourceType();
    const headers = res.headers();
    return (
      res.status() === 200 &&
      req.method() === 'GET' &&
      (type === 'fetch' || type === 'xhr') &&
      /\bjson\b/i.test(headers['content-type'] ?? '') &&
      Number(headers['content-length'] ?? 0) <= MAX_EMPTY_CHARS &&
      this.origins.has(new URL(res.url()).origin)
    );
  }

  private async read(res: Response): Promise<string | null> {
    // a body can be gone with the page that asked for it
    const text = await res.text().catch(() => '');
    return text.length <= MAX_EMPTY_CHARS && isEmptyList(text) ? `GET ${new URL(res.url()).pathname}` : null;
  }

  /** The calls that came back empty, each once, in the order of their names. */
  async calls(): Promise<string[]> {
    if (this.reads.length === 0) return [];
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), BODIES_MS);
    });
    const read = await Promise.all(this.reads.map((one) => Promise.race([one, late])));
    clearTimeout(timer);
    return [...new Set(read.filter((call) => call !== null))].sort();
  }
}

/**
 * Runs in the page: whether its main part shows nothing. What names the page or works the list (headings, labels, buttons,
 * fields, menus) is no content; any other word is, `No orders yet` too, and so is a picture. A form to fill in, a second
 * heading and more than two buttons are what the page is for, so it is not blank then.
 */
function readMain(arg: { ignore: string[]; minPicture: number }): { blank: boolean; ignoreIdx: number; selector: number } {
  const region = document.querySelector('main, [role="main"]');
  const main = region ?? document.body;
  const FRAME = 'h1, h2, h3, h4, h5, h6, [role="heading"], label, legend, button, [role="button"], input, select, textarea, nav, header, footer, aside, script, style, template, noscript';
  const isShown = (el: Element): boolean => {
    // a box of `display: contents` is not drawn, its text is
    let drawn = el;
    while (drawn.parentElement !== null && getComputedStyle(drawn).display === 'contents') drawn = drawn.parentElement;
    return drawn.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const shown = (selector: string): number => Array.from(main.querySelectorAll(selector)).filter(isShown).length;
  const ignoreIdx = arg.ignore.findIndex((selector) => {
    try {
      return main.matches(selector);
    } catch {
      return false;
    }
  });
  const picture = Array.from(main.querySelectorAll('img, svg, canvas, video, iframe, object, embed')).some((el) => {
    const box = el.getBoundingClientRect();
    return box.width >= arg.minPicture && box.height >= arg.minPicture && el.closest('nav, header, footer, aside') === null && isShown(el);
  });
  const texts = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  const isForm = shown('textarea, input[type="password"], input[type="email"], input[type="tel"]') > 0 || shown('input:not([type]), input[type="text"], input[type="number"], input[type="date"]') > 1;
  const isFilled = isForm || shown('h1, h2, h3, h4, h5, h6, [role="heading"]') > 1 || shown('button, [role="button"]') > 2;
  let blank = !picture && !isFilled && isShown(main);
  while (blank && texts.nextNode() !== null) {
    const el = texts.currentNode.parentElement;
    if (el === null || !/[\p{L}\p{N}]/u.test(texts.currentNode.nodeValue ?? '')) continue;
    const frame = el.closest(FRAME);
    if ((frame === null || !main.contains(frame)) && isShown(el)) blank = false;
  }
  // an open shadow root holds text that the walk does not see
  if (blank && Array.from(main.querySelectorAll('*')).some((el) => el.shadowRoot !== null)) blank = false;
  return { blank, ignoreIdx, selector: region === null ? 0 : region.localName === 'main' ? 1 : 2 };
}

export interface EmptyPage {
  selector: string;
  ignoreIdx: number;
}

/** The main part of the page when it shows nothing, else null. */
export async function blankMain(page: Page, ignore: string[]): Promise<EmptyPage | null> {
  const answer = recordOf(await evalInPage(page, readMain, { ignore, minPicture: MIN_PICTURE_PX }));
  return flagOf(answer['blank']) ? { selector: ['body', 'main', '[role="main"]'][numberOf(answer['selector'])] ?? 'body', ignoreIdx: numberOf(answer['ignoreIdx']) } : null;
}
