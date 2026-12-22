import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSpec, readMarks } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI } from '../../ai/test/helpers/fake-openai';
import { cliDir, latestRun, page, runCli } from './helpers';
import { heldFiles } from './share-copy-helpers';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
}

async function write(root: string, rel: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), content);
}

async function repo(files: Record<string, string>): Promise<string> {
  const dir = await realpath(await makeTempDir('sj-chg-'));
  for (const [rel, content] of Object.entries(files)) await write(dir, rel, content);
  await mkdir(join(dir, 'node_modules'), { recursive: true });
  await symlink(cliDir, join(dir, 'node_modules', 'smokejumper'), 'dir');
  await write(dir, '.gitignore', 'node_modules/\n.smokejumper/runs/\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  return dir;
}

describe('run --changed', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({ dir: undefined, routes: {} });
  });
  afterAll(() => site.close());

  describe('on a small site with generic-framework specs', () => {
    let pages: TestServer;
    let dir: string;
    beforeAll(async () => {
      pages = await startServer({
        routes: {
          '/a.html': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<p>a</p>')); },
          '/b.html': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<p>b</p>')); },
        },
      });
    });
    afterAll(() => pages.close());
    const spec = (id: string) => `---\nroute: /${id}.html\npurpose: ${id}\nsources:\n  - site/${id}.html\nstatus: approved\n---\n`;
    const make = async () =>
      repo({
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${pages.url}', viewports: [1440], framework: 'generic' });\n`,
        'smokejumper/specs/a.md': spec('a'),
        'smokejumper/specs/b.md': spec('b'),
        'site/a.html': '<h1>a</h1>',
        'site/b.html': '<h1>b</h1>',
        'README.md': '# docs\n',
        'package.json': '{"name":"site"}\n',
      });

    it('editing the page behind one spec runs only that spec, and the report carries the impact', async () => {
      dir = await make();
      await write(dir, 'site/a.html', '<h1>a changed</h1>');
      const r = await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(report.pages.map((p: { route: string }) => p.route)).toEqual(['/a.html']);
      expect(report.impact).toMatchObject({ affected: ['a'], escalated: false, reason: { a: ['site/a.html'] } });
      expect(report.run.changed).toEqual({ base: 'HEAD' });
    });

    it('a docs-only change exits 0 at once with no pages, no browser run, and the impact in the report', async () => {
      dir = await make();
      await write(dir, 'README.md', '# docs changed\n');
      pages.requests.length = 0;
      const r = await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('no specs affected by HEAD...HEAD');
      expect(pages.requests).toEqual([]);
      const { report, dir: runDir } = await latestRun(dir);
      expect(report.pages).toEqual([]);
      expect(report.impact).toMatchObject({ affected: [], escalated: false });
      expect(await readFile(join(runDir, 'summary.md'), 'utf8')).toContain('PASS');
    });

    it('a change to package.json escalates, so every spec runs', async () => {
      dir = await make();
      await write(dir, 'package.json', '{"name":"site","version":"2"}\n');
      const r = await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(report.pages.map((p: { route: string }) => p.route).sort()).toEqual(['/a.html', '/b.html']);
      expect(report.impact.escalated).toBe(true);
    });

    it('an unknown base fails open: every spec runs, with a git-error escalation', async () => {
      dir = await make();
      const r = await runCli(['run', '--changed', '--base', 'no-such-ref'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(report.pages).toHaveLength(2);
      expect(report.impact.escalations.map((e: { rule: string }) => e.rule)).toContain('git-error');
    });

    it('run --changed prints affected ids and escalation reasons before the run, and the impact warnings land in report.warnings', async () => {
      dir = await make();
      await write(dir, 'site/extra.txt', 'not named by any spec\n');
      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(r.code).toBe(0);
      const warning ="unmapped change: site/extra.txt (no spec's sources glob matches it); running all specs";
      // node itself may print a module-type notice for the .ts config first; only smokejumper's lines count
      const lines = r.stderr.split('\n').filter((l) => /^(impact|warning):/.test(l));
      expect(lines).toEqual([
        'impact: 2 of 2 specs affected (a, b); framework generic',
        "impact: escalation unmapped site/extra.txt: no spec's sources glob matches it",
        `warning: ${warning}`,
        // site/extra.txt is not committed; printImpact printed the three lines above before the run read git (D346)
        'warning: 1 file is not committed; the report is marked dirty',
      ]);
      const { report } = await latestRun(dir);
      // the dirty sentence is not a report warning
      expect(report.warnings).toEqual([warning]);
      expect(report.impact.warnings).toEqual([warning]);
    });

    it('a run with one uncommitted file warns once, records the commit and the count, and runs and exits as the same run on a clean tree does (D346)', async () => {
      // the same run in both: spec `a` (site/a.html changed in the last commit); the second tree also holds one uncommitted file,
      // README.md, which no spec reads
      const committedChange = async (): Promise<string> => {
        const folder = await make();
        await write(folder, 'site/a.html', '<h1>a changed</h1>');
        git(folder, 'commit', '-q', '-am', 'change a');
        return folder;
      };
      const cleanDir = await committedChange();
      const clean = await runCli(['run', '--changed', '--base', 'HEAD~1', '--no-model'], { cwd: cleanDir });
      // control: a clean tree runs spec a, says nothing and records no dirty state
      const cleanRun = (await latestRun(cleanDir)).report;
      expect(clean.code).toBe(0);
      expect(clean.stderr).not.toContain('not committed');
      expect(cleanRun.run.git).toMatchObject({ dirty: false, changedFiles: 0 });
      expect(cleanRun.pages.map((p: { route: string }) => p.route)).toEqual(['/a.html']);

      dir = await committedChange();
      await write(dir, 'README.md', '# docs changed\n');
      const r = await runCli(['run', '--changed', '--base', 'HEAD~1', '--no-model'], { cwd: dir });

      expect(r.code).toBe(clean.code);
      expect((await latestRun(dir)).report.pages.map((p: { route: string }) => p.route)).toEqual(['/a.html']);
      const head = git(dir, 'rev-parse', 'HEAD').trim();
      expect(r.stderr.split('\n').filter((l) => l === 'warning: 1 file is not committed; the report is marked dirty')).toHaveLength(1);
      expect(r.stderr).toContain(`  dirty: 1 file is not committed (commit ${head.slice(0, 7)} on main)\n`);
      const { report } = await latestRun(dir);
      // the files of the run folder (report.json, screenshots) are not counted
      expect(report.run.git).toEqual({ commit: head, branch: 'main', dirty: true, changedFiles: 1, files: [{ status: ' M', path: 'README.md' }] });
      expect(report.run).not.toHaveProperty('gitReason');
    });

    it('the run folder of an earlier run, which git does not ignore, is not counted as an uncommitted file (D346)', async () => {
      dir = await make();
      // `make()` ignores the runs folder: here nothing but the run itself says that its files are not the owner's
      await write(dir, '.gitignore', 'node_modules/\n');
      git(dir, 'commit', '-q', '-am', 'stop ignoring the runs folder');
      const first = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(first.code).toBe(0);
      // a new file of the action cache (`cache.dir` is `.smokejumper/cache` by default), which nothing has committed
      await write(dir, '.smokejumper/cache/entry.json', '{}');
      // control: git itself sees the files of the first run, and the cache file, as not committed
      expect(git(dir, 'status', '--porcelain')).toContain('?? .smokejumper/');

      const second = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });

      expect(second.code).toBe(0);
      expect(second.stderr).not.toContain('not committed');
      expect((await latestRun(dir)).report.run.git).toMatchObject({ dirty: false, changedFiles: 0 });
    });

    it('an edit of a committed file of the action cache is counted, and a new cache file is not (D346)', async () => {
      dir = await make();
      await write(dir, '.smokejumper/cache/entry.json', '{"v":1}');
      git(dir, 'add', '-f', '.smokejumper/cache/entry.json');
      git(dir, 'commit', '-q', '-m', 'commit the action cache');
      await write(dir, '.smokejumper/cache/entry.json', '{"v":2}');
      await write(dir, '.smokejumper/cache/new.json', '{}');

      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });

      expect(r.code).toBe(0);
      expect(r.stderr.split('\n').filter((l) => l === 'warning: 1 file is not committed; the report is marked dirty')).toHaveLength(1);
      expect((await latestRun(dir)).report.run.git).toMatchObject({ dirty: true, changedFiles: 1 });
    });

    it('--spec that excludes every affected spec is exit 2 and starts no browser run; --allow-empty makes it exit 0', async () => {
      dir = await make();
      await write(dir, 'site/a.html', '<h1>a changed</h1>');
      pages.requests.length = 0;
      const refused = await runCli(['run', '--changed', '--base', 'HEAD', '--spec', 'b'], { cwd: dir });
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain('impact: 1 spec affected, none selected by --spec b\n');
      const allowed = await runCli(['run', '--changed', '--base', 'HEAD', '--spec', 'b', '--allow-empty'], { cwd: dir });
      expect(allowed.code).toBe(0);
      expect(allowed.stderr).toContain('impact: 1 spec affected, none selected by --spec b\n');
      expect(pages.requests).toEqual([]);
    });

    it('--changed needs --base, and --base or --head without --changed is an error', async () => {
      dir = await make();
      const noBase = await runCli(['run', '--changed'], { cwd: dir });
      expect(noBase.code).toBe(2);
      expect(noBase.stderr).toContain('--base');
      const stray = await runCli(['run', '--base', 'HEAD'], { cwd: dir });
      expect(stray.code).toBe(2);
      expect(stray.stderr).toContain('--changed');
    });
  });

  describe('new routes', () => {
    it('a new page without a spec is listed in the report and in summary.md, and the run still exits 0', async () => {
      // the app answers (with a 404): a run that can open no new route at all is INCOMPLETE (D427)
      const dir = await repo({
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], framework: 'nextjs-app' });\n`,
        'smokejumper/specs/index.md': '---\nroute: /\npurpose: home\nstatus: approved\n---\n',
        'app/page.tsx': 'export default function Page() { return null; }\n',
      });
      await write(dir, 'app/brand-new/page.tsx', 'export default function Page() { return null; }\n');
      const r = await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('/brand-new');
      const { report, dir: runDir } = await latestRun(dir);
      expect(report.newRoutes).toEqual(['/brand-new']);
      expect(await readFile(join(runDir, 'summary.md'), 'utf8')).toContain('/brand-new');
    });

    // Mcli1 review #4 (D214 (3)): a route comes from a file name in the diff, which a pull request author controls
    it('a new route with a newline and a workflow command in its name is printed on one line', async () => {
      const dir = await repo({
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], framework: 'nextjs-app' });\n`,
        'smokejumper/specs/index.md': '---\nroute: /\npurpose: home\nstatus: approved\n---\n',
        'app/page.tsx': 'export default function Page() { return null; }\n',
      });
      await write(dir, 'app/x\n::error::pwned/page.tsx', 'export default function Page() { return null; }\n');
      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(r.code).toBe(0);
      const lines = r.stderr.split('\n');
      // the route is in the line that names the new routes, and no line of stderr starts a workflow command
      expect(lines.filter((l) => l.startsWith('smokejumper PASS (exit 0): no specs affected'))).toEqual([expect.stringContaining('1 new route(s) without a spec: /x ::error::pwned')]);
      expect(lines.filter((l) => l.startsWith('::'))).toEqual([]);
    });
  });

  describe('golden subset on a copy of fixtures/buggy-shop', () => {
    let dir: string;
    const impactOf = async (...extra: string[]) => {
      const r = await runCli(['impact', '--base', 'HEAD', '--json', ...extra], { cwd: dir });
      expect(r.code).toBe(0);
      return JSON.parse(r.stdout) as { affected: string[]; escalated: boolean; newRoutes: string[]; escalations: Array<{ rule: string }> };
    };
    const copy = async () => {
      const target = await realpath(await makeTempDir('sj-gold-'));
      await cp(join(repoRoot, 'fixtures', 'buggy-shop'), target, {
        recursive: true,
        filter: (src) => !/[\\/](node_modules|\.next|\.auth|\.smokejumper[\\/]runs)([\\/]|$)/.test(src) && !/next-env\.d\.ts$/.test(src),
      });
      await mkdir(join(target, 'node_modules'), { recursive: true });
      await symlink(cliDir, join(target, 'node_modules', 'smokejumper'), 'dir');
      await writeFile(join(target, '.gitignore'), 'node_modules/\n.smokejumper/runs/\n');
      git(target, 'init', '-q', '-b', 'main');
      git(target, 'add', '.');
      git(target, 'commit', '-q', '-m', 'base');
      return target;
    };
    beforeAll(async () => {
      dir = await copy();
    });

    it('editing one page selects only its spec', async () => {
      await write(dir, 'app/compare/page.tsx', (await readFile(join(dir, 'app/compare/page.tsx'), 'utf8')) + '\n// edit\n');
      const r = await impactOf();
      expect(r).toMatchObject({ affected: ['compare'], escalated: false, newRoutes: [] });
      git(dir, 'checkout', '-q', '--', '.');
    });

    it('editing a component used by one page selects only that page, and nothing that does not import it', async () => {
      await write(dir, 'app/products-prefetch.tsx', (await readFile(join(dir, 'app/products-prefetch.tsx'), 'utf8')) + '\n// edit\n');
      expect(await impactOf()).toMatchObject({ affected: ['index'], escalated: false });
      git(dir, 'checkout', '-q', '--', '.');
    });

    it('editing lib/products.ts reaches an API route that no spec covers, so it escalates to every spec (D95)', async () => {
      await write(dir, 'lib/products.ts', (await readFile(join(dir, 'lib/products.ts'), 'utf8')) + '\n// edit\n');
      const r = await impactOf();
      expect(r.escalated).toBe(true);
      expect(r.affected).toHaveLength((await readdir(join(dir, 'smokejumper/specs'))).length);
      git(dir, 'checkout', '-q', '--', '.');
    });

    it('editing global CSS escalates to every spec', async () => {
      await write(dir, 'app/globals.css', (await readFile(join(dir, 'app/globals.css'), 'utf8')) + '\n/* edit */\n');
      const r = await impactOf();
      expect(r.escalated).toBe(true);
      expect(r.affected).toHaveLength((await readdir(join(dir, 'smokejumper/specs'))).length);
      git(dir, 'checkout', '-q', '--', '.');
    });

    it('editing a spec file selects that spec', async () => {
      await write(dir, 'smokejumper/specs/orders.md', (await readFile(join(dir, 'smokejumper/specs/orders.md'), 'utf8')) + '\nNote.\n');
      expect(await impactOf()).toMatchObject({ affected: ['orders'], escalated: false });
      git(dir, 'checkout', '-q', '--', '.');
    });

    it('adding a page with no spec reports it as a new route and selects nothing', async () => {
      await write(dir, 'app/brand-new/page.tsx', 'export default function Page() { return null; }\n');
      const r = await impactOf();
      expect(r).toMatchObject({ affected: [], escalated: false, newRoutes: ['/brand-new'] });
    });
  });
});

