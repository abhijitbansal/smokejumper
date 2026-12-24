/** The judge input of a spec from what its page passes saved: the page as a visitor first gets it, before any journey (D474). */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSpec } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { judgeInputsFromPages } from '../src/judge-pages';
import type { JudgeInput, PageResult } from '../src/types';

const BASE = 'http://127.0.0.1:3000';
const URL_OF_CART = `${BASE}/cart`;
const INVARIANTS = 'invariants:\n  - The cart lists what was added\n';
const FLOWS = 'flows:\n  - id: empty\n    steps: [Click Remove]\n';

const cart = (yaml = `${FLOWS}${INVARIANTS}`) => parseSpec(`---\nroute: /cart\npurpose: p\n${yaml}status: approved\n---\n`, '/r/specs/cart.md', '/r').spec;
const target = (spec = cart(), viewports = [375, 1440]) => ({ url: '/cart', viewports, spec });

const page = (width: number, over: Partial<PageResult> = {}): PageResult => ({
  route: '/cart', url: URL_OF_CART, viewport: width, specId: 'cart', kind: 'page', status: 200, durationMs: 1, metrics: {},
  screenshot: `screenshots/cart@${width}.png`, snapshot: `snapshots/cart@${width}.yml`, ...over,
});

/** The first bytes of a PNG of a size: what a reader of its size needs. */
const png = (width: number, height: number): Buffer => {
  const head = Buffer.alloc(24);
  head.write('\x89PNG\r\n\x1a\n', 'latin1');
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return head;
};

async function runFolder(files: Record<string, number>): Promise<string> {
  const dir = await makeTempDir('sj-judge-pages-');
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  for (const [name, height] of Object.entries(files)) await writeFile(join(dir, 'screenshots', name), png(375, height));
  return dir;
}

const PARTS = ['screenshots/cart@375-part1.png', 'screenshots/cart@375-part2.png', 'screenshots/cart@375-part3.png'];
const SLICED = { screenshotFull: 'screenshots/cart@375-full.png', screenshotParts: PARTS };
const HEIGHTS = { 'cart@375-full.png': 9000, 'cart@375-part1.png': 1200, 'cart@375-part2.png': 1200, 'cart@375-part3.png': 1200 };

const inputs = async (over: Partial<Parameters<typeof judgeInputsFromPages>[0]> = {}) =>
  judgeInputsFromPages({ targets: [target()], pages: [page(375), page(1440)], baseURL: BASE, runDir: await runFolder({}), reasonFor: () => 'no model', ...over });

const WIDE: JudgeInput = {
  specId: 'cart', route: '/cart', url: URL_OF_CART, viewport: 1440,
  screenshot: 'screenshots/cart@1440.png', snapshot: 'snapshots/cart@1440.yml', reason: 'no model', firstVisit: true,
};

describe('the judge input made from the page passes', () => {
  it('is the widest and the narrowest first visit of a spec with journeys', async () => {
    expect(await inputs()).toEqual({ inputs: [{ ...WIDE, narrow: { viewport: 375, screenshot: 'screenshots/cart@375.png' } }], warnings: [] });
  });

  it('gives the narrow picture its slices, how much they show and how high the page is', async () => {
    const made = await inputs({ pages: [page(375, SLICED), page(1440)], runDir: await runFolder(HEIGHTS) });
    expect(made.inputs[0]?.narrow).toEqual({ viewport: 375, screenshot: 'screenshots/cart@375.png', slices: { screenshots: PARTS, shown: 3600, of: 9000 } });
  });

  it('says no height for slices of a box that scrolls inside the page: the full picture is not of the box', async () => {
    const made = await inputs({ pages: [page(375, { ...SLICED, innerScroller: true }), page(1440)], runDir: await runFolder(HEIGHTS) });
    expect(made.inputs[0]?.narrow?.slices).toEqual({ screenshots: PARTS, shown: 3600 });
  });

  it.each([
    ['a page', {}],
    ['a box that scrolls inside the page', { innerScroller: true as const }],
  ])('says where the slices of %s stop and how high it is, as the capture recorded it', async (_name, over) => {
    const made = await inputs({ pages: [page(375, { ...SLICED, ...over, slicesEnd: { at: 12_000, of: 15_000 } }), page(1440)], runDir: await runFolder(HEIGHTS) });
    expect(made.inputs[0]?.narrow?.slices).toEqual({ screenshots: PARTS, shown: 12_000, of: 15_000 });
  });

  it('lists the slices without sizes when a picture of them cannot be read', async () => {
    const made = await inputs({ pages: [page(375, SLICED), page(1440)] });
    expect(made.inputs[0]?.narrow?.slices).toEqual({ screenshots: PARTS });
  });

  it('has one picture and no slices for a run at one width', async () => {
    const made = await inputs({ targets: [target(cart(), [1440])], pages: [page(1440, { screenshotParts: ['screenshots/cart@1440-part1.png'] })] });
    expect(made).toEqual({ inputs: [WIDE], warnings: [] });
  });

  it('carries the reason the judge of the run gave, and makes none where there is none', async () => {
    expect((await inputs({ reasonFor: () => 'budget' })).inputs.map((i) => i.reason)).toEqual(['budget']);
    expect(await inputs({ reasonFor: () => undefined })).toEqual({ inputs: [], warnings: [] });
  });

  const UNSAVED = 'judge input not saved for cart: the page pass at 1440 px saved no picture or no text of its page';

  it('names a spec with journeys whose page was not saved, and stays silent for one without', async () => {
    // a page that did not land where it should has no saved text
    const pages = [page(375), page(1440, { snapshot: undefined })];
    expect(await inputs({ pages })).toEqual({ inputs: [], warnings: [UNSAVED] });
    expect(await inputs({ targets: [target(cart(INVARIANTS))], pages })).toEqual({ inputs: [], warnings: [] });
  });

  it('leaves out a narrow picture of a page that did not land where it should', async () => {
    const made = await inputs({ pages: [page(375, { snapshot: undefined }), page(1440)] });
    expect(made.inputs).toEqual([WIDE]);
  });

  it('makes nothing for a spec with nothing to judge, or with no page pass at all', async () => {
    expect(await inputs({ targets: [target(cart(FLOWS))] })).toEqual({ inputs: [], warnings: [] });
    expect(await inputs({ targets: [target(cart(), [])] })).toEqual({ inputs: [], warnings: [] });
  });

  // a page that was left out (excluded, or redirected into it) has no entry at all, and its own warning says why
  it('does not take the pass of the journeys for a page pass, and says nothing of a page that was never passed', async () => {
    const made = await inputs({ pages: [page(1440, { kind: 'flows' })] });
    expect(made).toEqual({ inputs: [], warnings: [] });
  });
});
