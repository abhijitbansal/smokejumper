import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSpec } from '@smokejumper/spec';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { MAX_CROPS, takeFindingPicture } from '../src/finding-pictures';
import { runFlowPass, runPagePass, type RawFinding } from '../src/index';
import { links, stubCheck } from './page-pass-harness';

const RED = '#d50000';
const WHITE = '#ffffff';
const FILL = '#336699';
const HEAD = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>p</title>';
/** A block of one colour at a fixed place: no font decides where it is. */
const block = (id: string, left: number, top: number, width: number, height: number): string =>
  `<div id="${id}" style="position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;background:${FILL}"></div>`;
const page = (body: string, style = ''): string => `${HEAD}<style>body{margin:0;min-height:2000px;position:relative}${style}</style><body>${body}</body></html>`;
/** A script of the page that runs `then` once, when the first marks are put on it. */
const onMark = (then: string): string => `<script>new MutationObserver((records, observer) => {
  for (const mark of records.flatMap((r) => [...r.addedNodes])) if (mark.nodeName === 'SMOKEJUMPER-MARK') { ${then}; }
}).observe(document.documentElement, { childList: true });</script>`;

const PAGES: Record<string, string> = {
  '/wide': page(block('wide', 20, 300, 600, 50)),
  '/tall': page(block('tall', 20, 500, 100, 1200)),
  '/dark': page(block('t', 40, 300, 100, 50), 'body{background:#111}'),
  '/clipped': page(`<div style="position:absolute;left:0;top:300px;width:200px;height:50px;overflow:hidden">${block('long', 0, 0, 300, 50)}</div>`),
  '/shadow': page(`<x-card></x-card><script>customElements.define('x-card', class extends HTMLElement { connectedCallback() {
    this.attachShadow({ mode: 'open' }).innerHTML = '<button style="position:absolute;left:40px;top:300px;width:120px;height:40px;border:0;background:${FILL}"></button>';
  } });</script>`),
  '/dialog': page(`<dialog style="position:fixed;margin:0;left:0;top:0;width:300px;height:400px;padding:0;border:0">${block('t', 40, 300, 100, 50)}</dialog><script>document.querySelector('dialog').showModal()</script>`),
  '/fixed': page(`<div style="height:100vh"></div><div id="bar" style="position:fixed;left:20px;bottom:0;width:200px;height:40px;background:${FILL}"></div>`),
  '/hostile': page(`<div data-testid='a"}{ html{display:none} ' style="position:absolute;left:40px;top:300px;width:100px;height:50px;background:${FILL}"></div>`),
  '/hidden': page('<div id="gone" style="display:none">x</div>'),
  '/text': page(`<h1>Total</h1><p>Your order</p>${block('wide', 20, 300, 600, 50)}`),
  // the element's own measure never returns: the page is stuck from the moment its picture is asked for
  '/stuck': page(`${block('t', 40, 300, 100, 50)}<script>document.getElementById('t').getBoundingClientRect = () => { for (;;) {} };</script>`),
  '/nodes': page(Array.from({ length: 30 }, (_, i) => block(`n${i}`, 0, i * 30, 20, 20)).join('') + block('wide', 0, 1000, 600, 50)),
  '/p/1': page(block('t', 40, 300, 100, 50).replace(FILL, '#118844')),
  '/p/2': page(block('t', 40, 300, 100, 50).replace(FILL, '#884411')),
  '/twice': page(block('one', 40, 300, 100, 50) + block('two', 200, 300, 100, 50)),
  // a page that takes off whatever is added to it
  '/guarded': page(block('t', 40, 300, 100, 50) + block('u', 200, 300, 100, 50) + onMark('mark.remove()')),
  // the main thread is busy for 4 s from the moment the marks are on the page, longer than the 1 s a picture gets here
  '/slow-marks': page(block('wide', 20, 300, 600, 50) + onMark('for (const end = Date.now() + 4000; Date.now() < end; ) {}')),
  '/beacon': page(block('wide', 20, 300, 600, 50) + onMark("fetch('/hit')")),
};

