import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, page, runCli, tempProject } from './helpers';

const UNLABELLED = '<form><input id="email" name="email" type="email"></form>';
const WIDE_TABLE = '<table style="width:900px"><tr><td>wide</td></tr></table>';

describe('baseline command and baseline-aware runs', () => {
  let server: TestServer;
  let extraBug = false;
  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/page': (req, res) => respond.html(page(UNLABELLED + (extraBug ? WIDE_TABLE : '')))(req, res),
        '/other': respond.html(page(WIDE_TABLE)),
      },
    });
  });
  afterAll(() => server.close());

  const config = (url: string) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${url}', viewports: [375] });\n`;
  const spec = (route: string, extra = '') => `---\nroute: ${route}\npurpose: test\n${extra}status: approved\n---\n`;
  const project = (files: Record<string, string> = {}) =>
    tempProject({ 'smokejumper.config.ts': config(server.url), 'smokejumper/specs/page.md': spec('/page'), ...files }, { linkCli: true });

  it('records the current findings, exits 0 and tells how many; a later run exits 0 with them marked baseline', async () => {
    extraBug = false;
    const cwd = await project();
    expect((await runCli(['run'], { cwd })).code).toBe(1);

    const base = await runCli(['baseline'], { cwd });
    expect(base.code).toBe(0);
    expect(base.stderr).toContain('baseline: wrote 1 finding');
    const file = JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8'));
    expect(file).toMatchObject({ version: 1, entries: [{ source: 'a11y', route: '/page' }] });
    expect(file.entries[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);

    const after = await runCli(['run'], { cwd });
    expect(after.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { source: string; status: string; gating: boolean }) => [f.source, f.status, f.gating])).toEqual([['a11y', 'baseline', false]]);
    expect(report.summary).toMatchObject({ baseline: 1, new: 0, gating: 0, exitCode: 0 });
  });

  it('a new bug after the baseline exits 1 and only that finding is new', async () => {
    extraBug = false;
    const cwd = await project();
    await runCli(['baseline'], { cwd });
    extraBug = true;
    try {
      const r = await runCli(['run'], { cwd });
      expect(r.code).toBe(1);
      const { report } = await latestRun(cwd);
      const byStatus = Object.fromEntries(report.findings.map((f: { source: string; status: string }) => [f.source, f.status]));
      expect(byStatus).toEqual({ a11y: 'baseline', overflow: 'new' });
      expect(report.summary).toMatchObject({ baseline: 1, new: 1, gating: 1, exitCode: 1 });
    } finally {
      extraBug = false;
    }
  });

  it('a crawl also reads the baseline file', async () => {
    extraBug = false;
    const cwd = await project();
    await runCli(['baseline'], { cwd });
    const r = await runCli(['crawl', `${server.url}/page`, '--viewports', '375'], { cwd });
    expect(r.code).toBe(0);
    expect((await latestRun(cwd)).report.summary).toMatchObject({ baseline: 1, gating: 0 });
  });

  it('--spec records only the findings of the matching specs', async () => {
    const cwd = await project({ 'smokejumper/specs/other.md': spec('/other') });
    const r = await runCli(['baseline', '--spec', 'oth*'], { cwd });
    expect(r.code).toBe(0);
    const file = JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8'));
    expect(file.entries.map((e: { route: string; source: string }) => `${e.source} ${e.route}`)).toEqual(['overflow /other']);
  });

  it('--crawl <url> records what a crawl finds, without a config', async () => {
    const cwd = await tempProject();
    const r = await runCli(['baseline', '--crawl', `${server.url}/other`], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('baseline: wrote 1 finding');
    const file = JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8'));
    expect(file.entries.map((e: { source: string; route: string }) => `${e.source} ${e.route}`)).toEqual(['overflow /other']);
    const crawl = await runCli(['crawl', `${server.url}/other`, '--viewports', '375'], { cwd });
    expect(crawl.code).toBe(0);
    expect((await latestRun(cwd)).report.summary).toMatchObject({ baseline: 1, new: 0, gating: 0 });
    const fresh = await runCli(['crawl', `${server.url}/other`, '--viewports', '375'], { cwd: await tempProject() });
    expect(fresh.code).toBe(1);
  });

  it('never records a suppressed finding', async () => {
    const cwd = await project({
      'smokejumper/specs/page.md': spec('/page', 'checks:\n  a11y:\n    ignore:\n      - pattern: label\n        reason: known\n'),
    });
    const r = await runCli(['baseline'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('baseline: wrote 0 finding');
    expect(JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8')).entries).toEqual([]);
  });

  it('exits 2 without a config (naming smokejumper init) and when the site is unreachable', async () => {
    const none = await runCli(['baseline'], { cwd: await tempProject() });
    expect(none.code).toBe(2);
    expect(none.stderr).toContain('smokejumper init');
    const dead = await startServer();
    const url = dead.url;
    await dead.close();
    const r = await runCli(['baseline', '--crawl', url], { cwd: await tempProject() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`cannot reach ${url}`);
  });
});
