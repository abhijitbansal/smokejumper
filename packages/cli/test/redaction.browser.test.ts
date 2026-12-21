import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, page, runCli, tempProject } from './helpers';

// Final review A8, A12, A13 (D178): a credential in a URL reaches no file of a run and no line the CLI prints.
const TOKEN = 'tok3n-VALUE-7f3a';
const PASSWORD = 's3cretPass';
const OUTPUTS = ['report.json', 'report.html', 'junit.xml', 'summary.md'];

describe('credentials in URLs never reach a run output', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/page': respond.html(page(`<script>fetch('/api/export?access_token=${TOKEN}&format=csv');</script>`)),
        '/api/export': respond.status(500, 'boom'),
      },
    });
  });
  afterAll(() => server.close());

  const project = (url: string) =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${url}', viewports: [375] });\n`,
        'smokejumper/specs/page.md': '---\nroute: /page\npurpose: test\nstatus: approved\n---\n',
      },
      { linkCli: true },
    );
  const allOutputs = async (dir: string): Promise<Record<string, string>> =>
    Object.fromEntries(await Promise.all(OUTPUTS.map(async (name) => [name, await readFile(join(dir, name), 'utf8')] as const)));

  it('a gating failed request with a token in its query shows REDACTED in report.json, the HTML, JUnit and the PR comment text, with the name kept', async () => {
    const cwd = await project(server.url);
    const r = await runCli(['run'], { cwd });
    expect(r.code).toBe(1);
    const { dir, report } = await latestRun(cwd);
    // positive control: the failed request really was found, so the absence below is not an empty run
    const failed = report.findings.filter((f: { source: string }) => f.source === 'failed-requests');
    expect(failed).toHaveLength(1);
    expect(failed[0].request.url).toBe(`${server.url}/api/export?access_token=REDACTED&format=csv`);
    for (const [name, text] of Object.entries(await allOutputs(dir))) {
      expect(text, name).not.toContain(TOKEN);
    }
    expect(r.stderr).not.toContain(TOKEN);
    // the PR comment escapes the underscore for Markdown
    expect(await readFile(join(dir, 'summary.md'), 'utf8')).toContain('access\\_token=REDACTED&amp;format=csv');
    expect(await readFile(join(dir, 'junit.xml'), 'utf8')).toContain('access_token=REDACTED&amp;format=csv');
  });

  it('user info in --base-url reaches no output file and no stderr line, whether the run completes or stops', async () => {
    const withUserInfo = server.url.replace('http://', `http://ci:${PASSWORD}@`);
    const cwd = await project(server.url);
    const r = await runCli(['run', '--base-url', withUserInfo], { cwd });
    expect(r.stderr).not.toContain(PASSWORD);
    expect(r.stdout).not.toContain(PASSWORD);
    // Exit 1, measured: the run completes against the loopback server, whose /page fetches /api/export and gets a 500, a
    // gating failed-request finding (the same finding the first test pins). Not 0 (that finding), not 2 (the user-info URL
    // is reachable), not 3 (a complete run). It is also the positive control: a report exists, so the baseURL check below
    // reads a real run.
    expect(r.code).toBe(1);
    const { dir, report } = await latestRun(cwd);
    // the stored address is the origin and the path: user info is dropped, not masked (S12, D393)
    expect(report.run.baseURL).toBe(`${server.url}/`);
    for (const [name, text] of Object.entries(await allOutputs(dir))) {
      expect(text, name).not.toContain(PASSWORD);
    }
  });

  // Final review I2: --verbose streams every pass warning to stderr while the run works, before any report exists
  it('--verbose prints a page warning that names a page URL without its token', async () => {
    const dead = await startServer({ routes: { '/dead': (req) => void req.socket.destroy() } });
    try {
      const cwd = await tempProject(
        {
          'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${dead.url}', viewports: [375] });\n`,
          'smokejumper/specs/dead.md': `---\nroute: /dead\nurl: /dead?token=${TOKEN}\npurpose: test\nstatus: approved\n---\n`,
        },
        { linkCli: true },
      );
      const r = await runCli(['run', '--verbose'], { cwd });
      // positive control: the warning that quotes the URL really was printed
      expect(r.stderr).toMatch(/debug: \/dead@375: navigation failed for http:\/\/127\.0\.0\.1:\d+\/dead\?token=REDACTED/);
      expect(r.stderr).not.toContain(TOKEN);
      expect(r.stdout).not.toContain(TOKEN);
    } finally {
      await dead.close();
    }
  });

  it('an unreachable crawl URL with user info prints the host without the password', async () => {
    const dead = await startServer();
    const url = dead.url.replace('http://', `http://ci:${PASSWORD}@`);
    await dead.close();
    const r = await runCli(['crawl', url], { cwd: await tempProject() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('REDACTED@127.0.0.1');
    expect(r.stderr).not.toContain(PASSWORD);
  });
});