const scroll = (selector: string): RawFinding => ({
  checkId: 'overflow', severity: 'high', gating: true, message: 'm', target: `page-scroll:${selector}`, selector, details: { kind: 'page-scroll', viewportWidth: 375 },
});
const clip = (selector: string): RawFinding => ({
  checkId: 'overflow', severity: 'high', gating: true, message: 'm', target: `clip:${selector}`, selector, details: { kind: 'clip', viewportWidth: 375 },
});
const axe = (selector: string, i = 0): RawFinding => ({
  checkId: 'a11y', severity: 'high', gating: true, message: 'm', target: `rule-${i} ${selector}`, selector, details: { ruleId: 'r' },
});

describe('the pictures of the findings', () => {
  let browser: Browser;
  let server: TestServer;
  let reader: Page;
  let hits = 0;

  beforeAll(async () => {
    browser = await connectBrowser();
    const routes = Object.fromEntries(Object.entries(PAGES).map(([path, html]) => [path, respond.html(html)]));
    routes['/hit'] = (req, res) => {
      hits++;
      respond.html('ok')(req, res);
    };
    routes['/strict'] = (req, res) => {
      res.setHeader('content-security-policy', "default-src 'none'");
      respond.html(page('<svg id="t" width="200" height="200" style="display:block"></svg>'))(req, res);
    };
    server = await startServer({ routes });
    reader = await browser.newPage();
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  /** The size of a PNG, the colour at each point, and how many pixels of it are the red of the marks. */
  const read = (file: string, points: Array<[number, number]> = []): Promise<{ width: number; height: number; at: string[]; red: number }> =>
    reader.evaluate(
      async ({ data, points }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, 0, image.width, image.height).data;
        const hex = (i: number): string => `#${[pixels[i], pixels[i + 1], pixels[i + 2]].map((v) => v!.toString(16).padStart(2, '0')).join('')}`;
        let red = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === 0xd5 && pixels[i + 1] === 0 && pixels[i + 2] === 0) red++;
        return { width: image.width, height: image.height, at: points.map(([x, y]) => hex((y * image.width + x) * 4)), red };
      },
      { data: readFileSync(file).toString('base64'), points },
    );

  const pass = async (path: string, findings: RawFinding[], over: { width?: number; fullPage?: boolean; readMs?: number } = {}) => {
    const runDir = await makeTempDir('sj-pic-');
    const width = over.width ?? 375;
    const result = await runPagePass({
      browser, route: path, url: `${server.url}${path}`, width, devServer: false, links, excludes: [], runDir, key: `p@${width}`,
      onContext: blockNonLoopback, timeouts: { networkIdleMs: 1500, settleMs: 0, ...(over.readMs === undefined ? {} : { readMs: over.readMs }) }, checks: [stubCheck({ findings })],
      ...(over.fullPage ? { fullPage: true } : {}),
    });
    const fileOf = (i: number): string => join(runDir, result.findings[i]!.evidence.screenshot!);
    return { ...result, runDir, fileOf };
  };

  it('shows an element that goes past the screen with a box round it and a line at the edge of the screen', async () => {
    const r = await pass('/wide', [scroll('#wide')]);
    const { evidence } = r.findings[0]!;
    expect(evidence.screenshot).toMatch(/^screenshots\/[0-9a-f]{12}-[0-9a-f]{8}@375\.png$/);
    expect(evidence.pictures).toEqual([{ path: evidence.screenshot, viewport: 375, box: true, edge: 375 }]);
    // the picture starts 145 px down: the element (50 px tall) stands in the middle of the 360 px
    const png = await read(r.fileOf(0), [[200, 152], [17, 180], [200, 180], [375, 5], [375, 16], [300, 5]]);
    expect([png.width, png.height]).toEqual([620, 360]);
    // the top and the left side of the box, the element inside it, a dash of the line, a gap of it, the page beside it
    expect(png.at).toEqual([RED, RED, FILL, RED, WHITE, WHITE]);
  });

  it('draws white round the red, so that the box is seen on a dark page', async () => {
    const r = await pass('/dark', [clip('#t')]);
    // left side of the box at x 36, and the element 50 px tall at y 300, so the picture starts at 145
    const png = await read(r.fileOf(0), [[35, 180], [37, 180], [41, 180]]);
    expect(png.at).toEqual([WHITE, RED, WHITE]);
    expect(r.findings[0]!.evidence.pictures?.[0]).not.toHaveProperty('edge');
  });

  it('starts 120 px above a very tall element and stops at 700 px', async () => {
    const r = await pass('/tall', [clip('#tall')]);
    const png = await read(r.fileOf(0), [[70, 117], [70, 130], [70, 690]]);
    expect([png.width, png.height]).toEqual([375, 700]);
    expect(png.at).toEqual([RED, FILL, FILL]);
  });

  it('draws the box round the whole element where an ancestor cuts it off', async () => {
    const r = await pass('/clipped', [clip('#long')]);
    // the parent is 200 px wide; the element is 300, so the right side of its box is at 300 to 304
    const png = await read(r.fileOf(0), [[302, 180]]);
    expect(png.at).toEqual([RED]);
  });

  it.each([
    ['inside a shadow root', '/shadow', 'x-card button'],
    ['in an open modal dialog', '/dialog', '#t'],
  ])('draws the box round an element %s', async (_name, path, selector) => {
    const r = await pass(path, [axe(selector)]);
    // both elements start at 40, 300: the left side of the box, a little under its top
    const png = await read(r.fileOf(0), [[37, 175]]);
    expect(r.findings[0]!.evidence.pictures?.[0]).toMatchObject({ box: true });
    expect(png.at).toEqual([RED]);
  });

  it('draws the box where a fixed bar is in the picture of a tall page', async () => {
    const r = await pass('/fixed', [axe('#bar')]);
    // the bar is at 772 to 812 of the page, so the picture of 360 px starts at 612
    const png = await read(r.fileOf(0), [[17, 180], [100, 180]]);
    expect(png.at).toEqual([RED, FILL]);
  });

  it('draws the box on a page whose security policy blocks style sheets', async () => {
    const r = await pass('/strict', [axe('#t')]);
    const png = await read(r.fileOf(0));
    expect(png.red).toBeGreaterThan(500);
  });

  it('shows the page with only the line when no element can be named', async () => {
    const r = await pass('/wide', [scroll('html')]);
    expect(r.findings[0]!.evidence.pictures?.[0]).toMatchObject({ box: false, edge: 375 });
    const png = await read(r.fileOf(0), [[375, 5], [17, 300]]);
    expect([png.width, png.height]).toEqual([620, 700]);
    expect(png.at).toEqual([RED, WHITE]);
    // the line is 4 px wide and dashed: far fewer red pixels than a box beside it would add
    expect(png.red).toBeLessThanOrEqual(4 * 700);
  });

  it.each([
    ['a finding of the whole page that is no sideways scroll', '/wide', 'html'],
    ['an element that is not shown', '/hidden', '#gone'],
    ['an element that is not there', '/wide', '#none'],
    ['a selector that is no selector', '/wide', '#a"}{ html{display:none}'],
    ['a selector with a backslash and a new line', '/wide', '[data-testid="a\\\n"]'],
  ])('keeps the screenshot of the page for %s', async (_name, path, selector) => {
    const r = await pass(path, [axe(selector)]);
    expect(r.findings[0]!.evidence.screenshot).toBe('screenshots/p@375.png');
    expect(r.findings[0]!.evidence).not.toHaveProperty('pictures');
    expect(r.warnings).toEqual([]);
  });

  it('draws the box round an element named by a selector full of quotes and braces', async () => {
    const r = await pass('/hostile', [axe('[data-testid="a\\"}{ html{display:none} "]')]);
    const png = await read(r.fileOf(0), [[37, 180], [100, 180]]);
    expect(png.at).toEqual([RED, FILL]);
  });

  it('shows no mark in the screenshot of the page or in the one of the whole page', async () => {
    const r = await pass('/wide', [scroll('#wide')], { fullPage: true });
    expect((await read(r.fileOf(0))).red).toBeGreaterThan(0);
    expect((await read(join(r.runDir, r.page.screenshot!))).red).toBe(0);
    expect((await read(join(r.runDir, r.page.screenshotFull!))).red).toBe(0);
  });

  it('saves the same page text whether or not a finding was pictured', async () => {
    const textOfPage = async (findings: RawFinding[]): Promise<string> => {
      const r = await pass('/text', findings);
      return readFileSync(join(r.runDir, r.page.snapshot!), 'utf8');
    };
    const pictured = await textOfPage([scroll('#wide')]);
    expect(pictured).toBe(await textOfPage([]));
    // control: it is the text of this page
    expect(pictured).toContain('Your order');
  });

  it(`gives the sideways scroll a picture first when there are more than ${MAX_CROPS} findings, and keeps their order`, async () => {
    const nodes = Array.from({ length: 30 }, (_, i) => axe(`#n${i}`, i));
    const r = await pass('/nodes', [...nodes, scroll('#wide')]);
    expect(r.findings.map((f) => f.selector)).toEqual([...nodes.map((n) => n.selector), '#wide']);
    const pictured = r.findings.filter((f) => f.evidence.pictures !== undefined).map((f) => f.selector);
    expect(pictured).toEqual([...nodes.slice(0, MAX_CROPS - 1).map((n) => n.selector), '#wide']);
  });

  it('leaves the page as it was: the same HTML, shadow root and scroll position, also when the picture cannot be written', async () => {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    try {
      const open = await context.newPage();
      await open.goto(`${server.url}/shadow`);
      await open.evaluate(() => window.scrollTo(0, 200));
      const state = (): Promise<string[]> =>
        open.evaluate(() => [document.documentElement.outerHTML, document.querySelector('x-card')!.shadowRoot!.innerHTML, `${scrollX} ${scrollY}`]);
      const before = await state();
      const dir = await makeTempDir('sj-pic-');
      expect(await takeFindingPicture(open, axe('x-card button'), join(dir, 'a.png'))).toEqual({ box: true });
      expect(await state()).toEqual(before);
      // a file under a file: the screenshot fails, and the marks still come off
      expect(await takeFindingPicture(open, axe('x-card button'), join(dir, 'a.png', 'b.png'))).toBeNull();
      expect(await state()).toEqual(before);
    } finally {
      await context.close();
    }
  });

  /** A flow pass over one page of this file, with one finding of a listener check. */
  const flowPass = async (name: string, finding: RawFinding, readMs?: number, checked = 'flows:\n  - id: f\n    steps: [Look]\n') => {
    const spec = parseSpec(`---\nroute: /${name}\npurpose: p\n${checked}status: approved\n---\n`, `/r/specs/${name}.md`, '/r').spec;
    const runDir = await makeTempDir('sj-pic-');
    const listener = { ...stubCheck({ id: 'console', findings: [finding] }), listener: true };
    const result = await runFlowPass({
      browser, spec, baseURL: server.url, width: 375, checks: [listener], devServer: false, links, excludes: [], runDir, key: `${name}@375-flows`,
      onContext: blockNonLoopback, timeouts: { networkIdleMs: 1500, settleMs: 0, ...(readMs === undefined ? {} : { readMs }) },
      captureJudgeInputs: true,
      flows: { run: async () => ({ specId: name, route: `/${name}`, flowId: 'f', viewport: 375, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 }) },
    });
    return { ...result, runDir };
  };

  it('keeps the screenshot of the page, and says so, when the page gets stuck while its picture is taken', async () => {
    const r = await pass('/stuck', [axe('#t')], { readMs: 1000 });
    expect(r.findings[0]!.evidence).toMatchObject({ screenshot: 'screenshots/p@375.png' });
    expect(r.findings[0]!.evidence).not.toHaveProperty('pictures');
    expect(r.warnings).toEqual(['the page did not answer a read within 1 s (a picture of a finding); it was closed and its other reads were skipped']);
  });

  it('does not wait for ever for a picture in a flow pass either', async () => {
    const r = await flowPass('stuck', axe('#t'), 1000);
    expect(r.findings[0]!.evidence).not.toHaveProperty('pictures');
    expect(r.warnings).toContain('a picture of a finding was not taken: the page gave no answer within 1 s');
  });

  // with no flows the page is not loaded again before the judge's input is saved: it is the page the picture was taken on
  it('saves no mark in what the judge would see, after the pictures of a flow pass', async () => {
    const r = await flowPass('wide', scroll('#wide'), undefined, 'invariants: [It reads well]\n');
    expect(r.judgeInputs).toHaveLength(1);
    expect((await read(join(r.runDir, r.judgeInputs[0]!.screenshot))).red).toBe(0);
    // control: the finding's own picture of the same pass has the marks
    expect((await read(join(r.runDir, r.findings[0]!.evidence.screenshot!))).red).toBeGreaterThan(0);
  });

  it('gives two URLs of one route a picture file each, so that each card shows its own page', async () => {
    const runDir = await makeTempDir('sj-pic-');
    const visit = (path: string, key: string) =>
      runPagePass({
        browser, route: '/p/[id]', url: `${server.url}${path}`, width: 375, devServer: false, links, excludes: [], runDir, key,
        onContext: blockNonLoopback, timeouts: { networkIdleMs: 1500, settleMs: 0 }, checks: [stubCheck({ findings: [clip('#t')] })],
      });
    const [one, two] = await Promise.all([visit('/p/1', 'p-id@375'), visit('/p/2', 'p-id-v0a1b2c@375')]);
    const colourOfElement = async (result: typeof one): Promise<string[]> => (await read(join(runDir, result.findings[0]!.evidence.screenshot!), [[90, 180]])).at;
    expect(await colourOfElement(one)).toEqual(['#118844']);
    expect(await colourOfElement(two)).toEqual(['#884411']);
  });

  it('gives two findings of one pass with one fingerprint a picture file each', async () => {
    const same = (selector: string): RawFinding => ({ ...axe(selector), target: 'rule one' });
    const r = await pass('/twice', [same('#one'), same('#two')]);
    // the left side of each box, at x 36 and at x 196
    expect((await read(r.fileOf(0), [[37, 180], [197, 180]])).at).toEqual([RED, WHITE]);
    expect((await read(r.fileOf(1), [[37, 180], [197, 180]])).at).toEqual([WHITE, RED]);
  });

  it('keeps no file of a picture whose marks the page took off', async () => {
    const r = await pass('/guarded', [axe('#t'), axe('#u', 1)]);
    expect(readdirSync(join(r.runDir, 'screenshots'))).toEqual(['p@375.png']);
    expect(r.findings.map((f) => f.evidence.screenshot)).toEqual(['screenshots/p@375.png', 'screenshots/p@375.png']);
  });

  it('saves no judge screenshot after a picture of a flow pass ran out of time, and says why', async () => {
    const r = await flowPass('slow-marks', scroll('#wide'), 1000, 'invariants: [It reads well]\n');
    expect(r.judgeInputs).toEqual([]);
    expect(existsSync(join(r.runDir, 'screenshots/slow-marks-judge.png'))).toBe(false);
    expect(r.warnings).toContain('judge input not saved for slow-marks: a picture of a finding ran out of time');
  });

  /** The request URLs a pass wrote down, as paths. */
  const logged = (runDir: string, key: string): string[] =>
    (JSON.parse(readFileSync(join(runDir, `requests/${key}.json`), 'utf8')) as Array<{ url: string }>).map((e) => new URL(e.url).pathname);

  it.each([
    ['page', async () => ({ ...(await pass('/beacon', [scroll('#wide')])), key: 'p@375' })],
    ['flow', async () => ({ ...(await flowPass('beacon', scroll('#wide'))), key: 'beacon@375-flows' })],
  ])('writes the request log of a %s pass as it stood before the pictures', async (_name, visit) => {
    const before = hits;
    const r = await visit();
    // control: taking the picture did make the page send the request
    expect(hits).toBe(before + 1);
    expect(logged(r.runDir, r.key)).toEqual(['/beacon']);
  });

  it.each([
    ['page', async () => ({ ...(await pass('/wide', [scroll('#wide')])), trace: 'traces/p@375.zip' })],
    ['flow', async () => ({ ...(await flowPass('wide', scroll('#wide'))), trace: 'traces/wide@375-flows.zip' })],
  ])('keeps the marks out of the trace of a %s pass', async (_name, visit) => {
    const r = await visit();
    const recorded = execFileSync('unzip', ['-p', join(r.runDir, r.trace)], { maxBuffer: 1 << 26 }).toString('latin1');
    expect(recorded).not.toMatch(/smokejumper-mark/i);
    // control: the trace holds the page, and the pass did take a picture of it
    expect(recorded).toContain('"wide"');
    expect(r.findings[0]!.evidence.pictures).toHaveLength(1);
  });

  it('gives a flow pass the same pictures, in files of its own', async () => {
    const r = await flowPass('wide', scroll('#wide'));
    const { runDir } = r;
    const { evidence } = r.findings[0]!;
    expect(evidence.screenshot).toMatch(/^screenshots\/[0-9a-f]{12}-[0-9a-f]{8}@375-flows\.png$/);
    expect(evidence.pictures).toEqual([{ path: evidence.screenshot, viewport: 375, box: true, edge: 375 }]);
    expect(existsSync(join(runDir, evidence.screenshot!))).toBe(true);
    expect((await read(join(runDir, r.page.screenshot!))).red).toBe(0);
  });
});
