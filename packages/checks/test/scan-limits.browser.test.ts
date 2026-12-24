/**
 * The `layout` and `overflow` scans run in the page's own world: the page decides how large they are and what they answer. So
 * each scan stops after its time, looks at so many boxes and no more, and its answer is read with limits (D434).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond } from '../../../test/helpers/static-server';
import { layout, overflow } from '../src/index';
import { createEnv, type Env } from './helpers';

const html = (body: string, style = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title><style>body{margin:0;font:16px/1.5 sans-serif}${style}</style></head><body>${body}</body></html>`;

/** Every look at the clock finds that 4 s have passed, so a scan is out of its time after a few elements on any machine. */
const FAST_CLOCK = '<script>let now = 0; performance.now = () => (now += 4000);</script>';
/** Elements for a scan to go through first; they take no room, so a page stays too short to scroll. */
const LINES = `<div style="height:0;overflow:hidden">${'<p>A line</p>'.repeat(10)}</div>`;

const BANNER_STYLE = '.space{height:680px}main button{display:block;margin-left:20px;height:40px}.banner{position:fixed;left:0;right:0;bottom:0;height:160px;background:#222}';
const banner = (before: string) => html(`<main>${before}<div class="space"></div><button type="button">Start a project</button></main><div class="banner"></div>`, BANNER_STYLE);

const clipped = (before: string) => html(`${before}<div class="cut">A sentence that is far too long for so narrow a box</div>`, '.cut{overflow:hidden;width:100px;white-space:nowrap}');

/** `count` fixed boxes with nothing under them, then the banner over the button. */
const boxes = (count: number) =>
  html(
    `<main><div class="space"></div><button type="button">Start a project</button></main>${'<div class="dot"></div>'.repeat(count)}<div class="banner"></div>`,
    `${BANNER_STYLE}.dot{position:fixed;left:0;top:200px;width:40px;height:40px;background:#888}`,
  );

/** The page puts its own answer in place of what the scan of `layout` gathered. */
const FORGED = '<script>Array.prototype.flatMap = function () { return [{ rule: "covered", selector: { length: 1 }, ignoreIdx: -1, covered: ["x"], count: 1 }]; };</script>';
const LONG = 'b'.repeat(5000);

const PAGES: Record<string, string> = {
  'late-layout': banner(`${FAST_CLOCK}${LINES}`),
  'late-overflow': clipped(`${FAST_CLOCK}${LINES}`),
  'in-time-layout': banner(LINES),
  'in-time-overflow': clipped(LINES),
  'boxes-49': boxes(49),
  'boxes-50': boxes(50),
  'many-lines': html(`<div class="tall">${'a\n'.repeat(150_000)}</div><div class="next">Next</div>`, '.tall{height:20px;white-space:pre;font:2px/2px monospace}.next{height:600000px}'),
  forged: html(FORGED),
  'long-banner': banner('').replace('class="banner"', `id="${LONG}"`).replace('.banner{', `#${LONG}{`),
  'long-clip': clipped('').replace('class="cut"', `class="cut" data-testid="${LONG}"`),
};

describe('the limits of the in-page scans', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({ routes: Object.fromEntries(Object.entries(PAGES).map(([name, page]) => [`/limits/${name}.html`, respond.html(page)])) });
  });
  afterAll(() => env.close());

  const run = (name: string, check = layout) => env.run({ path: `/limits/${name}.html`, width: 375, checks: [check] });

  it.each([
    ['layout', layout, 5, 'covered:div.banner'],
    ['overflow', overflow, 10, 'clip:div.cut:nth-of-type(2)'],
  ])('%s stops a scan after its time, says so and counts as partial', async (name, check, seconds, target) => {
    const late = await run(`late-${name}`, check);
    expect(late.findings).toEqual([]);
    expect(late.warnings).toEqual([`${name} stopped after ${seconds} s and examined part of the page only`]);
    expect(late.page.capped).toEqual([name]);
    // the same page with a true clock: the silence above was the clock's
    expect((await run(`in-time-${name}`, check)).findings.map((f) => f.target)).toEqual([target]);
  });

  it('looks under 50 boxes, and says when a page has more', async () => {
    const within = await run('boxes-49');
    expect([within.findings.map((f) => f.target), within.page.capped]).toEqual([['covered:div.banner:nth-of-type(50)'], undefined]);
    const beyond = await run('boxes-50');
    expect([beyond.findings, beyond.page.capped]).toEqual([[], ['layout']]);
  });

  it('measures a text of very many lines', async () => {
    const r = await run('many-lines');
    expect(r.warnings.filter((w) => w.includes('could not read'))).toEqual([]);
    expect(r.findings.map((f) => [f.details?.['ruleId'], f.selector])).toEqual([['spills', 'div.tall:nth-of-type(1)']]);
  });

  it('does not take an answer of another shape', async () => {
    const r = await run('forged');
    expect(r.findings).toEqual([]);
    expect(r.warnings).toEqual(['layout could not read the page: the page gave an answer of another shape']);
    expect(r.page.capped).toEqual(['layout']);
  });

  it.each([
    ['layout', layout, 'long-banner'],
    ['overflow', overflow, 'long-clip'],
  ])('%s cuts a selector that a page made very long', async (_name, check, page) => {
    const [finding, ...rest] = (await run(page, check)).findings;
    expect(rest).toEqual([]);
    expect(finding!.selector!.length).toBeLessThanOrEqual(1100);
    expect(finding!.target.length).toBeLessThanOrEqual(1100);
    expect(finding!.message.length).toBeLessThanOrEqual(1300);
  });
});
