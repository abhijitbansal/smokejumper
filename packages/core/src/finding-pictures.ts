import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { findingId, fingerprint } from './findings';
import { bounded, ReadTimeout } from './page-pass-state';
import { layoutOf, type PageMeasure, type PictureLayout, type Rect } from './picture-layout';
import type { FindingPicture, RawFinding, RunOutcome } from './types';

/** The most pictures one pass takes; the findings past it keep the screenshot of the page. */
export const MAX_CROPS = 20;
/** The most findings one pass tries to picture, so that pictures that fail have an end too. */
const MAX_ATTEMPTS = 40;
/** The pictures of one pass start within this many read bounds. */
const BUDGET_READS = 3;
const LOCATE_TIMEOUT_MS = 2000;
const SCREENSHOT_TIMEOUT_MS = 5000;
/** Marks the element that holds the box and the line, so that exactly that one is taken off again. */
const MARK_ATTRIBUTE = 'data-smokejumper-mark';

export type Marks = Pick<FindingPicture, 'box' | 'edge'>;
type Target = Pick<RawFinding, 'checkId' | 'selector' | 'details'>;

/**
 * A box unless no element can be named (the selector is the whole page), and the line for a page that scrolls sideways, at
 * the screen width the finding says. Null when there is nothing to mark.
 */
function wantedMarks(finding: Target): { box: boolean; line: boolean; screenWidth: number | undefined } | null {
  const line = finding.checkId === 'overflow' && finding.details?.kind === 'page-scroll';
  const box = finding.selector !== 'html';
  if (!box && !line) return null;
  const said = finding.details?.viewportWidth;
  return { box, line, screenWidth: typeof said === 'number' && said > 0 ? said : undefined };
}

// The three functions below run in the page, sent as source: each refers to nothing but the page's globals.

function measureInPage(el: Element): PageMeasure {
  const rect = el.getBoundingClientRect();
  const root = document.documentElement;
  return {
    left: rect.left + window.scrollX,
    top: rect.top + window.scrollY,
    right: rect.right + window.scrollX,
    bottom: rect.bottom + window.scrollY,
    docWidth: Math.max(root.scrollWidth, window.innerWidth),
    docHeight: Math.max(root.scrollHeight, window.innerHeight),
    screenWidth: root.clientWidth,
  };
}

/**
 * Draws the marks in one element of their own, outside the body. Each property is set on the element itself, so that no
 * style sheet of the page and no content security policy can stop it; it goes to the top layer, over an open dialog.
 */
