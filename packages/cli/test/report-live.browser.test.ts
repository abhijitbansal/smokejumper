/** The page of `report --live` in a browser (D413): choose, Save, Undo, and what another page on this computer can do with it. */
import { spawn, type ChildProcess } from 'node:child_process';
import diagnostics from 'node:diagnostics_channel';
import { readdir, readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import type { LiveServer } from '../src/live/server';
import { cliBin, latestRun, page as sitePage, runCli, tempProject, configYaml } from './helpers';
import { ignoreText, liveReport, liveRun, startLive, tokenOf, writeIgnore, type LiveRun } from './live-shared';
import { tinyPng } from './report-fixture';
import { ID_A, ID_B } from '../../report/test/members-shared';

const PICTURES = ['a@375', 'b@1440', 'own-a@375', 'own-b@1440', 'abc123def456@375', 'products@375'];
const pictures = (): Record<string, Buffer> => Object.fromEntries(PICTURES.map((name) => [`screenshots/${name}.png`, tinyPng()]));
const SAY = '#findings .lv-say';
const CARD_A = `#findings [data-finding="${ID_A}"]`;

let browser: Browser;
const contexts: BrowserContext[] = [];
const servers: Array<LiveServer | TestServer> = [];
const children: ChildProcess[] = [];

beforeAll(async () => {
  browser = await connectBrowser();
});
afterEach(async () => {
  await Promise.all(contexts.splice(0).map((c) => c.close()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
  // only what this file started; each test that expects a clean end waits for it itself
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL');
});
afterAll(() => browser.close());

async function newPage(options: { width?: number; height?: number; mode?: 'night' } = {}): Promise<{ page: Page; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: options.height ?? 800 }, colorScheme: 'light' });
  contexts.push(context);
  await blockNonLoopback(context);
  if (options.mode !== undefined) await context.addInitScript((m) => { try { localStorage.setItem('sj-report-mode', m); } catch { /* storage refused */ } }, options.mode);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.stack ?? String(e)));
  return { page, errors };
}

async function livePage(value: Report = liveReport(), options: Parameters<typeof newPage>[0] = {}, before?: (run: LiveRun) => Promise<void>) {
  const run = await liveRun(value, pictures());
  await before?.(run);
  const server = await startLive(run);
  servers.push(server);
  const opened = await newPage(options);
  await opened.page.goto(`${server.url}#findings`);
  await opened.page.locator(SAY).waitFor({ state: 'attached' });
  return { ...opened, run, server };
}

const entriesOf = async (run: LiveRun): Promise<Array<{ id: string; scope: string; reason: string }>> => (JSON.parse((await ignoreText(run)) ?? '{"entries":[]}') as { entries: [] }).entries;
const savedIds = async (run: LiveRun): Promise<string[]> => (await entriesOf(run)).map((e) => e.id);
const textOf = async (page: Page, selector: string): Promise<string> => (await page.locator(selector).innerText()).replace(/\s+/g, ' ').trim();

async function choose(page: Page, what: 'page' | 'all' = 'page', card = CARD_A): Promise<void> {
  await page.locator(`${card} [data-ig="open"]`).click();
  await page.locator(`${card} [data-ig="${what}"]`).click();
}

async function save(page: Page, reason = 'vendor script'): Promise<void> {
  await page.locator('#ig-reason').fill(reason);
  await page.locator('[data-lv="save"]').click();
}