describe('junit.xml and summary.md next to every report', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/ok': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<p>ok</p>')); },
        '/bug': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<form><input id="e"></form>')); },
      },
    });
  });
  afterAll(() => site.close());

  it('crawl writes a junit.xml and a summary.md that agree with report.json (FAIL with a gating finding, PASS without)', async () => {
    const dir = await realpath(await makeTempDir('sj-junit-'));
    // the unlabelled input of `/bug` gates only where the config says so (D408)
    await writeFile(join(dir, 'smokejumper.config.mjs'), `export default ${JSON.stringify({ baseURL: site.url, checks: { a11y: { gate: true } } })};\n`);
    const fail = await runCli(['crawl', `${site.url}/bug`, '--viewports', '1440'], { cwd: dir });
    expect(fail.code).toBe(1);
    const { report, dir: runDir } = await latestRun(dir);
    const xml = await readFile(join(runDir, 'junit.xml'), 'utf8');
    expect(xml.startsWith('<?xml')).toBe(true);
    expect(xml).toContain(`failures="${report.summary.gating}"`);
    expect(xml).toContain('<failure');
    const md = await readFile(join(runDir, 'summary.md'), 'utf8');
    expect(md.startsWith('<!-- smokejumper:report -->')).toBe(true);
    expect(md).toContain('FAIL');
    expect(md).toContain(report.findings[0].message.slice(0, 20));

    const pass = await runCli(['crawl', `${site.url}/ok`, '--viewports', '1440'], { cwd: dir });
    expect(pass.code).toBe(0);
    const second = await latestRun(dir);
    const md2 = await readFile(join(second.dir, 'summary.md'), 'utf8');
    expect(md2).toContain('PASS');
    expect(await readFile(join(second.dir, 'junit.xml'), 'utf8')).not.toContain('<failure');
    expect((await readdir(second.dir)).sort()).toEqual(expect.arrayContaining(['report.json', 'report.html', 'junit.xml', 'summary.md']));
  });
});

