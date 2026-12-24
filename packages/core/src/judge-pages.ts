/**
 * The judge input of a spec, made from what its page passes saved (D474): the page as a visitor first gets it, in a fresh
 * browser context, before any journey changed it. Nothing is loaded or captured for it, so a run's findings, evidence and
 * traces do not depend on it.
 */
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveSpecUrl, type Spec } from '@smokejumper/spec';
import type { JudgeInput, PageResult, SpecTarget } from './types';

export interface JudgePagesInput {
  targets: ReadonlyArray<Pick<SpecTarget, 'url' | 'viewports' | 'spec'>>;
  pages: readonly PageResult[];
  baseURL: string;
  runDir: string;
  /** why the spec of a target gets an input; undefined: it gets none */
  reasonFor: (spec: Spec) => JudgeInput['reason'] | undefined;
}

export interface JudgePages {
  inputs: JudgeInput[];
  /** one per spec with journeys that should have an input and whose widest page pass saved no picture or no text */
  warnings: string[];
}

/** Width and height of a PNG stand right after its signature and the header of its first chunk. */
const PNG_HEAD_BYTES = 24;
const PNG_HEIGHT_AT = 20;

/** The height a PNG file says it has; `undefined` when it cannot be read. */
export async function pngHeight(file: string): Promise<number | undefined> {
  const handle = await open(file, 'r').catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const head = Buffer.alloc(PNG_HEAD_BYTES);
    const { bytesRead } = await handle.read(head, 0, PNG_HEAD_BYTES, 0);
    return bytesRead === PNG_HEAD_BYTES ? head.readUInt32BE(PNG_HEIGHT_AT) : undefined;
  } finally {
    await handle.close();
  }
}

/** The slices of a page pass with the height they show together and, when the page itself scrolls, the height of the page. */
async function slicesOf(seen: PageResult, runDir: string): Promise<NonNullable<JudgeInput['narrow']>['slices']> {
  const screenshots = seen.screenshotParts;
  if (screenshots === undefined || screenshots.length === 0) return undefined;
  const heights = await Promise.all(screenshots.map((part) => pngHeight(join(runDir, part))));
  if (heights.some((height) => height === undefined)) return { screenshots };
  // slices that stop short of the page: the capture recorded where, and how high the page or the box is
  if (seen.slicesEnd !== undefined) return { screenshots, shown: seen.slicesEnd.at, of: seen.slicesEnd.of };
  const shown = (heights as number[]).reduce((sum, height) => sum + height, 0);
  // the full picture is of the document, so for a box that scrolls inside the page it says nothing of how long the box is
  const of = seen.innerScroller || seen.screenshotFull === undefined ? undefined : await pngHeight(join(runDir, seen.screenshotFull));
  return { screenshots, shown, ...(of === undefined ? {} : { of }) };
}

export async function judgeInputsFromPages({ targets, pages, baseURL, runDir, reasonFor }: JudgePagesInput): Promise<JudgePages> {
  const inputs: JudgeInput[] = [];
  const warnings: string[] = [];
  for (const { spec, url: targetUrl, viewports } of targets) {
    if (spec.frontmatter.invariants.length === 0 || viewports.length === 0) continue;
    const reason = reasonFor(spec);
    if (reason === undefined) continue;
    const width = Math.max(...viewports);
    const narrowWidth = Math.min(...viewports);
    const url = resolveSpecUrl(baseURL, targetUrl);
    // a pass saved the page's text only when the page landed on the app origin and not on the login page (D232, D141)
    const passAt = (at: number) => pages.find((p) => p.kind === 'page' && p.specId === spec.id && p.viewport === at && p.url === url);
    const seenAt = (at: number) => {
      const pass = passAt(at);
      return pass?.screenshot && pass.snapshot ? pass : undefined;
    };
    const wide = seenAt(width);
    if (wide === undefined) {
      // a spec with no journeys never had an input here without its page, and said nothing
      if (spec.frontmatter.flows.length > 0 && passAt(width) !== undefined) warnings.push(`judge input not saved for ${spec.id}: the page pass at ${width} px saved no picture or no text of its page`);
      continue;
    }
    const narrow = narrowWidth < width ? seenAt(narrowWidth) : undefined;
    const slices = narrow === undefined ? undefined : await slicesOf(narrow, runDir);
    inputs.push({
      specId: spec.id, route: spec.frontmatter.route, url, viewport: width, screenshot: wide.screenshot as string, snapshot: wide.snapshot as string, reason, firstVisit: true,
      ...(narrow === undefined ? {} : { narrow: { viewport: narrowWidth, screenshot: narrow.screenshot as string, ...(slices === undefined ? {} : { slices }) } }),
    });
  }
  return { inputs, warnings };
}