describe('Save', () => {
  it('writes the file, says where and when it counts, marks the card and clears the choice', async () => {
    const { page, run, errors } = await livePage();
    await choose(page);
    await save(page);
    await expect.poll(() => textOf(page, SAY)).toBe(`1 finding saved to ${run.ignoreFile}. This takes effect with the next run. Commit the file.`);
    expect(await entriesOf(run)).toMatchObject([{ id: ID_A, scope: 'page', reason: 'vendor script' }]);
    expect(await textOf(page, `${CARD_A} [data-lv-card]`)).toBe('Ignored from the next run. Reason: vendor script Undo');
    expect([await page.locator('[data-ig-bar]').isVisible(), await page.locator(`${CARD_A} [data-ignore]`).isVisible()]).toEqual([false, false]);
    expect(await page.evaluate(() => document.activeElement?.className)).toBe('lv-say');
    expect(await page.locator(SAY).getAttribute('aria-live')).toBe('polite');
    expect(errors).toEqual([]);
  });

  it('saves an everywhere choice for every page of the card', async () => {
    const { page, run } = await livePage();
    await choose(page, 'all');
    await save(page);
    await expect.poll(() => savedIds(run)).toEqual([ID_A]);
    await expect.poll(() => textOf(page, `${CARD_A} [data-lv-card]`)).toBe('Ignored from the next run, on every page. Reason: vendor script Undo');
  });

  it('does nothing with no reason', async () => {
    const { page, run } = await livePage();
    await choose(page);
    expect(await page.locator('[data-lv="save"]').getAttribute('aria-disabled')).toBe('true');
    await page.locator('[data-lv="save"]').click({ force: true });
    await page.locator('#ig-reason').fill('   ');
    await page.locator('#ig-reason').press('Enter');
    expect([await ignoreText(run), await page.locator('[data-ig-bar]').isVisible()]).toEqual([null, true]);
  });

  it('shows a refusal of the server in its own words and keeps the choice and the reason', async () => {
    const { page, run } = await livePage(liveReport(), {}, async (r) => writeIgnore(r, '{ not json'));
    await choose(page);
    await save(page, 'kept');
    await expect.poll(() => textOf(page, SAY)).toContain(`${run.ignoreFile} is not JSON`);
    expect([await page.locator('#ig-reason').inputValue(), await page.locator('[data-ig-count]').innerText(), await ignoreText(run)]).toEqual(['kept', '1 finding chosen', '{ not json']);
  });

  it('says the server does not answer when it has stopped, and keeps what was typed', async () => {
    const { page, server } = await livePage();
    await choose(page);
    await server.close();
    servers.splice(servers.indexOf(server), 1);
    await save(page, 'kept');
    await expect.poll(() => textOf(page, SAY)).toBe('The server did not answer. Check that smokejumper report --live is still running, then try again.');
    expect(await page.locator('#ig-reason').inputValue()).toBe('kept');
  });

  it('writes a hostile reason and server text as text only', async () => {
    const { page, run, errors } = await livePage();
    await choose(page);
    await save(page, '<img src=x onerror=alert(1)>');
    await expect.poll(() => savedIds(run)).toEqual([ID_A]);
    await expect.poll(() => textOf(page, `${CARD_A} [data-lv-card]`)).toContain('<img src=x onerror=alert(1)>');
    expect([await page.locator(`${CARD_A} [data-lv-card] img`).count(), errors]).toEqual([0, []]);
  });
});

describe('Undo and a page opened again', () => {
  it('takes the entry out of the file and gives the Ignore button back', async () => {
    const { page, run, errors } = await livePage();
    await choose(page);
    await save(page);
    await page.locator(`${CARD_A} [data-lv="undo"]`).click();
    await expect.poll(() => textOf(page, SAY)).toBe(`1 entry removed from ${run.ignoreFile}. This takes effect with the next run. Commit the file.`);
    expect([await savedIds(run), await page.locator(`${CARD_A} [data-lv-card]`).isVisible()]).toEqual([[], false]);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Ignore');
    expect(errors).toEqual([]);
  });

  it('shows the saved state after a reload, for the page on screen only', async () => {
    const { page, run } = await livePage();
    await choose(page);
    await save(page);
    await expect.poll(() => savedIds(run)).toEqual([ID_A]);
    await page.reload();
    await expect.poll(() => page.locator(`${CARD_A} [data-lv-card]`).isVisible()).toBe(true);
    // the other page of the same card is not ignored
    await page.goto(`${page.url().split('#')[0]}#findings?route=/b`);
    await expect.poll(() => page.locator(`${CARD_A} [data-lv-card]`).isVisible()).toBe(false);
    expect(await page.locator(`${CARD_A} [data-ignore]`).isVisible()).toBe(true);
    expect(await savedIds(run)).not.toContain(ID_B);
  });

  it('offers Undo for a finding that this run already ignored from the file, on a page with nothing left to ignore', async () => {
    const base = liveReport();
    const ignored = { status: 'suppressed' as const, gating: false, suppression: { pattern: ID_A, reason: 'from before', by: 'file' as const } };
    const findings = base.findings.filter((f) => f.id === ID_A || f.id === ID_B).map((f) => ({ ...f, ...ignored }));
    const entry = { id: ID_A, scope: 'everywhere', key: 'e'.repeat(64), check: 'failed-requests', message: 'm', reason: 'from before', addedAt: '2026-12-01T00:00:00.000Z' };
    const { page, run, errors } = await livePage({ ...base, findings }, {}, async (r) => writeIgnore(r, JSON.stringify({ version: 1, entries: [entry] })));
    await page.locator('#f-sup').check();
    expect(await textOf(page, `${CARD_A} [data-lv-card]`)).toBe('Ignored from the next run, on every page. Reason: from before Undo');
    await page.locator(`${CARD_A} [data-lv="undo"]`).click();
    await expect.poll(() => savedIds(run)).toEqual([]);
    await expect.poll(() => page.locator(`${CARD_A} [data-lv-card]`).isVisible()).toBe(false);
    expect([await textOf(page, SAY), errors]).toEqual([`1 entry removed from ${run.ignoreFile}. This takes effect with the next run. Commit the file.`, []]);
  });
});

