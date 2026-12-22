// A visit of `plan` or of a draft loads no document of an excluded path (D424). Two ways around it (D427): an address with a
// doubled slash, which many servers answer like the single one, and a service worker, whose requests the guard does not see.
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

const move = (to: string): string => `<script>addEventListener('load', () => { location.href = ${to}; });</script>`;
// A blocked registration gives nothing back and no worker ever gets ready, so the page moves on at once
const moveUnderWorker = (to: string): string =>
  `<script>addEventListener('load', async () => { if (await navigator.serviceWorker.register('/sw.js')) await navigator.serviceWorker.ready; location.href = '${to}'; });</script>`;
// a common worker that passes every request on, and answers one page with another one
const WORKER = `addEventListener('fetch', (e) => e.respondWith(new URL(e.request.url).pathname === '/masked' ? fetch('/admin/x') : fetch(e.request.url)));`;

let site: TestServer;
beforeAll(async () => {
  const admin = respond.html(page('<h1>ADMIN-CONTENT</h1>'));
  site = await startServer({
    routes: {
      '/doubled': respond.html(page(move(`'//' + location.host + '//admin/x'`))),
      '//admin/x': admin,
      '/admin/x': admin,
      '/doubled-fine': respond.html(page(move(`'//' + location.host + '//about'`))),
      '//about': respond.html(page('<h1>ABOUT-CONTENT</h1>')),
      '/sw.js': respond.text(200, WORKER, 'text/javascript; charset=utf-8'),
      '/worker-moves': respond.html(page(moveUnderWorker('/admin/x'))),
      '/worker-masks': respond.html(page(moveUnderWorker('/masked'))),
      '/masked': respond.html(page('<h1>MASKED-OWN</h1>')),
    },
  });
});
afterAll(() => site.close());

/** `plan --pack` of the routes with `/admin/**` excluded: the page texts it packed, and the paths the server was asked for. */
async function pack(...routes: string[]): Promise<{ text: string; asked: string[] }> {
  const dir = await tempProject({ 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}' });\n` }, { linkCli: true });
  const before = site.requests.length;
  const r = await runCli(['plan', '--pack', ...routes, '--exclude', '/admin/**'], { cwd: dir });
  const asked = site.requests.slice(before).map((q) => q.url);
  const packDir = r.code === 0 && r.stdout.trim() !== '' ? dirname(r.stdout.trim()) : null;
  const names = packDir === null ? [] : (await readdir(packDir)).filter((n) => n.endsWith('.yml'));
  const texts = await Promise.all(names.map((n) => readFile(join(packDir as string, n), 'utf8')));
  return { text: texts.join('\n'), asked };
}

describe('the visit guard of plan', () => {
  it('refuses a page that moves to an excluded path written with a doubled slash', { timeout: 60_000 }, async () => {
    const { text, asked } = await pack('/doubled', '/doubled-fine');

    expect(text).toContain('ABOUT-CONTENT'); // control: a doubled slash alone refuses nothing
    expect(text).not.toContain('ADMIN-CONTENT');
    expect(asked.filter((url) => url.includes('admin'))).toEqual([]);
  });

  it('lets no service worker load an excluded page or serve it as another', { timeout: 60_000 }, async () => {
    const { text, asked } = await pack('/worker-moves', '/worker-masks');

    expect(text).toContain('MASKED-OWN'); // control: the page that moved to an allowed path is read
    expect(text).not.toContain('ADMIN-CONTENT');
    expect(asked.filter((url) => url.includes('admin'))).toEqual([]);
  });
});
