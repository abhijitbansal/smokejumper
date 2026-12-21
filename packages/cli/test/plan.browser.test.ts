import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSpecs } from '@smokejumper/spec';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI } from '../../ai/test/helpers/fake-openai';
import { page, runCli, tempProject } from './helpers';

describe('plan command', () => {
  let site: TestServer;
  let fake: FakeOpenAI;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(`<!doctype html><html lang="en"><head><title>Home | Shop</title></head><body><main><h1>Home</h1><a href="/about">About</a> <a href="/contact">Contact</a> <a href="/gone">Gone</a> <a href="/logout">Log out</a></main></body></html>`),
        '/about': respond.html(page('<p>About us</p>')),
        '/contact': respond.html(`<!doctype html><html lang="en"><head><title>Contact</title></head><body><main><h1>Contact us</h1><a href="/">Home</a></main></body></html>`),
      },
    });
    fake = await startFakeOpenAI(() => ({
      body: chatCompletion(JSON.stringify({ purpose: 'Drafted by the fake model.', flows: [], invariants: ['The page has a heading'] }), { prompt_tokens: 500, completion_tokens: 50 }),
    }));
  });
  afterAll(async () => {
    await site.close();
    await fake.close();
  });

  const config = (model = '') =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440]${model} });\n`;
  const EXISTING = '---\nroute: /about\npurpose: Hand written.\nstatus: approved\n---\n\nKeep me.\n';
  const project = (files: Record<string, string> = {}, model = '') =>
    tempProject({ 'smokejumper.config.ts': config(model), 'smokejumper/specs/about.md': EXISTING, ...files }, { linkCli: true });
  const specsOf = async (cwd: string) => (await readdir(join(cwd, 'smokejumper', 'specs'))).sort();

  const idsOf = async (cwd: string) => (await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd)).specs.map((s) => s.id);

  it('--all --no-model drafts a valid draft spec for every crawled route without one, as entries of specs.yaml, and skips the one that has a spec', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(await specsOf(cwd)).toEqual(['about.md', 'specs.yaml']);
    expect(await readFile(join(cwd, 'smokejumper/specs/about.md'), 'utf8')).toBe(EXISTING);
    const loaded = await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd);
    expect(loaded.errors).toEqual([]);
    const drafts = loaded.specs.filter((s) => s.id !== 'about');
    expect(drafts.map((s) => [s.id, s.frontmatter.route, s.frontmatter.status, s.frontmatter.purpose, s.frontmatter.flows])).toEqual([
      ['index', '/', 'draft', 'Home | Shop', []],
      ['contact', '/contact', 'draft', 'Contact', []],
    ]);
    expect(drafts[0]!.body).toContain('TODO');
    expect(r.stderr).toContain('plan: drafted 2 specs (skeletons), skipped 1 that already have a spec');
    expect(r.stderr).toContain(`  index in ${join('smokejumper', 'specs', 'specs.yaml')}  /\n`);
    expect(r.stderr).toContain(`  contact in ${join('smokejumper', 'specs', 'specs.yaml')}  /contact\n`);
  });

  it('--format md writes the same drafts as .md files', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '--all', '--no-model', '--format', 'md'], { cwd });
    expect(r.code).toBe(0);
    expect(await specsOf(cwd)).toEqual(['about.md', 'contact.md', 'index.md']);
    expect(r.stderr).toContain(`  ${join('smokejumper', 'specs', 'contact.md')}  /contact\n`);
  });

  it('a human edit survives a re-plan: the edited entry is byte-identical and nothing new is drafted', async () => {
    const cwd = await project();
    await runCli(['plan', '--all', '--no-model'], { cwd });
    const file = join(cwd, 'smokejumper/specs/specs.yaml');
    const first = await readFile(file, 'utf8');
    expect(first).toContain('purpose: Contact # from: plan skeleton\n');
    const edited = first.replace('purpose: Contact # from: plan skeleton\n', 'purpose: Contact form, edited by a person\n');
    await writeFile(file, edited);
    const again = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(again.code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(edited);
    expect(await specsOf(cwd)).toEqual(['about.md', 'specs.yaml']);
    expect(await idsOf(cwd)).toEqual(['about', 'index', 'contact']);
    expect(again.stderr).toContain('plan: drafted 0 specs');
  });

  it('a route planned later is added to specs.yaml and the entries already there stay as they were', async () => {
    const cwd = await project();
    await runCli(['plan', '/contact', '--no-model'], { cwd });
    const file = join(cwd, 'smokejumper/specs/specs.yaml');
    const first = await readFile(file, 'utf8');
    await runCli(['plan', '/', '--no-model'], { cwd });
    const second = await readFile(file, 'utf8');
    expect(second.startsWith(first)).toBe(true);
    expect(await idsOf(cwd)).toEqual(['about', 'contact', 'index']);
  });

  it('a file that is already there is never overwritten even when its route differs: the draft takes the next free id', async () => {
    const cwd = await project({ 'smokejumper/specs/contact.md': '---\nroute: /other\npurpose: Not the contact page.\nstatus: approved\n---\n' });
    await runCli(['plan', '/contact', '--no-model'], { cwd });
    expect(await readFile(join(cwd, 'smokejumper/specs/contact.md'), 'utf8')).toContain('Not the contact page.');
    expect(await specsOf(cwd)).toEqual(['about.md', 'contact.md', 'specs.yaml']);
    expect(await idsOf(cwd)).toEqual(['about', 'contact', 'contact-2']);
  });

  it('with a model, drafts use the planner answer, one call per page, and write llm.jsonl', async () => {
    fake.requests.length = 0;
    const cwd = await project({}, `, model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5' }`);
    const r = await runCli(['plan', '--all'], { cwd });
    expect(r.code).toBe(0);
    expect(fake.requests).toHaveLength(2);
    const loaded = await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd);
    expect(loaded.errors).toEqual([]);
    const drafts = loaded.specs.filter((s) => s.id !== 'about');
    expect(drafts.map((s) => [s.frontmatter.purpose, s.frontmatter.invariants, s.frontmatter.status])).toEqual([
      ['Drafted by the fake model.', ['The page has a heading'], 'draft'],
      ['Drafted by the fake model.', ['The page has a heading'], 'draft'],
    ]);
    expect(r.stderr).toContain('plan: drafted 2 specs (2 by the model)');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const runId = (await readdir(runsDir)).find((n) => n !== 'latest.txt');
    expect((await readFile(join(runsDir, runId!, 'llm.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(2);
    const planPrompt = JSON.stringify(fake.requests[0]!.body.messages);
    expect(planPrompt).toContain('heading');
  });

  // F16: the folder of llm.jsonl holds no report, so `latest` keeps naming the run before it
  it('with a model it leaves latest.txt on the last run that has a report, so report with no run still finds it', async () => {
    const seeded = '20261201-100000-abcd';
    const cwd = await project({ [`.smokejumper/runs/${seeded}/report.html`]: '<!doctype html>', '.smokejumper/runs/latest.txt': `${seeded}\n` }, `, model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5' }`);
    const planned = await runCli(['plan', '/contact'], { cwd });
    expect(planned.code).toBe(0);
    const runsDir = join(cwd, '.smokejumper', 'runs');
    expect((await readdir(runsDir)).sort()).toHaveLength(3); // the seeded run, the folder of llm.jsonl and latest.txt
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${seeded}\n`);
    const reported = await runCli(['report', '--print'], { cwd });
    expect(reported.code).toBe(0);
    expect(reported.stdout).toBe(`${join(runsDir, seeded, 'report.html')}\n`);
  });

  // Owner ruling of 2026-12-20: every flow change is a proposal, with no exception for the tool's own planner model (D372). A draft spec runs like
  // any other, and the model reads the same page text that may steer a flow to `Click Cancel subscription`.
  describe('the flows a model drafts are a proposal, never written into the draft (B1, D372)', () => {
    const FLOW = { id: 'open-contact', steps: ['Click Contact'], expect: 'shows "Contact us"' };
    let flowFake: FakeOpenAI;
    beforeAll(async () => {
      flowFake = await startFakeOpenAI(() => ({
        body: chatCompletion(JSON.stringify({ purpose: 'Drafted with a flow.', flows: [FLOW], invariants: ['The page has a heading'] }), { prompt_tokens: 500, completion_tokens: 50 }),
      }));
    });
    afterAll(async () => {
      await flowFake.close();
    });
    const withFlows = () => project({}, `, model: { baseURL: '${flowFake.baseURL}', name: 'claude-haiku-4-5' }`);
    const runDirOf = async (cwd: string): Promise<string> => {
      const runsDir = join(cwd, '.smokejumper', 'runs');
      const id = (await readdir(runsDir)).find((n) => n !== 'latest.txt');
      return join(runsDir, id!);
    };
    const specsOf2 = async (cwd: string) => (await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd)).specs.filter((s) => s.id !== 'about');

    it('writes each draft with no flow and puts the flow into spec-proposals.json of the run folder, as a pending proposal', async () => {
      const cwd = await withFlows();
      const r = await runCli(['plan', '--all'], { cwd });
      expect(r.code).toBe(0);
      expect((await specsOf2(cwd)).map((s) => [s.id, s.frontmatter.status, s.frontmatter.purpose, s.frontmatter.flows])).toEqual([
        ['index', 'draft', 'Drafted with a flow.', []],
        ['contact', 'draft', 'Drafted with a flow.', []],
      ]);
      expect(await readFile(join(cwd, 'smokejumper/specs/specs.yaml'), 'utf8')).not.toContain('Click Contact');
      const run = await runDirOf(cwd);
      const stored = JSON.parse(await readFile(join(run, 'spec-proposals.json'), 'utf8')) as { source: string; stamp: Record<string, string>; proposals: Array<Record<string, any>> };
      expect(stored.source).toBe('plan');
      expect(stored.stamp.model).toBe('claude-sonnet-5-5'); // the planner model of the config (its default), the one the drafts name
      expect(stored.proposals.map((p) => [p.specId, p.status, p.why, p.changes])).toEqual([
        ['contact', 'draft', 'flows', [{ field: 'flows', before: [], after: [FLOW] }]],
        ['index', 'draft', 'flows', [{ field: 'flows', before: [], after: [FLOW] }]],
      ]);
      expect(r.stderr).toContain('spec contact: proposal (flows)');
      expect(r.stderr).toContain(`smokejumper spec proposals '${run}'`);
    });

    it('lists them as pending, and spec accept with the digest writes the flow into the draft after the yes', async () => {
      const cwd = await withFlows();
      await runCli(['plan', '/contact'], { cwd });
      const run = await runDirOf(cwd);
      const listed = await runCli(['spec', 'proposals', run, '--json'], { cwd });
      expect(listed.code).toBe(0);
      const [item] = (JSON.parse(listed.stdout) as { proposals: Array<Record<string, any>> }).proposals;
      expect(item).toMatchObject({ specId: 'contact', why: 'flows', state: 'pending' });
      const accepted = await runCli(['spec', 'accept', run, 'contact', '--proposal', item!.digest as string], { cwd });
      expect(accepted.code).toBe(0);
      expect((await specsOf2(cwd)).map((s) => [s.id, s.frontmatter.flows])).toEqual([['contact', [FLOW]]]);
    });

    it('--format md writes a .md draft with no flow as well', async () => {
      const cwd = await withFlows();
      const r = await runCli(['plan', '/contact', '--format', 'md'], { cwd });
      expect(r.code).toBe(0);
      expect(await specsOf(cwd)).toEqual(['about.md', 'contact.md']);
      expect(await readFile(join(cwd, 'smokejumper/specs/contact.md'), 'utf8')).not.toContain('Click Contact');
      expect((await specsOf2(cwd))[0]!.frontmatter.flows).toEqual([]);
      expect(JSON.parse(await readFile(join(await runDirOf(cwd), 'spec-proposals.json'), 'utf8')).proposals).toHaveLength(1);
    });

    it('a model that drafts no flow leaves no spec-proposals.json and no proposal line (control)', async () => {
      fake.requests.length = 0;
      const cwd = await project({}, `, model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5' }`);
      const r = await runCli(['plan', '--all'], { cwd });
      expect(r.code).toBe(0);
      expect(fake.requests).toHaveLength(2);
      expect(await readdir(await runDirOf(cwd))).toEqual(['llm.jsonl']);
      expect(r.stderr).not.toContain('proposal (flows)');
    });

    // R13: the advice `plan` itself gives (the unit test plan-left-out-advice.test.ts pins the text; this one pins that `plan` passes it)
    it('names the flows it cannot keep when more than 200 drafts have one, and how to get them back', async () => {
      const pages = Array.from({ length: 201 }, (_, i) => `/p${String(i).padStart(3, '0')}`);
      const routes: Record<string, ReturnType<typeof respond.html>> = {
        '/': respond.html(`<!doctype html><html lang="en"><head><title>Home</title></head><body><main><h1>Home</h1>${pages.map((p) => `<a href="${p}">${p}</a>`).join(' ')}</main></body></html>`),
      };
      for (const p of pages) routes[p] = respond.html(page('<p>A page</p>'));
      const big = await startServer({ routes });
      try {
        const cwd = await tempProject(
          {
            'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${big.url}', viewports: [1440], crawl: { maxPages: 300 }, model: { baseURL: '${flowFake.baseURL}', name: 'claude-haiku-4-5' } });\n`,
          },
          { linkCli: true },
        );
        const r = await runCli(['plan', '--all'], { cwd });
        expect(r.code).toBe(0);
        // 202 pages are drafted (the home page and 201 more), so the 2 whose ids sort last do not fit in the 200 places
        expect(r.stderr).toContain('the flows of 2 drafts were left out (spec p199, p200): they are not kept (plan skips a route that a draft covers: delete that draft and plan its route again, or run plan --refresh <route> for it)');
        expect(JSON.parse(await readFile(join(await runDirOf(cwd), 'spec-proposals.json'), 'utf8')).proposals).toHaveLength(200);
      } finally {
        await big.close();
      }
    });

    it('--no-model drafts a skeleton and makes no run folder (control)', async () => {
      flowFake.requests.length = 0;
      const cwd = await withFlows();
      const r = await runCli(['plan', '/contact', '--no-model'], { cwd });
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('proposal (flows)');
      expect(flowFake.requests.length).toBe(0);
    });
  });

  describe('a page that redirects to another origin', () => {
    let elsewhere: TestServer;
    let shop: TestServer;
    beforeAll(async () => {
      elsewhere = await startServer({ routes: { '/landing': respond.html(page('<h1>Elsewhere</h1><p>Foreign secret</p>')) } });
      shop = await startServer({
        routes: {
          '/': respond.html(`<!doctype html><html lang="en"><head><title>Home | Shop</title></head><body><main><h1>Home</h1><a href="/about">About</a> <a href="/hop">Hop</a></main></body></html>`),
          '/about': respond.html(page('<p>About us</p>')),
          '/hop': (req, res) => respond.redirect(`${elsewhere.url}/landing`)(req, res),
        },
      });
    });
    afterAll(async () => {
      await shop.close();
      await elsewhere.close();
    });
    const shopProject = (model = '') =>
      tempProject(
        { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${shop.url}', viewports: [1440]${model} });\n` },
        { linkCli: true },
      );

    it('plan --all does not draft it and sends none of its content to the model', async () => {
      fake.requests.length = 0;
      const cwd = await shopProject(`, model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5' }`);
      const r = await runCli(['plan', '--all'], { cwd });
      expect(r.code).toBe(0);
      expect(await specsOf(cwd)).toEqual(['specs.yaml']);
      expect(await idsOf(cwd)).toEqual(['index', 'about']);
      expect(fake.requests).toHaveLength(2);
      expect(JSON.stringify(fake.requests.map((q) => q.body.messages))).not.toContain('Foreign secret');
    });

    it('plan /hop exits 2 and names the other origin', async () => {
      const cwd = await shopProject();
      const r = await runCli(['plan', '/hop', '--no-model'], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`cannot plan /hop: redirected to another origin (${elsewhere.url})`);
      expect(r.stderr).toContain(`cannot plan /hop: redirected to another origin (${elsewhere.url}); set baseURL in the config (or pass --base-url) to that origin and plan again\n`);
      expect(await readdir(join(cwd, 'smokejumper', 'specs')).catch(() => [])).toEqual([]);
    });

    it('plan --all from a start page that redirects to another origin exits 2 with the same hint', async () => {
      const moved = await startServer({ routes: { '/': (req, res) => respond.redirect(`${elsewhere.url}/landing`)(req, res) } });
      try {
        const cwd = await tempProject(
          { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${moved.url}', viewports: [1440] });\n` },
          { linkCli: true },
        );
        const r = await runCli(['plan', '--all', '--no-model'], { cwd });
        expect(r.code).toBe(2);
        expect(r.stderr).toContain(`error: cannot plan ${moved.url}/: redirected to another origin (${elsewhere.url}); set baseURL in the config (or pass --base-url) to that origin and plan again\n`);
        expect(await readdir(join(cwd, 'smokejumper', 'specs')).catch(() => [])).toEqual([]);
      } finally {
        await moved.close();
      }
    });

    it('a failure that is not a redirect gets no such hint (control)', async () => {
      const cwd = await shopProject();
      const r = await runCli(['plan', '/missing', '--no-model'], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('cannot plan /missing: status 404');
      expect(r.stderr).not.toContain('set baseURL');
    });
  });

  it('a route URL on another origin is named without its credentials (D178)', async () => {
    const cwd = await project();
    const other = site.url.replace('://127.0.0.1', '://localhost'); // another host, so another origin; nothing is requested from it
    const r = await runCli(['plan', `${other.replace('://', '://ci:s3cret@')}/x?token=abc123xyz`, '--no-model'], { cwd });
    expect(r.code).toBe(2);
    // positive control: the message under test, with the host kept
    expect(r.stderr).toContain(`error: ${other.replace('://', '://REDACTED@')}/x?token=REDACTED is on another origin than ${site.url}\n`);
    expect(r.stderr).not.toContain('s3cret');
    expect(r.stderr).not.toContain('abc123xyz');
  });

  it('a protocol-relative route with credentials is named without them (D178)', async () => {
    const cwd = await project();
    const other = site.url.replace('http://127.0.0.1', 'localhost'); // host:port of another origin; nothing is requested from it
    const r = await runCli(['plan', `//ci:s3cret@${other}/x`, '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: //REDACTED@${other}/x is on another origin than ${site.url}\n`);
    expect(r.stderr).not.toContain('s3cret');
  });

  it('--no-model never contacts the model, even when one is configured', async () => {
    fake.requests.length = 0;
    const cwd = await project({}, `, model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5' }`);
    await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(fake.requests).toHaveLength(0);
  });

  it('without a key, the no-model warning says specs are drafted as skeletons, not the run wording about flows and judgment', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '--all'], { cwd, env: { SMOKEJUMPER_API_KEY: '' } });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: no model: SMOKEJUMPER_API_KEY is not set, so the CLI calls no model: specs are drafted as skeletons\n');
    expect(r.stderr).not.toContain('flows replay');
    expect(r.stderr).not.toContain('coding agent');
    expect(r.stderr).toContain('plan: drafted 2 specs (skeletons)'); // positive control: the run reached the drafts
  });

  it('plans one route given as a path or a full URL', async () => {
    const byPath = await project();
    expect((await runCli(['plan', '/contact', '--no-model'], { cwd: byPath })).code).toBe(0);
    expect(await specsOf(byPath)).toEqual(['about.md', 'specs.yaml']);
    expect(await idsOf(byPath)).toEqual(['about', 'contact']);
    const byUrl = await project();
    await runCli(['plan', `${site.url}/contact`, '--no-model'], { cwd: byUrl });
    expect(await specsOf(byUrl)).toEqual(['about.md', 'specs.yaml']);
    expect(await idsOf(byUrl)).toEqual(['about', 'contact']);
  });

  it('--base-url overrides the config, and a route that does not exist is an error', async () => {
    const cwd = await project();
    const ok = await runCli(['plan', '/contact', '--no-model', '--base-url', site.url], { cwd });
    expect(ok.code).toBe(0);
    const missing = await runCli(['plan', '/gone', '--no-model'], { cwd });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('/gone');
  });

  it('exits 2 without a route or --all, without a config, and when the site is unreachable', async () => {
    const cwd = await project();
    const none = await runCli(['plan', '--no-model'], { cwd });
    expect(none.code).toBe(2);
    expect(none.stderr).toContain('--all');
    const noConfig = await runCli(['plan', '--all', '--no-model'], { cwd: await tempProject() });
    expect(noConfig.code).toBe(2);
    expect(noConfig.stderr).toContain('smokejumper init');
    const dead = await startServer();
    const url = dead.url;
    await dead.close();
    const unreachable = await runCli(['plan', '--all', '--no-model', '--base-url', url], { cwd });
    expect(unreachable.code).toBe(2);
    expect(unreachable.stderr).toContain(`cannot reach ${url}`);
  });
});