function drawInPage(arg: { attribute: string; token: string; box: Rect | undefined; line: Rect | undefined }): void {
  const set = (node: HTMLElement, css: Record<string, string>): void => {
    for (const [name, value] of Object.entries(css)) node.style.setProperty(name, value, 'important');
  };
  const holder = document.createElement('smokejumper-mark');
  holder.setAttribute(arg.attribute, arg.token);
  set(holder, { all: 'initial', position: 'absolute', display: 'block', left: '0', top: '0', width: '0', height: '0', overflow: 'visible', 'z-index': '2147483647', 'pointer-events': 'none' });
  const add = (rect: Rect, css: Record<string, string>): void => {
    const node = document.createElement('div');
    const at = { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` };
    set(node, { all: 'initial', position: 'absolute', display: 'block', 'box-sizing': 'border-box', ...at, ...css });
    holder.append(node);
  };
  // red with white on both sides of it: it shows on a light page and on a dark one
  if (arg.box) add(arg.box, { border: '4px solid #d50000', 'box-shadow': '0 0 0 2px #fff, inset 0 0 0 2px #fff' });
  if (arg.line) add(arg.line, { 'background-image': 'repeating-linear-gradient(to bottom, #d50000 0 12px, #fff 12px 20px)', 'box-shadow': '0 0 0 1px #fff' });
  document.documentElement.append(holder);
  try {
    holder.setAttribute('popover', 'manual');
    holder.showPopover();
  } catch {
    // without the top layer the marks are still drawn, only not over a modal dialog
    holder.removeAttribute('popover');
  }
}

/** Takes the marks off. False when the page had already removed them, so that the picture may be without them. */
function removeInPage(arg: { attribute: string; token: string }): boolean {
  const holder = document.querySelector(`[${arg.attribute}="${arg.token}"]`);
  holder?.remove();
  return holder !== null;
}

/** The screenshot with the marks on the page for as long as it takes, and no longer. */
async function shootMarked(page: Page, layout: PictureLayout, file: string): Promise<boolean> {
  const mark = { attribute: MARK_ATTRIBUTE, token: randomUUID() };
  let kept = false;
  await page.evaluate(drawInPage, { ...mark, box: layout.box, line: layout.line });
  try {
    await page.screenshot({ path: file, clip: layout.clip, fullPage: true, timeout: SCREENSHOT_TIMEOUT_MS });
  } finally {
    kept = await page.evaluate(removeInPage, mark);
  }
  return kept;
}

/** A picture that nothing names is not left behind; one that was never written is no error. */
const dropFile = (file: string): Promise<void> => rm(file, { force: true }).catch(() => undefined);

/**
 * Saves the picture of one finding to `file` and says what is drawn on it. Null when there is nothing to mark, the element
 * is not on the page or the picture could not be taken, and then `file` is not there. The selector is page text: it only
 * ever finds the element.
 */
export async function takeFindingPicture(page: Page, finding: Target, file: string): Promise<Marks | null> {
  const wanted = wantedMarks(finding);
  if (!wanted || !finding.selector) return null;
  try {
    const measure = await page.locator(finding.selector).first().evaluate(measureInPage, undefined, { timeout: LOCATE_TIMEOUT_MS });
    const screenWidth = wanted.screenWidth ?? measure.screenWidth;
    const marks: Marks = wanted.line ? { box: wanted.box, edge: screenWidth } : { box: wanted.box };
    const layout = layoutOf({ ...measure, screenWidth }, marks);
    if (!layout) return null;
    if (await shootMarked(page, layout, file)) return marks;
  } catch {
    // the element was not found, or the page or the disk refused the picture
  }
  await dropFile(file);
  return null;
}

export interface PictureRun {
  page: Page;
  runDir: string;
  route: string;
  width: number;
  /** The key of the pass, of which each URL has its own: a picture file of one pass is never written by another. */
  pass: string;
  /** `-flows` for a flow pass, so that the file says which pass took it. */
  suffix: '' | '-flows';
  readMs: number;
  /** The page gave no answer within `readMs`: no further picture is taken. */
  onStall: () => void | Promise<void>;
  /** The pictures had used their time: the rest of the findings keep the screenshot of the page. */
  warn: (message: string) => void;
}

/** Layout findings first: a page with many accessibility nodes must not leave its sideways scroll without a picture. */
function pictureOrder(findings: RunOutcome['findings']): Array<{ finding: RunOutcome['findings'][number]; index: number }> {
  return findings
    .map((finding, index) => ({ finding, index }))
    .filter(({ finding }) => finding.selector !== undefined && finding.suppressedBy === undefined && wantedMarks(finding) !== null)
    .sort((a, b) => Number(a.finding.checkId !== 'overflow') - Number(b.finding.checkId !== 'overflow'));
}

/**
 * Names the picture files of one pass: the finding's id, a short hash of the pass, and a number from the second finding of
 * the pass with that id on. Only hex, digits and fixed words, so that no page or route text reaches a file name.
 */
function pictureNames(run: PictureRun): (finding: RawFinding) => string {
  const tag = createHash('sha1').update(run.pass).digest('hex').slice(0, 8);
  const used = new Map<string, number>();
  return (finding) => {
    const id = findingId(fingerprint(finding.checkId, run.route, finding.target));
    const nth = (used.get(id) ?? 0) + 1;
    used.set(id, nth);
    return `screenshots/${id}-${tag}${nth === 1 ? '' : `-${nth}`}@${run.width}${run.suffix}.png`;
  };
}

/** One picture, bounded by `readMs`. `stalled` when the page gave no answer: what still arrives of it is thrown away. */
async function boundedPicture(run: PictureRun, finding: Target, file: string): Promise<Marks | null | 'stalled'> {
  const work = takeFindingPicture(run.page, finding, file);
  try {
    return await bounded(work, run.readMs);
  } catch (e) {
    if (!(e instanceof ReadTimeout)) throw e;
    // the picture goes on in the page and may still be written; nothing will name that file
    void work.then((late) => (late ? dropFile(file) : undefined));
    return 'stalled';
  }
}

/**
 * The findings in the same order, each one that names an element with its own picture in place of the screenshot of the
 * page (D410). At most `MAX_CROPS` pictures from at most `MAX_ATTEMPTS` tries, each bounded by `readMs`, and no new one
 * once the step has used `BUDGET_READS` times that: a page that makes every picture fail cannot hold the pass.
 */
export async function addFindingPictures(findings: RunOutcome['findings'], run: PictureRun): Promise<RunOutcome['findings']> {
  const result = [...findings];
  const nameOf = pictureNames(run);
  const budgetMs = run.readMs * BUDGET_READS;
  const end = Date.now() + budgetMs;
  let taken = 0;
  for (const { finding, index } of pictureOrder(findings).slice(0, MAX_ATTEMPTS)) {
    if (taken >= MAX_CROPS) break;
    if (Date.now() >= end) {
      run.warn(`no more pictures of findings were taken: they had used ${budgetMs / 1000} s`);
      break;
    }
    const path = nameOf(finding);
    const marks = await boundedPicture(run, finding, join(run.runDir, path));
    if (marks === 'stalled') {
      await run.onStall();
      break;
    }
    if (!marks) continue;
    taken++;
    result[index] = { ...finding, evidence: { ...finding.evidence, screenshot: path, pictures: [{ path, viewport: run.width, ...marks }] } };
  }
  return result;
}
