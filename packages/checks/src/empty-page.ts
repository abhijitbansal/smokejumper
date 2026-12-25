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

const listsIn = (value: unknown, depth: number): unknown[][] => {
  if (Array.isArray(value)) return [value];
  if (typeof value !== 'object' || value === null || depth === 0) return [];
  return Object.values(value).flatMap((held) => listsIn(held, depth - 1));
};

/** Whether a JSON text holds a list and every list in it is empty. */
export function isEmptyList(text: string): boolean {
  try {
    const lists = listsIn(JSON.parse(text), MAX_DEPTH);
    return lists.length > 0 && lists.every((list) => list.length === 0);
  } catch {
    // a body that is no JSON is no list
    return false;
  }
}

/** Hears the data calls of a page and keeps those that came back with empty lists. */
export class EmptyAnswers {
  private readonly reads: Promise<string | null>[] = [];

  /** `origins`: the page's own and those of `apiOrigins`. */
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
 * fields, menus) is no content; any other word is, `No orders yet` too, and so is a picture.
 */
function readMain(arg: { ignore: string[]; minPicture: number }): { blank: boolean; ignoreIdx: number; isMain: boolean } {
  const region = document.querySelector('main, [role="main"]');
  const main = region ?? document.body;
  const FRAME = 'h1, h2, h3, h4, h5, h6, [role="heading"], label, legend, button, [role="button"], input, select, textarea, nav, header, footer, aside, script, style, template, noscript';
  const isShown = (el: Element): boolean => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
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
  let blank = !picture && isShown(main);
  while (blank && texts.nextNode() !== null) {
    const el = texts.currentNode.parentElement;
    if (el === null || !/[\p{L}\p{N}]/u.test(texts.currentNode.nodeValue ?? '')) continue;
    const frame = el.closest(FRAME);
    if ((frame === null || !main.contains(frame)) && isShown(el)) blank = false;
  }
  // an open shadow root holds text that the walk does not see
  if (blank && Array.from(main.querySelectorAll('*')).some((el) => el.shadowRoot !== null)) blank = false;
  return { blank, ignoreIdx, isMain: region !== null };
}

export interface EmptyPage {
  selector: string;
  ignoreIdx: number;
}

/** The main part of the page when it shows nothing, else null. */
export async function blankMain(page: Page, ignore: string[]): Promise<EmptyPage | null> {
  const answer = recordOf(await evalInPage(page, readMain, { ignore, minPicture: MIN_PICTURE_PX }));
  return flagOf(answer['blank']) ? { selector: flagOf(answer['isMain']) ? 'main' : 'body', ignoreIdx: numberOf(answer['ignoreIdx']) } : null;
}