describe('the live page on a keyboard, a phone and at night', () => {
  it('is used with keys alone, from the Ignore button to the saved message', async () => {
    const { page, run } = await livePage();
    await page.locator(`${CARD_A} [data-ig="open"]`).focus();
    await page.keyboard.press('Enter');
    await page.locator(`${CARD_A} [data-ig="page"]`).focus();
    await page.keyboard.press('Enter');
    await page.locator('#ig-reason').focus();
    await page.keyboard.type('keys only');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Save');
    await page.keyboard.press('Enter');
    await expect.poll(() => savedIds(run)).toEqual([ID_A]);
    await expect.poll(() => page.evaluate(() => document.activeElement?.className)).toBe('lv-say');
    await page.locator(`${CARD_A} [data-lv="undo"]`).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => savedIds(run)).toEqual([]);
  });

  it('fits 390 px at Night, with the bar, the message and the card state inside the screen', async () => {
    const { page, run, errors } = await livePage(liveReport(), { width: 390, height: 844, mode: 'night' });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await choose(page);
    await page.locator('#ig-reason').fill('a reason long enough to need more than one line of a phone screen, so that it is seen to wrap');
    expect([await page.evaluate(() => document.documentElement.getAttribute('data-mode')), await overflow()]).toEqual(['night', 0]);
    await expect.poll(() => page.locator('[data-lv="save"]').isVisible()).toBe(true);
    await page.locator('[data-lv="save"]').click();
    await expect.poll(() => savedIds(run)).toEqual([ID_A]);
    await expect.poll(() => textOf(page, SAY)).toContain('finding saved to');
    expect([await overflow(), errors]).toEqual([0, []]);
  });

  it('has no accessibility violation with a saved card and a choice open', async () => {
    const { page } = await livePage();
    await choose(page);
    await save(page);
    await expect.poll(() => textOf(page, SAY)).toContain('saved');
    await choose(page, 'page', `#findings [data-finding="ddddddddddd4"]`);
    // evaluated over the protocol, which the page's policy does not stop
    await page.evaluate(await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'));
    const violations = await page.evaluate(async () => {
      const axe = (window as unknown as { axe: { run(context: string, options: object): Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[] }> }> }> } }).axe;
      const result = await axe.run('#findings', { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return result.violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    });
    expect(violations).toEqual([]);
  });

  it('serves the pictures and request logs of the run, and names a trace without a link to it', async () => {
    const { page, errors } = await livePage();
    await page.locator(`${CARD_A} details summary`, { hasText: 'Show the picture' }).first().click();
    await expect.poll(() => page.locator(`${CARD_A} img`).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    expect(await page.locator('a[href^="traces/"]').count()).toBe(0);
    expect(await textOf(page, CARD_A)).toContain('trace (open it from the run folder)');
    expect(errors).toEqual([]);
  });
});

