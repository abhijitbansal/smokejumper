// `run --ci` through the built command (D610, D611): the report, summary.md and the terminal say what CI left out, a model is
// called only when the config asks for one, and a key that is not there fails no pull request.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI } from '../../ai/test/helpers/fake-openai';
import { commitAll, git, scrubGitEnv } from './git-repo';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

scrubGitEnv();

const NOISY = page('<p>Hello.</p><script>console.error("the cart could not be read")</script>');
const QUIET = page('<p>Hello.</p>');
const SPEC = (route: string, source: string, rest = '') => `---\nroute: ${route}\npurpose: test\nviewports: [1440]\nstatus: approved\nsources:\n  - ${source}\n${rest}---\n`;
/** A step that no rule can take, so it needs a model. */
const JOURNEY = 'flows:\n  - id: think\n    steps:\n      - Decide which of the two is the better offer\n';
/** The base branch of the pull request, as a runner names it; the key and the base of the machine that runs the tests are taken out. */
const ENV = { GITHUB_BASE_REF: 'main', SMOKEJUMPER_API_KEY: '' };

describe('run --ci', () => {
  let site: TestServer;
  let model: FakeOpenAI;
  beforeAll(async () => {
    site = await startServer({ routes: { '/noisy': respond.html(NOISY), '/quiet': respond.html(QUIET) } });
    model = await startFakeOpenAI(() => ({ body: chatCompletion('{}') }));
  });
  afterAll(async () => {
    await site.close();
    await model.close();
  });

  /** A repository whose branch changes the source of the noisy page, so CI runs that spec and not the other. */
  async function project(settings: Record<string, unknown>, journey = ''): Promise<string> {
    const cwd = await tempProject({
      'smokejumper.config.yaml': configYaml({ baseURL: site.url, viewports: [1440], ...settings }),
      'smokejumper/specs/noisy.md': SPEC('/noisy', 'src/noisy.txt', journey),
      'smokejumper/specs/quiet.md': SPEC('/quiet', 'src/quiet.txt'),
      'src/noisy.txt': 'one\n',
      'src/quiet.txt': 'one\n',
      '.gitignore': '.smokejumper/\n',
    });
    git(cwd, 'init', '-q', '-b', 'main');
    commitAll(cwd, 'base');
    git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(cwd, 'checkout', '-q', '-b', 'feature');
    await writeFile(join(cwd, 'src/noisy.txt'), 'two\n');
    commitAll(cwd, 'change');
    return cwd;
  }

  const routes = (report: { pages: Array<{ route: string }> }) => report.pages.map((p) => p.route);

  it('runs the affected spec with the checks of the block, and says in all three places what it left out', async () => {
    const cwd = await project({ ci: { checks: ['overflow'] } });

    const r = await runCli(['run', '--ci'], { cwd, env: ENV });

    expect(r.code).toBe(0);
    const { report, dir } = await latestRun(cwd);
    expect(routes(report)).toEqual(['/noisy']);
    expect(report.run.changed).toEqual({ base: 'origin/main' });
    expect(report.run.ci).toEqual({ ai: 'off' });
    expect(report.run.looked.checks).toEqual(['overflow']);
    expect(report.run.looked.off).toContain('console');
    const note = /^CI did not run everything: only the specs the change affects ran; checks switched off: .*console.*; AI off, so no model was called\.$/m;
    expect(r.stderr).toMatch(note);
    expect(await readFile(join(dir, 'summary.md'), 'utf8')).toContain('CI did not run everything: only the specs the change affects ran;');
    expect(await readFile(join(dir, 'report.html'), 'utf8')).toContain('data-field="ci"');
  });

  // the control of the run above: the fault is there, and the check that was off finds it
  it('fails for that check when a flag wins over the block', async () => {
    const cwd = await project({ ci: { checks: ['overflow'] } });

    const r = await runCli(['run', '--ci', '--checks', 'console', '--scope', 'all'], { cwd, env: ENV });

    expect(r.code).toBe(1);
    const { report } = await latestRun(cwd);
    expect(routes(report).sort()).toEqual(['/noisy', '/quiet']);
    expect(report.findings.map((f: { source: string }) => f.source)).toEqual(['console']);
    expect(report.run).not.toHaveProperty('changed');
  });

  it('calls the model only when ai is on', async () => {
    const settings = { model: { baseURL: model.baseURL }, ci: { checks: ['overflow'] } };
    model.requests.length = 0;
    await runCli(['run', '--ci'], { cwd: await project(settings, JOURNEY), env: ENV });
    expect(model.requests).toHaveLength(0);

    const cwd = await project(settings, JOURNEY);
    await runCli(['run', '--ci', '--ai', 'on'], { cwd, env: ENV });
    expect(model.requests.length).toBeGreaterThan(0);
    expect((await latestRun(cwd)).report.run.ci).toEqual({ ai: 'on' });
  });

  it('does not fail a pull request for a key that is not there, and says so', async () => {
    // the console error of the page is not what is asked about here
    const cwd = await project({ ci: { ai: 'on' }, checks: { console: { enabled: false } } }, JOURNEY);

    const r = await runCli(['run', '--ci'], { cwd, env: ENV });

    expect(r.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.run.ci).toEqual({ ai: 'no-key' });
    expect(report.flows.map((f: { status: string }) => f.status)).toEqual(['skipped-no-model']);
    expect(report.warnings.join('\n')).toContain('no model: SMOKEJUMPER_API_KEY is not set');
    expect(r.stderr).toContain('AI is on and no model key is set, so no model was called; 1 flow that needs a model did not run.');

    // the same journey without --ci leaves the run incomplete: only CI that asked for AI excuses it
    expect((await runCli(['run'], { cwd, env: ENV })).code).toBe(3);
  });

  it('says what it left out when the change affects no spec', async () => {
    const cwd = await project({});
    await writeFile(join(cwd, 'src/noisy.txt'), 'one\n');
    commitAll(cwd, 'back');

    const r = await runCli(['run', '--ci'], { cwd, env: ENV });

    expect(r.code).toBe(0);
    expect(r.stderr).toContain('no specs affected by origin/main...HEAD');
    expect(r.stderr).toContain('CI did not run everything: no spec is affected by this change, so nothing was tested; AI off, so no model was called.');
  });
});