describe('drafts for new routes (PLAN.md: never silently skipped)', () => {
  let site: TestServer;
  let fake: FakeOpenAI;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<p>home</p>')); },
        '/brand-new': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><html lang="en"><head><title>Brand new &lt;script&gt;alert(1)&lt;/script&gt; https://evil.example</title></head><body><main><h1>Brand new</h1></main></body></html>'); },
        '/account/delete': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<h1>Delete your account</h1>')); },
        '/logout': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<h1>Logged out</h1>')); },
        '/bye': (q, r) => respond.redirect('/logout')(q, r),
        // a page whose read throws: `visit` asks it for its anchors
        '/boom': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<p>boom</p>', '<script>document.querySelectorAll = () => { throw new Error("no") }</script>')); },
        // a redirect into a path that `crawl.exclude` names (F2, D352)
        '/fwd': (q, r) => respond.redirect('/admin/reset')(q, r),
        '/admin/reset': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<h1>Reset</h1>')); },
        // seven redirects to /logout: more than the probe follows to the end (B1)
        ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`/long${i + 1}`, respond.redirect(i === 6 ? '/logout' : `/long${i + 2}`)])),
      },
    });
    fake = await startFakeOpenAI(() => ({ body: chatCompletion(JSON.stringify({ purpose: 'Model drafted purpose.', flows: [], invariants: [] }), { prompt_tokens: 300, completion_tokens: 40 }) }));
  });
  afterAll(async () => {
    await site.close();
    await fake.close();
  });

  const page0 = 'export default function Page() { return null; }\n';
  const make = (model = '', extra = '') =>
    repo({
      'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], framework: 'nextjs-app'${model}${extra} });\n`,
      'smokejumper/specs/index.md': '---\nroute: /\npurpose: home\nstatus: approved\n---\n',
      'app/page.tsx': page0,
    });

  it('a page added with no spec gets one skeleton draft in the run dir, listed in summary.md, and the exit code is unchanged', async () => {
    const dir = await make();
    await write(dir, 'app/brand-new/page.tsx', page0);
    const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
    expect(r.code).toBe(0);
    const { report, dir: runDir } = await latestRun(dir);
    expect(report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'skeleton' }]);
    const draft = await readFile(join(runDir, 'drafts', 'brand-new.md'), 'utf8');
    const spec = parseSpec(draft, join(runDir, 'drafts', 'brand-new.md'), runDir).spec;
    expect([spec.frontmatter.status, spec.body.includes('TODO')]).toEqual(['draft', true]);
    // a file a user copies into the specs folder has the legend and says where its purpose came from (D351)
    expect(draft).toContain('smokejumper legend');
    expect(readMarks(draft, 'md').purpose).toEqual({ source: 'plan skeleton' });
    expect(await readdir(join(dir, 'smokejumper', 'specs'))).toEqual(['index.md']);
    const md = await readFile(join(runDir, 'summary.md'), 'utf8');
    expect(md).toContain('<details>');
    expect(md).toContain('/brand-new');
    expect(md).toContain('Adopt it: copy it into smokejumper/specs/ or run `smokejumper plan /brand-new`');
    expect(md).not.toContain('<script>');
    // inside <pre> the page-controlled text is escaped but verbatim (D164), so the URL stays copyable
    expect(md).toContain('purpose: Brand new &lt;script&gt;alert(1)&lt;/script&gt; https://evil.example # from: plan skeleton\n');
    // everywhere else a URL is still defused
    expect(md.replace(/<pre>[\s\S]*?<\/pre>/, '')).not.toMatch(/https?:\/\/[^\u200B]/);
    expect(report.summary.exitCode).toBe(0);
    expect(report.summary.gating).toBe(0);
  });

  it('a new route whose page cannot be read costs its own draft only: the run is reported and the other new route is drafted', async () => {
    const dir = await make();
    for (const p of ['brand-new', 'boom']) await write(dir, `app/${p}/page.tsx`, page0);
    const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
    expect(r.code).toBe(0);
    const { report, dir: runDir } = await latestRun(dir);
    expect(report.drafts.map((d: { route: string }) => d.route)).toEqual(['/brand-new']);
    expect(report.warnings).toContain('no draft for /boom: the page could not be read: the browser reported an error');
    expect(['report.html', 'summary.md'].map((name) => existsSync(join(runDir, name)))).toEqual([true, true]);
  });

  it('a browser that does not start for the drafts, with no page to check, is INCOMPLETE and a warning that names the routes and the cause', async () => {
    const dir = await make();
    for (const p of ['brand-new', 'boom']) await write(dir, `app/${p}/page.tsx`, page0);
    // the diff affects no spec, so the only browser of this run is the one of the drafts; port 1 refuses the connection
    const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir, env: { SMOKEJUMPER_BROWSER_WS: 'ws://127.0.0.1:1' } });
    expect(r.code).toBe(3);
    const { report } = await latestRun(dir);
    expect(report.pages).toEqual([]);
    expect(report.summary.exitCode).toBe(3);
    const WHY = 'the browser could not be started; is it installed (npx playwright install chromium)? (could not connect to SMOKEJUMPER_BROWSER_WS (';
    expect(report.warnings).toEqual(expect.arrayContaining([expect.stringContaining(`no draft for /boom: ${WHY}`), expect.stringContaining(`no draft for /brand-new: ${WHY}`)]));
    expect(r.stderr).toContain('smokejumper INCOMPLETE (exit 3): no page was checked: the browser could not be started;');
  });

  it('an app that does not answer for any new route is INCOMPLETE, and each warning says why (D427)', async () => {
    const dir = await make();
    await write(dir, 'app/brand-new/page.tsx', page0);
    const gone = await startServer();
    await gone.close();
    // nothing listens there, and with no affected spec nothing else asks the app first
    const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model', '--base-url', gone.url], { cwd: dir });
    expect(r.code).toBe(3);
    const { report, dir: runDir } = await latestRun(dir);
    expect(report.summary.exitCode).toBe(3);
    // the files a reader opens name the cause too, and point to the warnings
    for (const name of ['summary.md', 'junit.xml', 'report.html']) expect(await readFile(join(runDir, name), 'utf8'), name).toContain('no page was checked (see the warnings)');
    expect(report.warnings).toContainEqual(expect.stringMatching(/^no page for \/brand-new: it could not be opened \(.*ERR_CONNECTION_REFUSED/));
    expect(r.stderr).toContain('smokejumper INCOMPLETE (exit 3): no page was checked: no new route could be opened;');
  });

  it('a new route that opens and cannot be read is not that: the run keeps PASS (control)', async () => {
    const dir = await make();
    await write(dir, 'app/boom/page.tsx', page0);
    const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
    expect(r.code).toBe(0);
    expect((await latestRun(dir)).report.warnings).toContain('no draft for /boom: the page could not be read: the browser reported an error');
  });

  // D304: the visit of a new route sends http.headers like a run does, so it never asks for a logout or delete path with them
  describe('a new route on a logout or delete path', () => {
    const WHY = 'it is a logout or delete path, which a run that sends http.headers or http.credentials never requests';
    const hits = (path: string) => site.requests.filter((q) => q.url.split('?')[0] === path).length;
    const newPages = async (dir: string) => {
      for (const p of ['brand-new', 'account/delete', 'logout']) await write(dir, `app/${p}/page.tsx`, page0);
      site.requests.length = 0;
    };

    it('is not visited when http.headers are sent: no draft, a warning that says why, and the ordinary new route is drafted with the header', async () => {
      const dir = await make('', ", http: { headers: { authorization: 'Bearer t' } }");
      await newPages(dir);
      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(hits('/account/delete')).toBe(0);
      expect(hits('/logout')).toBe(0);
      expect(report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'skeleton' }]);
      expect(site.requests.find((q) => q.url === '/brand-new')?.headers.authorization).toBe('Bearer t'); // positive control
      expect(report.warnings).toContain(`no draft for /account/delete: ${WHY}`);
      expect(report.warnings).toContain(`no draft for /logout: ${WHY}`);
    });

    it('a new route that the server redirects into one is not followed there when http.headers are sent: no draft, a warning that says why (R1)', async () => {
      const dir = await make('', ", http: { headers: { authorization: 'Bearer t' } }");
      for (const p of ['brand-new', 'bye']) await write(dir, `app/${p}/page.tsx`, page0);
      site.requests.length = 0;
      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(hits('/logout')).toBe(0);
      expect(site.requests.find((q) => q.url === '/bye')?.headers.authorization).toBe('Bearer t'); // positive control: the page was asked
      expect(report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'skeleton' }]);
      expect(report.warnings).toContain('no draft for /bye: it redirects to a logout or delete path (/logout), which a run that sends http.headers or http.credentials never requests');
    });

    it('a new route whose redirect chain the probe cannot follow to its end is not loaded when http.headers are sent: no draft, a warning that says why (B1)', async () => {
      const dir = await make('', ", http: { headers: { authorization: 'Bearer t' } }");
      for (const p of ['brand-new', 'long1']) await write(dir, `app/${p}/page.tsx`, page0);
      site.requests.length = 0;
      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(hits('/logout')).toBe(0);
      expect(hits('/long7')).toBe(0);
      expect(site.requests.find((q) => q.url === '/long1')?.headers.authorization).toBe('Bearer t'); // positive control: the chain was asked
      expect(report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'skeleton' }]);
      expect(report.warnings).toContain(
        'no draft for /long1: its redirect chain could not be followed to its end, and a run that sends http.headers or http.credentials never loads a page it cannot see the end of',
      );
    });

    // F2 (D352): an exclude glob is the user's never-visit list, so a draft visit that sends the header stops before such a hop
    it('a new route that the server redirects into an excluded path is not followed there when http.headers are sent: no draft, a warning that says why (F2)', async () => {
      const dir = await make('', ", http: { headers: { authorization: 'Bearer t' } }, crawl: { exclude: ['/admin/reset*'] }");
      for (const p of ['brand-new', 'fwd']) await write(dir, `app/${p}/page.tsx`, page0);
      site.requests.length = 0;
      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(hits('/admin/reset')).toBe(0);
      expect(site.requests.find((q) => q.url === '/fwd')?.headers.authorization).toBe('Bearer t'); // positive control: the page was asked
      expect(report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'skeleton' }]);
      expect(report.warnings).toContain('no draft for /fwd: redirected to the excluded path /admin/reset');
    });

    it('the same new route is drafted where it lands when no exclude names it (control for the row above)', async () => {
      const dir = await make('', ", http: { headers: { authorization: 'Bearer t' } }");
      for (const p of ['brand-new', 'fwd']) await write(dir, `app/${p}/page.tsx`, page0);
      site.requests.length = 0;
      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(site.requests.find((q) => q.url === '/admin/reset')?.headers.authorization).toBe('Bearer t');
      expect(report.drafts.map((d: { route: string }) => d.route).sort()).toEqual(['/brand-new', '/fwd']);
    });

    it('is visited and drafted as before when nothing is sent with the request (control, 0.2 behaviour)', async () => {
      const dir = await make();
      await newPages(dir);
      const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report } = await latestRun(dir);
      expect(hits('/account/delete')).toBeGreaterThan(0);
      expect(report.drafts.map((d: { route: string }) => d.route)).toEqual(expect.arrayContaining(['/account/delete', '/brand-new']));
      expect(report.warnings.filter((w: string) => w.includes(WHY))).toEqual([]);
    });
  });

  it('a dynamic new route is listed as needing a concrete url and gets no draft', async () => {
    const dir = await make();
    await write(dir, 'app/items/[id]/page.tsx', page0);
    const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
    expect(r.code).toBe(0);
    const { report, dir: runDir } = await latestRun(dir);
    expect(report.newRoutes).toEqual(['/items/[id]']);
    expect(report.drafts ?? []).toEqual([]);
    expect(existsSync(join(runDir, 'drafts'))).toBe(false);
    expect(await readFile(join(runDir, 'summary.md'), 'utf8')).toContain('needs a concrete url');
  });

  it('with a model the draft is model-written, costs one call and stays inside the budget; a spent budget gives a skeleton with no call', async () => {
    fake.requests.length = 0;
    const model = `, model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5', planner: 'claude-haiku-4-5', pricing: { 'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5 } } }`;
    const dir = await make(model);
    await write(dir, 'app/brand-new/page.tsx', page0);
    await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
    const { report, dir: runDir } = await latestRun(dir);
    expect(report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'model' }]);
    expect(fake.requests).toHaveLength(1);
    expect(report.summary.modelCalls).toBe(1);
    expect(report.summary.costUsd).toBeGreaterThan(0);
    expect(report.summary.costUsd).toBeLessThanOrEqual(0.5);
    expect(await readFile(join(runDir, 'drafts', 'brand-new.md'), 'utf8')).toContain('Model drafted purpose.');

    fake.requests.length = 0;
    const broke = await make(model, ', budget: { maxUsdPerRun: 0.000001 }');
    await write(broke, 'app/brand-new/page.tsx', page0);
    await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: broke });
    expect((await latestRun(broke)).report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'skeleton' }]);
    expect(fake.requests).toHaveLength(0);
  });

  // Owner ruling of 2026-12-20: every flow change is a proposal (D372). The draft a user copies from <run>/drafts/ has no flow; the flows the model
  // drafted are in spec-proposals.json of the run folder, and apply to the copy once it is in the specs folder.
  describe('the flows of a model draft are a proposal, never written into <run>/drafts/ (B1, D372)', () => {
    const FLOW = { id: 'open-home', steps: ['Click Home'], expect: 'shows "home"' };
    let flowFake: FakeOpenAI;
    beforeAll(async () => {
      flowFake = await startFakeOpenAI(() => ({ body: chatCompletion(JSON.stringify({ purpose: 'Model drafted purpose.', flows: [FLOW], invariants: [] }), { prompt_tokens: 300, completion_tokens: 40 }) }));
    });
    afterAll(async () => {
      await flowFake.close();
    });
    const modelOf = (f: FakeOpenAI) => `, model: { baseURL: '${f.baseURL}', name: 'claude-haiku-4-5', planner: 'claude-haiku-4-5', pricing: { 'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5 } } }`;

    it('writes the draft with no flow, proposes the flows in the run folder, and names the proposal in a warning', async () => {
      const dir = await make(modelOf(flowFake));
      await write(dir, 'app/brand-new/page.tsx', page0);
      const r = await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      expect(r.code).toBe(0);
      const { report, dir: runDir } = await latestRun(dir);
      expect(report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'model' }]);
      const draft = await readFile(join(runDir, 'drafts', 'brand-new.md'), 'utf8');
      expect(draft).toContain('Model drafted purpose.');
      expect(draft).not.toContain('Click Home');
      expect(parseSpec(draft, join(runDir, 'drafts', 'brand-new.md'), runDir).spec.frontmatter.flows).toEqual([]);
      const stored = JSON.parse(await readFile(join(runDir, 'spec-proposals.json'), 'utf8')) as { source: string; proposals: Array<Record<string, any>> };
      expect(stored.source).toBe('plan');
      expect(stored.proposals.map((p) => [p.specId, p.status, p.why, p.changes])).toEqual([['brand-new', 'draft', 'flows', [{ field: 'flows', before: [], after: [FLOW] }]]]);
      expect(report.warnings.some((w: string) => w.includes('drafts/brand-new.md') && w.includes('flows') && w.includes('proposal'))).toBe(true);
    });

    // N1 of the second security re-review: the warning goes into report.json, the shareable copy, summary.md and the pull request comment, so it names the run
    // by its reference and never by the absolute path, which holds the name of the account; the reference it gives is one `spec proposals` resolves
    it('names the run by its reference in the report, the summary and the shareable copy, never by the absolute path, and the reference resolves', async () => {
      const dir = await make(modelOf(flowFake));
      await write(dir, 'app/brand-new/page.tsx', page0);
      await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      const { report, dir: runDir } = await latestRun(dir);
      const warning = report.warnings.find((w: string) => w.includes('drafts/brand-new.md') && w.includes('proposal')) as string;
      expect(warning).toBeDefined();
      expect(JSON.stringify(report)).not.toContain(dir);
      expect(await readFile(join(runDir, 'summary.md'), 'utf8')).not.toContain(dir);
      expect(await readFile(join(runDir, 'report.html'), 'utf8')).not.toContain(dir);
      const copy = await readFile(join(runDir, `smokejumper-${report.run.id}.html`), 'utf8');
      expect(copy).not.toContain(dir);
      for (const [name, bytes] of heldFiles(copy)) expect(bytes.toString('utf8'), name).not.toContain(dir);
      const ref = /smokejumper spec proposals '?([^'\s]+)'?$/.exec(warning)?.[1] as string;
      expect(ref).toBe(report.run.id);
      const listed = await runCli(['spec', 'proposals', ref, '--json'], { cwd: dir });
      expect(listed.code).toBe(0);
      const [item] = (JSON.parse(listed.stdout) as { proposals: Array<Record<string, any>> }).proposals;
      // the draft is not a spec of the project yet, and a reason is read from the spec, never from the file (D422)
      expect(item).toMatchObject({ specId: 'brand-new', state: 'stale' });
      expect(item).not.toHaveProperty('why');
    });

    it('once the draft is copied into the specs folder, spec proposals lists the flows as pending and spec accept writes them after the yes', async () => {
      const dir = await make(modelOf(flowFake));
      await write(dir, 'app/brand-new/page.tsx', page0);
      await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      const { dir: runDir } = await latestRun(dir);
      // before the copy there is no spec to apply it to
      const before = await runCli(['spec', 'proposals', runDir, '--json'], { cwd: dir });
      expect((JSON.parse(before.stdout) as { proposals: Array<Record<string, any>> }).proposals[0]).toMatchObject({ specId: 'brand-new', state: 'stale' });
      await write(dir, 'smokejumper/specs/brand-new.md', await readFile(join(runDir, 'drafts', 'brand-new.md'), 'utf8'));
      const listed = await runCli(['spec', 'proposals', runDir, '--json'], { cwd: dir });
      const [item] = (JSON.parse(listed.stdout) as { proposals: Array<Record<string, any>> }).proposals;
      expect(item).toMatchObject({ specId: 'brand-new', why: 'flows', state: 'pending', changes: [{ field: 'flows', after: [FLOW] }] });
      const accepted = await runCli(['spec', 'accept', runDir, 'brand-new', '--proposal', item!.digest as string], { cwd: dir });
      expect(accepted.code).toBe(0);
      const specText = await readFile(join(dir, 'smokejumper', 'specs', 'brand-new.md'), 'utf8');
      expect(parseSpec(specText, join(dir, 'smokejumper', 'specs', 'brand-new.md'), join(dir, 'smokejumper', 'specs')).spec.frontmatter.flows).toEqual([FLOW]);
    });

    it('a model that drafts no flow leaves no spec-proposals.json and no warning about one (control)', async () => {
      fake.requests.length = 0;
      const dir = await make(`, model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5', planner: 'claude-haiku-4-5', pricing: { 'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5 } } }`);
      await write(dir, 'app/brand-new/page.tsx', page0);
      await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      const { report, dir: runDir } = await latestRun(dir);
      expect(report.drafts).toEqual([{ route: '/brand-new', file: 'drafts/brand-new.md', drafted: 'model' }]);
      expect(existsSync(join(runDir, 'spec-proposals.json'))).toBe(false);
      expect(report.warnings.filter((w: string) => w.includes('proposal'))).toEqual([]);
    });
  });

  it('a new page that redirects to another origin gets no draft and no model call, and the report warns why', async () => {
    const elsewhere = await startServer({ routes: { '/landing': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<h1>Elsewhere</h1><p>Foreign secret</p>')); } } });
    const shop = await startServer({
      routes: {
        '/': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page('<p>home</p>')); },
        '/hop': (req, res) => respond.redirect(`${elsewhere.url}/landing`)(req, res),
      },
    });
    try {
      fake.requests.length = 0;
      const model = `, model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5', planner: 'claude-haiku-4-5', pricing: { 'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5 } } }`;
      const dir = await repo({
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${shop.url}', viewports: [1440], framework: 'nextjs-app'${model} });\n`,
        'smokejumper/specs/index.md': '---\nroute: /\npurpose: home\nstatus: approved\n---\n',
        'app/page.tsx': page0,
      });
      await write(dir, 'app/hop/page.tsx', page0);
      const r = await runCli(['run', '--changed', '--base', 'HEAD'], { cwd: dir });
      // no page of the one new route was opened and no spec ran: INCOMPLETE, not PASS (D427)
      expect(r.code).toBe(3);
      const { report, dir: runDir } = await latestRun(dir);
      expect(report.newRoutes).toEqual(['/hop']);
      expect(report.drafts ?? []).toEqual([]);
      expect(existsSync(join(runDir, 'drafts'))).toBe(false);
      expect(fake.requests).toHaveLength(0);
      expect(report.warnings).toContain(`no draft for /hop: redirected to another origin (${elsewhere.url})`);
    } finally {
      await shop.close();
      await elsewhere.close();
    }
  });

  it('a changed page that already has a spec gets no draft (positive control)', async () => {
    const dir = await make();
    await write(dir, 'app/page.tsx', `${page0}// edit\n`);
    const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
    expect(r.code).toBe(0);
    const { report, dir: runDir } = await latestRun(dir);
    expect(report.drafts ?? []).toEqual([]);
    expect(report.newRoutes).toEqual([]);
    expect(existsSync(join(runDir, 'drafts'))).toBe(false);
  });
});