/** A page of another server on this computer that knows the whole address and even the token, and tries every way a page has. */
const HOSTILE = (target: string, token: string): string => {
  const body = JSON.stringify({ action: 'save', reason: 'hostile', ignore: [{ id: ID_A, everywhere: false }] });
  const [name, value] = [`${body.slice(0, -1)},"x":"`, '"}'];
  // each form has a frame of its own: a second navigation of one frame would cancel the first
  return sitePage(`
    <form id="f" method="post" action="${target}api/ignores" enctype="text/plain" target="sink-f"><input name='${name}' value='${value}'></form>
    <form id="g" method="post" action="${target}api/ignores" target="sink-g"><input name="action" value="save"></form>
    <iframe name="sink-f" title="sink f"></iframe><iframe name="sink-g" title="sink g"></iframe><iframe id="framed" title="framed" src="${target}"></iframe>
    <script>
      const url = ${JSON.stringify(`${target}api/ignores`)};
      const body = ${JSON.stringify(body)};
      const tried = [
        fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Smokejumper-Token': ${JSON.stringify(token)} }, body }),
        fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body }),
        fetch(url, { method: 'POST', mode: 'no-cors', body: new Blob([body], { type: 'application/json' }) }),
        fetch(url, { headers: { 'X-Smokejumper-Token': ${JSON.stringify(token)} } }),
        fetch(${JSON.stringify(target)}),
      ];
      document.getElementById('f').submit();
      document.getElementById('g').submit();
      Promise.allSettled(tried).then((all) => { window.results = all.map((r) => r.status === 'fulfilled' ? r.value.type : 'rejected'); });
    </script>`);
};

describe('a page of another server on this computer', () => {
  it('that knows the address and the token changes nothing and reads nothing', async () => {
    const run = await liveRun(liveReport(), pictures());
    const server = await startLive(run);
    servers.push(server);
    const hostile = await startServer({ routes: { '/': respond.html(HOSTILE(server.url, await tokenOf(server))) } });
    servers.push(hostile);
    const { page } = await newPage();
    // what reached this server and how it was answered, seen on the server's side: the browser hides the answers from the page
    const reached: string[] = [];
    const watch = (message: unknown): void => {
      const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
      const { headers, method } = request;
      if (headers.host !== `127.0.0.1:${server.port}`) return;
      const from = headers.origin === hostile.url.replace(/\/$/, '') ? 'the hostile page' : String(headers.origin);
      const type = String(headers['content-type']).split(';')[0];
      response.once('finish', () => reached.push(`${method} ${type} from ${from}, ${headers['sec-fetch-site']}: ${response.statusCode}`));
    };
    diagnostics.subscribe('http.server.request.start', watch);
    await page.goto(hostile.url);
    await expect.poll(() => page.evaluate(() => (window as unknown as { results?: string[] }).results)).toEqual(['rejected', 'rejected', 'rejected', 'rejected', 'rejected']);
    // All five writes arrive, the two forms and the three fetches, and each is refused. The one with the token needs a preflight,
    // which Playwright answers itself for a context that routes: it shows that the server refuses even what a browser would not send.
    await expect.poll(() => reached.filter((r) => r.startsWith('POST')).length).toBe(5);
    diagnostics.unsubscribe('http.server.request.start', watch);
    const refused = (type: string): string => `POST ${type} from the hostile page, same-site: 403`;
    expect(reached.filter((r) => r.startsWith('POST')).sort()).toEqual([
      refused('application/json'), // the fetch with the token
      refused('application/x-www-form-urlencoded'), // the second form
      refused('text/plain'), // the first form
      refused('text/plain'), // the fetch that sends text
      refused('undefined'), // the fetch that sends JSON as a blob: the browser drops its type
    ]);
    expect(reached.filter((r) => !r.endsWith(': 403') && !r.startsWith('GET'))).toEqual([]);
    expect(await ignoreText(run)).toBeNull();
    // the same write from the page itself, the control: the file can be written
    const own = await newPage();
    await own.page.goto(`${server.url}#findings`);
    await own.page.locator(SAY).waitFor({ state: 'attached' });
    await choose(own.page);
    await save(own.page);
    await expect.poll(() => savedIds(run)).toEqual([ID_A]);
  });
});

const ADDRESS = /^report: (\S+)$/m;

/** The built CLI, serving; `exited` resolves with its exit code. */
async function spawnLive(cwd: string): Promise<{ url: string; child: ChildProcess; exited: Promise<number | null>; output: () => string }> {
  const child = spawn(process.execPath, [cliBin, 'report', '--live'], { cwd, env: { ...process.env, CI: 'true' } });
  children.push(child);
  let output = '';
  child.stdout?.on('data', (d: Buffer) => (output += d));
  child.stderr?.on('data', (d: Buffer) => (output += d));
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  await expect.poll(() => ADDRESS.test(output) || child.exitCode !== null, { timeout: 30_000 }).toBe(true);
  const url = ADDRESS.exec(output)?.[1];
  if (url === undefined) throw new Error(`no address: ${output}`);
  return { url, child, exited, output: () => output };
}

describe('the built command', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)('ends with exit 0 on %s, with an open page', async (signal) => {
    const run = await liveRun(liveReport(), pictures());
    const served = await spawnLive(run.root);
    const { page } = await newPage();
    await page.goto(served.url);
    served.child.kill(signal);
    expect(await served.exited).toBe(0);
    await expect(fetch(served.url)).rejects.toThrow();
  });

  it('saves what was chosen, and the next run ignores it', async () => {
    const site = await startServer({ routes: { '/': respond.html(sitePage('<p>shop</p><script>console.error("vendor boom")</script>')) } });
    servers.push(site);
    const cwd = await tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: site.url, viewports: [1440] }) });
    const first = await runCli(['crawl', site.url], { cwd });
    expect(first.code).toBe(1);
    const ran = await latestRun(cwd);
    const copy = (await readdir(ran.dir)).find((name) => name.startsWith('smokejumper-') && name.endsWith('.html')) as string;
    const onDisk = () => Promise.all(['report.html', copy, 'report.json'].map((name) => readFile(join(ran.dir, name), 'utf8')));
    const before = await onDisk();
    // the page on disk and the copy to send hold nothing of the live page, and neither may ask anything
    expect(before.slice(0, 2).map((html) => [html.includes('connect-src'), html.includes('sj-live')])).toEqual([[false, false], [false, false]]);
    const served = await spawnLive(cwd);
    const { page, errors } = await newPage();
    await page.goto(`${served.url}#findings`);
    await page.locator(SAY).waitFor({ state: 'attached' });
    // every file the page links to or shows is served
    const linked = await page.evaluate(() => [...document.querySelectorAll('a[href], img[src]')]
      .map((el) => el.getAttribute('href') ?? el.getAttribute('src') ?? '')
      .filter((to) => !/^(#|https?:|data:)/.test(to)));
    expect(linked.length).toBeGreaterThan(2);
    const unserved: string[] = [];
    for (const to of new Set(linked)) if ((await fetch(new URL(to, served.url))).status !== 200) unserved.push(to);
    expect(unserved).toEqual([]);
    const finding = ran.report.findings.find((f: { source: string }) => f.source === 'console');
    await choose(page, 'page', `#findings [data-finding="${finding.id}"]`);
    await save(page);
    await expect.poll(() => textOf(page, SAY)).toContain('1 finding saved to');
    served.child.kill('SIGINT');
    expect(await served.exited).toBe(0);
    expect(errors).toEqual([]);
    expect(await onDisk()).toEqual(before);

    const second = await runCli(['crawl', site.url], { cwd });
    expect(second.code).toBe(0);
    expect((await latestRun(cwd)).report.findings.find((f: { source: string }) => f.source === 'console')).toMatchObject({ status: 'suppressed', suppression: { reason: 'vendor script', by: 'file' } });
    // the second run has an earlier one to compare with, so its page draws charts beside the live part
    const again = await spawnLive(cwd);
    const next = await newPage();
    await next.page.goto(`${again.url}#compare`);
    await expect.poll(() => next.page.locator('#compare canvas').count()).toBeGreaterThan(0);
    expect(next.errors).toEqual([]);
    again.child.kill('SIGTERM');
    expect(await again.exited).toBe(0);
  });
});