// Morph1 review M1 (D228): with `--base-url https://host/docs` and a Next.js `basePath: '/docs'`, the new route is
// `/docs/about`. The draft visited `https://host/docs/about`, but an approved draft run with the same baseURL put the
// base path in front of its route again (D120) and visited `/docs/docs/about`.
describe('an approved draft of a basePath route runs at the URL it was drafted at', () => {
  let site: TestServer;
  beforeAll(async () => {
    const ok = (_q: unknown, r: import('node:http').ServerResponse) => {
      r.writeHead(200, { 'content-type': 'text/html' });
      r.end(page('<h1>About</h1><p>About us.</p>'));
    };
    site = await startServer({ routes: { '/docs/about': ok, '/about': ok } });
  });
  afterAll(() => site.close());

  const page0 = 'export default function Page() { return null; }\n';
  const NEXT_CONFIG = "export default { basePath: '/docs' };\n";

  /** The repo of a basePath app, the new page added in the working tree, and the draft the changed run wrote for it. */
  async function draftIn(baseURL: string): Promise<{ dir: string; text: string; report: any }> {
    const dir = await repo({
      'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${baseURL}', viewports: [1440], framework: 'nextjs-app' });\n`,
      'next.config.mjs': NEXT_CONFIG,
      'app/page.tsx': page0,
    });
    await write(dir, 'app/about/page.tsx', page0);
    const r = await runCli(['run', '--changed', '--base', 'HEAD', '--no-model'], { cwd: dir });
    expect(r.code).toBe(0);
    const { report, dir: runDir } = await latestRun(dir);
    expect(report.newRoutes).toEqual(['/docs/about']);
    expect(report.drafts).toEqual([{ route: '/docs/about', file: 'drafts/docs-about.md', drafted: 'skeleton' }]);
    return { dir, text: await readFile(join(runDir, 'drafts', 'docs-about.md'), 'utf8'), report };
  }

  /** Approve the draft (copy it into the specs folder with `status: approved`) and run it; the URLs of the pages that ran. */
  async function runApproved(dir: string, text: string): Promise<string[]> {
    // the line of the key: the legend at the top of the file explains `status: draft` in a comment too (D351)
    await write(dir, 'smokejumper/specs/docs-about.md', text.replace(/^status: draft/m, 'status: approved'));
    const r = await runCli(['run', '--no-model'], { cwd: dir });
    expect(r.code).toBe(0);
    return (await latestRun(dir)).report.pages.map((p: { url: string }) => p.url);
  }

  it('with --base-url https://host/docs the draft keeps the browser route and runs at /docs/about, never /docs/docs/about', async () => {
    const baseURL = `${site.url}/docs`;
    site.requests.length = 0;
    const { dir, text } = await draftIn(baseURL);
    const { frontmatter } = parseSpec(text, '/x/docs-about.md', '/x').spec;
    expect([frontmatter.route, frontmatter.url]).toEqual(['/docs/about', '/about']);
    // the draft visited the page where it lives
    expect(site.requests.map((q) => q.url)).toContain('/docs/about');
    site.requests.length = 0;
    expect(await runApproved(dir, text)).toEqual([`${site.url}/docs/about`]);
    expect(site.requests.map((q) => q.url)).not.toContain('/docs/docs/about');
    expect(site.requests.map((q) => q.url)).toContain('/docs/about');
  });

  it('with a baseURL that has no path the draft carries no url and runs at /docs/about (control)', async () => {
    const { dir, text } = await draftIn(site.url);
    const { frontmatter } = parseSpec(text, '/x/docs-about.md', '/x').spec;
    expect([frontmatter.route, frontmatter.url]).toEqual(['/docs/about', undefined]);
    expect(await runApproved(dir, text)).toEqual([`${site.url}/docs/about`]);
  });
});
