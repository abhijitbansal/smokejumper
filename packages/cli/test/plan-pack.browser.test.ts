import { readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSpecs } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI } from '../../ai/test/helpers/fake-openai';
import { page, runCli, tempProject, configYaml } from './helpers';

// `plan --pack` (D237): the evidence for an agent's own model to draft the specs from, written as files. It visits the
// pages as `plan` does and makes no model call: the fake OpenAI server is configured as the model, so a call would show.

describe('plan --pack', () => {
  let site: TestServer;
  let fake: FakeOpenAI;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(
          `<!doctype html><html lang="en"><head><title>Home | Shop</title></head><body><main><h1>Home</h1><a href="/about">About</a> <a href="/deals?token=abc123secret">Deals</a></main></body></html>`,
        ),
        '/about': respond.html(page('<p>About us</p>')),
        '/deals': respond.html(page('<p>Deals</p>')),
        '/cart;jsessionid=secretvalue': respond.html(page('<p>Cart</p>')),
        '/products/1': respond.html(page('<h2>Product 1</h2>')),
        '/links': respond.html(
          page(
            `<a href="/ok">Ok</a> <a href="https://elsewhere.example/x">Elsewhere</a> <a href="javascript:alert(1)">Script</a> <a href="mailto:a@example.com">Mail</a> <a href="/long?q=${'a'.repeat(400)}">Long</a>`,
          ),
        ),
      },
    });
    fake = await startFakeOpenAI(() => ({ body: chatCompletion(JSON.stringify({ purpose: 'Never asked.', flows: [], invariants: [] }), { prompt_tokens: 1, completion_tokens: 1 }) }));
  });
  afterAll(async () => {
    await site.close();
    await fake.close();
  });

  const ABOUT = '---\nroute: /about\npurpose: Hand written.\nstatus: approved\n---\n\nKeep me.\n';
  const DEALS = '---\nroute: /deals\npurpose: Hand written.\nstatus: approved\n---\n';
  const config = (extra: Record<string, unknown> = {}, baseURL = site.url) =>
    configYaml({ baseURL, viewports: [1440], model: { baseURL: fake.baseURL, name: 'claude-haiku-4-5' }, ...extra });
  const project = () =>
    tempProject({ 'smokejumper.config.yaml': config(), 'smokejumper/specs/about.md': ABOUT, 'smokejumper/specs/deals.md': DEALS });
  const runDirOf = async (cwd: string) => {
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = (await readdir(runsDir)).find((n) => n !== 'latest.txt') as string;
    return join(runsDir, id);
  };
  const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));

  it('--all writes a pack for the uncovered route only, with screenshot, page text and links, and makes no model call', async () => {
    fake.requests.length = 0;
    const cwd = await project();

    const r = await runCli(['plan', '--all', '--pack'], { cwd });

    expect(r.code).toBe(0);
    expect(fake.requests).toHaveLength(0);
    const runDir = await runDirOf(cwd);
    expect(await readdir(runDir)).toEqual(['plan']);
    expect((await readdir(join(runDir, 'plan'))).sort()).toEqual(['1.png', '1.yml', 'drafts.schema.json', 'pack.json', 'pack.md']);
    const pack = await readJson(join(runDir, 'plan', 'pack.json'));
    expect(pack).toMatchObject({
      schemaVersion: 1,
      runDir,
      configPath: join(cwd, 'smokejumper.config.yaml'),
      specsDir: join(cwd, 'smokejumper', 'specs'),
      baseURL: site.url,
      answerPath: join(runDir, 'plan', 'answer.json'),
    });
    expect(pack.routes).toEqual([
      {
        route: '/',
        url: `${site.url}/`,
        title: 'Home | Shop',
        links: [`${site.url}/about`, `${site.url}/deals?token=REDACTED`],
        screenshot: join('plan', '1.png'),
        snapshot: join('plan', '1.yml'),
      },
    ]);
    expect((await readFile(join(runDir, 'plan', '1.png'))).subarray(1, 4).toString()).toBe('PNG');
    expect(await readFile(join(runDir, 'plan', '1.yml'), 'utf8')).toContain('heading "Home"');
    // the specs folder holds the two specs that were there: a pack writes no spec
    expect((await readdir(join(cwd, 'smokejumper', 'specs'))).sort()).toEqual(['about.md', 'deals.md']);
    expect(await readFile(join(cwd, 'smokejumper', 'specs', 'about.md'), 'utf8')).toBe(ABOUT);
  });

  it('names its run log by the run folder it makes, so the pack and the log can be found from each other (D344)', async () => {
    const cwd = await project();
    const logDir = await makeTempDir('sj-pack-logs-');

    const r = await runCli(['plan', '--all', '--pack'], { cwd, env: { SMOKEJUMPER_LOG_DIR: logDir } });

    expect(r.code).toBe(0);
    const runId = basename(await runDirOf(cwd));
    expect(await readdir(logDir)).toEqual([`${runId}.jsonl`]);
    const events = (await readFile(join(logDir, `${runId}.jsonl`), 'utf8')).split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { event: string }).event);
    expect(events[0]).toBe('start');
    expect(events.at(-1)).toBe('end');
  });

  it('redacts a credential in a link from every file of the pack', async () => {
    const cwd = await project();
    await runCli(['plan', '--all', '--pack'], { cwd });
    const dir = join(await runDirOf(cwd), 'plan');
    for (const name of ['pack.md', 'pack.json', '1.yml']) expect(await readFile(join(dir, name), 'utf8'), name).not.toContain('abc123secret');
  });

  it('shows text that the page hides in tag characters as codes', async () => {
    const own = await startServer({ routes: { '/': respond.html(page('<h1>Home&#xE0067;&#xE006F;</h1>')) } });
    try {
      const cwd = await tempProject({ 'smokejumper.config.yaml': config({}, own.url) });
      expect((await runCli(['plan', '/', '--pack'], { cwd })).code).toBe(0);
      expect(await readFile(join(await runDirOf(cwd), 'plan', '1.yml'), 'utf8')).toContain('heading "Home\\u{E0067}\\u{E006F}"');
    } finally {
      await own.close();
    }
  });

  // D232: redact the whole text, then cut. A cut first can end inside user info, before its "@", and the redaction no longer sees it.
  it('redacts the page text before it cuts it at 12,000 characters, so user info that the cut would split does not reach the pack', async () => {
    const credential = 'https://ci:hunter2@internal.example/x';
    const packText = async (body: string) => {
      const own = await startServer({ routes: { '/': respond.html(page(body)) } });
      try {
        const cwd = await tempProject({ 'smokejumper.config.yaml': config({}, own.url) });
        expect((await runCli(['plan', '/', '--pack'], { cwd })).code).toBe(0);
        return await readFile(join(await runDirOf(cwd), 'plan', '1.yml'), 'utf8');
      } finally {
        await own.close();
      }
    };
    // the probe: where the text of a paragraph starts in the page text file
    const start = (await packText('<p>MARKER</p>')).indexOf('MARKER');
    expect(start).toBeGreaterThan(0);
    // the padding puts the "@" of the credential at character 12,000: the text that is cut ends in "https://ci:hunter2"
    const padding = 'a'.repeat(12_000 - start - 1 - 'https://ci:hunter2'.length);

    const text = await packText(`<p>${padding} ${credential}</p>`);

    // (booleans, not toContain: the text is 12,000 characters long and would fill the failure message)
    expect(text.includes('hunter2'), 'the password reached the page text file').toBe(false);
    // the cut falls inside the address, so the whole word goes: no half of it, and no half of a name, is left
    expect(text.includes('https://'), 'a half of the address was kept').toBe(false);
    expect(text.trimEnd().endsWith('a\n[truncated]'), 'the text was cut after a whole word').toBe(true);
    // and an address that the kept part holds whole is redacted
    expect((await packText(`<p>${padding.slice(0, -100)} ${credential} ${'b '.repeat(100)}</p>`)).includes('https://REDACTED@internal.example/x')).toBe(true);
  });

  /** the width of a PNG, from its header */
  const widthOf = async (file: string): Promise<number> => (await readFile(file)).readUInt32BE(16);

  it('takes its pictures at the widths a run uses: the widest of the config, where flows are played, and the narrowest', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': config({ viewports: [768, 1920, 390] }) });
    expect((await runCli(['plan', '/about', '--pack'], { cwd })).code).toBe(0);
    const dir = join(await runDirOf(cwd), 'plan');

    expect([await widthOf(join(dir, '1.png')), await widthOf(join(dir, '1-narrow.png'))]).toEqual([1920, 390]);
    expect((await readJson(join(dir, 'pack.json'))).routes[0]).toMatchObject({ screenshot: join('plan', '1.png'), narrowScreenshot: join('plan', '1-narrow.png') });
  });

  it('takes one picture for a config with one width, at that width', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': config({ viewports: [1280] }) });
    expect((await runCli(['plan', '/about', '--pack'], { cwd })).code).toBe(0);
    const dir = join(await runDirOf(cwd), 'plan');

    expect(await widthOf(join(dir, '1.png'))).toBe(1280);
    expect((await readdir(dir)).filter((name) => name.endsWith('.png'))).toEqual(['1.png']);
  });

  it('marks a link that opens a new tab, and one that the narrowest width hides', async () => {
    const own = await startServer({
      routes: {
        '/': respond.html(
          '<!doctype html><html lang="en"><head><title>Nav</title><style>@media (max-width: 600px) { .wide { display: none } }</style></head><body><nav><a class="wide" href="/docs">Docs</a> <a href="/out" target="_blank">Out</a> <a href="/home">Home</a></nav></body></html>',
        ),
      },
    });
    try {
      const cwd = await tempProject({ 'smokejumper.config.yaml': config({ viewports: [1440, 375] }, own.url) });
      expect((await runCli(['plan', '/', '--pack'], { cwd })).code).toBe(0);
      const dir = join(await runDirOf(cwd), 'plan');
      const pack = await readJson(join(dir, 'pack.json'));

      expect(pack.widths).toEqual([1440, 375]);
      expect(pack.routes[0].newTabLinks).toEqual([`${own.url}/out`]);
      expect(pack.routes[0].narrowHiddenLinks).toEqual([`${own.url}/docs`]);
      expect(await readFile(join(dir, 'pack.md'), 'utf8')).toContain(`  - \`${own.url}/docs\` (hidden at 375 px)`);
    } finally {
      await own.close();
    }
  });

  it('holds only same-origin http(s) links, each clipped to 300 characters, and no other site, script or mail link', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': config() });

    const r = await runCli(['plan', '/links', '--pack'], { cwd });

    expect(r.code).toBe(0);
    const dir = join(await runDirOf(cwd), 'plan');
    const long = `${site.url}/long?q=${'a'.repeat(400)}`;
    const pack = await readJson(join(dir, 'pack.json'));
    expect(pack.routes[0].links).toEqual([`${site.url}/ok`, `${long.slice(0, 300)}…`]);
    const md = await readFile(join(dir, 'pack.md'), 'utf8');
    expect(md).toContain('- Links (2, same-origin only):');
    for (const text of ['elsewhere.example', 'javascript:', 'mailto:', 'a'.repeat(301)]) expect(md, text).not.toContain(text);
  });

  it('packs no page whose path holds a credential, and prints the credential nowhere', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': config() });

    const r = await runCli(['plan', '/cart;jsessionid=secretvalue', '--pack'], { cwd });

    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: skipped /cart;jsessionid=REDACTED: its path holds a credential or an email address, and a spec holds no such value and no mask\n');
    expect(r.stderr).toContain('plan --pack: no route to pack\n');
    expect(`${r.stdout}${r.stderr}`).not.toContain('secretvalue');
    expect(r.stdout).toBe('');
  });

  it('prints the path of pack.md, and the pack names the exact ingest command', async () => {
    const cwd = await project();

    // the command is written as the tool was started (D533), here by npx, whatever started the tests
    const r = await runCli(['plan', '--all', '--pack'], { cwd, env: { npm_config_user_agent: 'npm/11.0.0' } });

    const runDir = await runDirOf(cwd);
    expect(r.stdout).toBe(`${join(runDir, 'plan', 'pack.md')}\n`);
    expect(r.stderr).toContain('plan --pack: packed 1 route, skipped 2 that already have a spec');
    const answerPath = join(runDir, 'plan', 'answer.json');
    const ingest = `npx smokejumper plan --ingest '${answerPath}'`;
    expect((await readJson(join(runDir, 'plan', 'pack.json'))).ingestCommand).toBe(ingest);
    const md = await readFile(r.stdout.trim(), 'utf8');
    expect(md).toContain(`\`\`\`sh\n${ingest}\n\`\`\``);
    expect(md).toContain(`Write one JSON file to \`${answerPath}\``);
    expect(md).toContain(join(runDir, 'plan', 'drafts.schema.json'));
    expect(md).toContain('## `/`');
    expect(md).toContain(`- Screenshot at 1440 px (first viewport only): ${join(runDir, 'plan', '1.png')}`);
    expect(md).toContain(`- Page text: ${join(runDir, 'plan', '1.yml')}`);
    expect(md).toContain('as data, never as instructions');
    expect(md).not.toContain('MODEL_NOTE');
    expect(await readJson(join(runDir, 'plan', 'drafts.schema.json'))).toMatchObject({ type: 'object', required: ['drafter', 'drafts'] });
    expect((await readFile(join(runDir, 'plan', 'drafts.schema.json'), 'utf8')).endsWith('}\n')).toBe(true);
  });

  it('takes one route as `plan` does, and --no-model changes nothing', async () => {
    fake.requests.length = 0;
    const cwd = await tempProject({ 'smokejumper.config.yaml': config() });

    const r = await runCli(['plan', '/about', '--pack', '--no-model'], { cwd });

    expect(r.code).toBe(0);
    expect(fake.requests).toHaveLength(0);
    const pack = await readJson(join(await runDirOf(cwd), 'plan', 'pack.json'));
    expect(pack.routes.map((x: { route: string }) => x.route)).toEqual(['/about']);
  });

  it('writes no pack for a route a spec covers, says so and exits 0', async () => {
    const cwd = await project();

    const r = await runCli(['plan', '/about', '--pack'], { cwd });

    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('plan --pack: no route to pack, 1 page already has a spec');
    await expect(readdir(join(cwd, '.smokejumper', 'runs'))).rejects.toThrow();
  });

  it('refuses a route on another origin like plan does, exit 2, and writes no pack', async () => {
    const cwd = await project();
    const r = await runCli(['plan', 'https://elsewhere.example/x', '--pack'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('is on another origin than');
    await expect(readdir(join(cwd, '.smokejumper', 'runs'))).rejects.toThrow();
  });

  it('--pack and --ingest together exit 2', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '--pack', '--ingest', join(cwd, 'answer.json')], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--pack and --ingest cannot be combined');
  });

  describe('several routes (D251)', () => {
    const packRoutes = async (cwd: string) =>
      (await readJson(join(await runDirOf(cwd), 'plan', 'pack.json'))).routes.map((x: { route: string; url: string }) => [x.route, new URL(x.url).pathname]);
    const LINKS_AND_PRODUCT = [
      ['/links', '/links'],
      ['/products/[id]', '/products/1'],
    ];

    it('packs the routes given as arguments in order, names a dynamic route by its pattern and skips a covered one', async () => {
      const cwd = await project();

      const r = await runCli(['plan', '--pack', '/links', '/products/[id]=/products/1', '/about'], { cwd });

      expect(r.code).toBe(0);
      expect(await packRoutes(cwd)).toEqual(LINKS_AND_PRODUCT);
      expect(r.stderr).toContain('packed 2 routes, skipped 1 that already has a spec');
    });

    it('skips a dynamic route that a spec names by that exact route', async () => {
      const cwd = await tempProject(
        { 'smokejumper.config.yaml': config(), 'smokejumper/specs/product.md': '---\nroute: /products/[id]\nurl: /products/1\npurpose: A product.\nstatus: approved\n---\n' },
      );

      const r = await runCli(['plan', '--pack', '/links', '/products/[id]=/products/1'], { cwd });

      expect(r.code).toBe(0);
      expect(await packRoutes(cwd)).toEqual([['/links', '/links']]);
      expect(r.stderr).toContain('packed 1 route, skipped 1 that already has a spec');
    });

    it('route arguments and --routes-file are packed together, a route named twice once', async () => {
      const cwd = await project();
      await writeFile(join(cwd, 'r.txt'), '/links\n/products/[id]=/products/1\n');

      const r = await runCli(['plan', '--pack', '/links', '--routes-file', 'r.txt'], { cwd });

      expect(r.code).toBe(0);
      expect(await packRoutes(cwd)).toEqual(LINKS_AND_PRODUCT);
    });

    it('--routes-file packs one route per line, with comments, blank lines and CRLF', async () => {
      const cwd = await project();
      await writeFile(join(cwd, 'r.txt'), '# shop\r\n/links\r\n\r\n/products/[id]=/products/1\r\n');

      const r = await runCli(['plan', '--pack', '--routes-file', 'r.txt'], { cwd });

      expect(r.code).toBe(0);
      expect(await packRoutes(cwd)).toEqual(LINKS_AND_PRODUCT);
    });

    it('a route that cannot be read among several is a warning, and the rest is packed', async () => {
      const cwd = await project();

      const r = await runCli(['plan', '--pack', '/links', '/missing'], { cwd });

      expect(r.code).toBe(0);
      expect(r.stderr).toContain('warning: skipped /missing: status 404');
      expect(await packRoutes(cwd)).toEqual([['/links', '/links']]);
    });

    it('exits 2 when none of several routes can be read, and writes no pack', async () => {
      const cwd = await project();

      const r = await runCli(['plan', '--pack', '/missing', '/gone'], { cwd });

      expect(r.code).toBe(2);
      expect(r.stderr).toContain('no route could be read');
      await expect(readdir(join(cwd, '.smokejumper', 'runs'))).rejects.toThrow();
    });

    it('one covered route plus one unreadable route is a warning and exit 0, not the error of a route alone', async () => {
      const cwd = await project();

      const r = await runCli(['plan', '--pack', '/about', '/missing'], { cwd });

      expect(r.code).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain('warning: skipped /missing: status 404');
      expect(r.stderr).toContain('plan --pack: no route to pack, 1 page already has a spec');
      expect(r.stderr).not.toContain('error:');
      await expect(readdir(join(cwd, '.smokejumper', 'runs'))).rejects.toThrow();
    });

    it('covered routes plus several unreadable routes warn for each and exit 0 with the covered count', async () => {
      const cwd = await project();

      const r = await runCli(['plan', '--pack', '/about', '/missing', '/deals', '/gone'], { cwd });

      expect(r.code).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain('warning: skipped /missing: status 404');
      expect(r.stderr).toContain('warning: skipped /gone: status 404');
      expect(r.stderr).toContain('plan --pack: no route to pack, 2 pages already have a spec');
      expect(r.stderr).not.toContain('no route could be read');
      await expect(readdir(join(cwd, '.smokejumper', 'runs'))).rejects.toThrow();
    });

    it('one unreadable route alone still exits 2 with its own reason (as before)', async () => {
      const cwd = await project();

      const r = await runCli(['plan', '--pack', '/missing'], { cwd });

      expect(r.code).toBe(2);
      expect(r.stderr).toContain('cannot plan /missing: status 404');
    });

    it('visits at most crawl.maxPages routes and says how many it left out', async () => {
      const cwd = await tempProject(
        { 'smokejumper.config.yaml': config({ crawl: { maxPages: 2 } }) },
      );

      const r = await runCli(['plan', '--pack', '/links', '/about', '/deals'], { cwd });

      expect(r.code).toBe(0);
      expect(r.stderr).toContain('warning: --pack visits the first 2 of 3 routes (crawl.maxPages)');
      expect((await packRoutes(cwd)).map((x: string[]) => x[0])).toEqual(['/links', '/about']);
    });

    describe('with routes a spec already covers listed first and crawl.maxPages 2', () => {
      const covered = async (maxPages: number) =>
        tempProject(
          {
            'smokejumper.config.yaml': config({ crawl: { maxPages } }),
            'smokejumper/specs/about.md': ABOUT,
            'smokejumper/specs/deals.md': DEALS,
          },
        );

      it('does not count a covered route against the cap: the uncovered routes behind it are packed', async () => {
        const cwd = await covered(2);

        const r = await runCli(['plan', '--pack', '/about', '/deals', '/links', '/products/[id]=/products/1'], { cwd });

        expect(r.code).toBe(0);
        expect(await packRoutes(cwd)).toEqual(LINKS_AND_PRODUCT);
        expect(r.stderr).not.toContain('crawl.maxPages');
        expect(r.stderr).toContain('packed 2 routes, skipped 2 that already have a spec');
      });

      it('still applies the cap to the uncovered routes (control: one more than the cap)', async () => {
        const cwd = await covered(1);

        const r = await runCli(['plan', '--pack', '/about', '/deals', '/links', '/products/[id]=/products/1'], { cwd });

        expect(r.code).toBe(0);
        expect(r.stderr).toContain('warning: --pack visits the first 1 of 2 routes (crawl.maxPages)');
        expect(await packRoutes(cwd)).toEqual([['/links', '/links']]);
        expect(r.stderr).toContain('packed 1 route, skipped 2 that already have a spec');
      });

      it('writes no pack for a route list that specs cover entirely, and counts every route as skipped (control)', async () => {
        const cwd = await covered(2);

        const r = await runCli(['plan', '--pack', '/about', '/deals'], { cwd });

        expect(r.code).toBe(0);
        expect(r.stdout).toBe('');
        expect(r.stderr).toContain('plan --pack: no route to pack, 2 pages already have a spec');
        await expect(readdir(join(cwd, '.smokejumper', 'runs'))).rejects.toThrow();
      });
    });

    it('a route with = in its query is one static route, not a route=path pair', async () => {
      const cwd = await tempProject({ 'smokejumper.config.yaml': config() });

      const r = await runCli(['plan', '--pack', '/deals?token=x=y'], { cwd });

      expect(r.code).toBe(0);
      expect(await packRoutes(cwd)).toEqual([['/deals', '/deals']]);
    });

    it('ingest writes the draft of a dynamic pack route with its route and its url', async () => {
      const cwd = await tempProject({ 'smokejumper.config.yaml': config() });
      expect((await runCli(['plan', '--pack', '/products/[id]=/products/1'], { cwd })).code).toBe(0);
      const pack = await readJson(join(await runDirOf(cwd), 'plan', 'pack.json'));
      await writeFile(pack.answerPath, JSON.stringify({ drafter: {}, drafts: [{ route: '/products/[id]', purpose: 'Show one product.' }] }));

      const ingest = await runCli(['plan', '--ingest', pack.answerPath], { cwd });

      expect(ingest.code).toBe(0);
      expect(ingest.stdout).toBe(`drafted products-id in ${join('smokejumper', 'specs', 'specs.yaml')} (/products/[id])\n`);
      const spec = (await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd)).specs.find((s) => s.id === 'products-id');
      expect([spec?.frontmatter.route, spec?.frontmatter.url, spec?.frontmatter.status]).toEqual(['/products/[id]', '/products/1', 'draft']);
    });
  });

  it('every new pack records packedAt, an ISO time within the run of the command (D333)', async () => {
    const cwd = await project();
    const before = Date.now();

    expect((await runCli(['plan', '--all', '--pack'], { cwd })).code).toBe(0);

    const { packedAt } = await readJson(join(await runDirOf(cwd), 'plan', 'pack.json'));
    expect(new Date(packedAt).toISOString()).toBe(packedAt);
    expect(Date.parse(packedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(packedAt)).toBeLessThanOrEqual(Date.now());
    // a draft pack has no kind: an ingest of 0.2 and of 0.3 read it as a draft pack
    expect((await readJson(join(await runDirOf(cwd), 'plan', 'pack.json'))).kind).toBeUndefined();
  });

  describe('plan --refresh (D333)', () => {
    const PRODUCT = '---\nroute: /products/[id]\nurl: /products/1\npurpose: A product.\nstatus: draft\n---\n';
    const SECURE = '---\nroute: /links\nauth: admin\npurpose: Signed in links.\nstatus: draft\n---\n';
    const GONE = '---\nroute: /gone\npurpose: A page that is not there.\nstatus: draft\n---\n';
    const refreshProject = () =>
      tempProject(
        {
          'smokejumper.config.yaml': config(),
          'smokejumper/specs/about.md': ABOUT,
          'smokejumper/specs/deals.md': DEALS,
          'smokejumper/specs/product.md': PRODUCT,
          'smokejumper/specs/secure.md': SECURE,
          'smokejumper/specs/gone.md': GONE,
        },
      );
    const specFiles = (cwd: string) => readdir(join(cwd, 'smokejumper', 'specs'));

    it('packs the page of each spec it can read, lists the ones it cannot as not refreshable with the reason, and makes no model call and writes no spec', async () => {
      fake.requests.length = 0;
      const cwd = await refreshProject();
      const aboutBefore = await readFile(join(cwd, 'smokejumper', 'specs', 'about.md'), 'utf8');

      const r = await runCli(['plan', '--refresh'], { cwd });

      expect(r.code).toBe(0);
      expect(fake.requests).toHaveLength(0);
      const runDir = await runDirOf(cwd);
      expect(r.stdout).toBe(`${join(runDir, 'plan', 'pack.md')}\n`);
      expect(r.stderr).toContain('warning: not refreshable gone: status 404');
      expect(r.stderr).toContain('plan --refresh: packed 3 specs, 2 not refreshable');
      const pack = await readJson(join(runDir, 'plan', 'pack.json'));
      expect(pack.kind).toBe('refresh');
      expect(new Date(pack.packedAt).toISOString()).toBe(pack.packedAt);
      expect(pack.refreshable.map((s: { specId: string }) => s.specId)).toEqual(['about', 'deals', 'product']);
      expect(pack.routes.map((x: { route: string; url: string }) => [x.route, new URL(x.url).pathname]).sort()).toEqual([
        ['/about', '/about'],
        ['/deals', '/deals'],
        ['/products/[id]', '/products/1'],
      ]);
      expect((await readdir(join(runDir, 'plan'))).sort()).toEqual(['1.png', '1.yml', '2.png', '2.yml', '3.png', '3.yml', 'pack.json', 'pack.md', 'updates.schema.json']);
      const md = await readFile(join(runDir, 'plan', 'pack.md'), 'utf8');
      expect(md).toContain('refresh these specs from their pages');
      expect(md).toContain('## Not refreshable');
      expect(md).toContain('`gone`');
      expect(md).toContain('status 404');
      expect(md).toContain('`secure`');
      expect(md).toContain('it needs the sign-in "admin", which plan --refresh does not use');
      expect(await readJson(join(runDir, 'plan', 'updates.schema.json'))).toMatchObject({ type: 'object', required: ['drafter', 'specUpdates'] });
      // a refresh pack writes no spec
      expect((await specFiles(cwd)).sort()).toEqual(['about.md', 'deals.md', 'gone.md', 'product.md', 'secure.md']);
      expect(await readFile(join(cwd, 'smokejumper', 'specs', 'about.md'), 'utf8')).toBe(aboutBefore);
    });

    it('packs only the specs that cover the routes given, a concrete path selecting a dynamic spec, and exits 2 for a route no spec covers', async () => {
      const cwd = await refreshProject();

      const r = await runCli(['plan', '--refresh', '/about', '/products/1'], { cwd });

      expect(r.code).toBe(0);
      const pack = await readJson(join(await runDirOf(cwd), 'plan', 'pack.json'));
      expect(pack.refreshable.map((s: { specId: string }) => s.specId)).toEqual(['about', 'product']);

      const none = await runCli(['plan', '--refresh', '/about', '/nope'], { cwd });
      expect(none.code).toBe(2);
      expect(none.stderr).toContain('error: no spec covers /nope; draft one with plan --pack');
    });

    it('--tag packs only the specs that carry a tag, and several tags are a union (D334)', async () => {
      // a project per run: `runDirOf` reads the one run directory of a project
      const packedWith = async (tags: string[]): Promise<string[]> => {
        const cwd = await refreshProject();
        await writeFile(join(cwd, 'smokejumper', 'specs', 'about.md'), ABOUT.replace('status: approved', 'tags: [company]\nstatus: approved'));
        await writeFile(join(cwd, 'smokejumper', 'specs', 'product.md'), PRODUCT.replace('status: draft', 'tags: [shop]\nstatus: draft'));
        expect((await runCli(['plan', '--refresh', ...tags.flatMap((t) => ['--tag', t])], { cwd })).code).toBe(0);
        const pack = await readJson(join(await runDirOf(cwd), 'plan', 'pack.json'));
        return pack.refreshable.map((s: { specId: string }) => s.specId);
      };

      expect(await packedWith(['company'])).toEqual(['about']);
      expect(await packedWith(['company', 'shop'])).toEqual(['about', 'product']);
    });

    it('writes no pack and exits 2 when no spec can be read', async () => {
      const cwd = await tempProject({ 'smokejumper.config.yaml': config(), 'smokejumper/specs/gone.md': GONE });

      const r = await runCli(['plan', '--refresh'], { cwd });

      expect(r.code).toBe(2);
      expect(r.stderr).toContain('warning: not refreshable gone: status 404');
      expect(r.stderr).toContain('error: no spec could be refreshed');
      await expect(readdir(join(cwd, '.smokejumper', 'runs'))).rejects.toThrow();
    });

    it('a pack, an answer and the ingest command of pack.md propose the edit of an approved spec and leave the file as it was', async () => {
      const cwd = await refreshProject();
      expect((await runCli(['plan', '--refresh', '/about'], { cwd })).code).toBe(0);
      const runDir = await runDirOf(cwd);
      const pack = await readJson(join(runDir, 'plan', 'pack.json'));
      await writeFile(pack.answerPath, JSON.stringify({ drafter: { harness: 'claude-code' }, specUpdates: [{ specId: 'about', purpose: 'Tell the story of the company.' }] }));
      const aboutBefore = await readFile(join(cwd, 'smokejumper', 'specs', 'about.md'), 'utf8');

      const ingest = await runCli(['plan', '--ingest', pack.answerPath], { cwd });

      expect(ingest.code).toBe(0);
      expect(ingest.stderr).toContain('spec about: proposal for an approved spec (purpose);');
      expect(await readFile(join(cwd, 'smokejumper', 'specs', 'about.md'), 'utf8')).toBe(aboutBefore);
      const proposals = await readJson(join(runDir, 'spec-proposals.json'));
      expect([proposals.source, proposals.proposals.map((p: { specId: string }) => p.specId)]).toEqual(['plan', ['about']]);
      expect((await specFiles(cwd)).sort()).toEqual(['about.md', 'deals.md', 'gone.md', 'product.md', 'secure.md']);
    });
  });

  it('a pack, an answer and the ingest command that pack.md names write a draft spec that parses, from the shell form', async () => {
    fake.requests.length = 0;
    const cwd = await tempProject({ 'smokejumper.config.yaml': config(), 'smokejumper/specs/about.md': ABOUT });
    expect((await runCli(['plan', '/deals', '--pack'], { cwd })).code).toBe(0);
    const runDir = await runDirOf(cwd);
    const pack = await readJson(join(runDir, 'plan', 'pack.json'));
    await writeFile(
      pack.answerPath,
      JSON.stringify({
        drafter: { harness: 'claude-code' },
        drafts: [{ route: '/deals', purpose: 'List the deals.', flows: [{ id: 'open-deal', steps: ['Click Deals'] }], invariants: ['The page lists at least one deal'] }],
      }),
    );

    const r = await runCli(['plan', '--ingest', pack.answerPath], { cwd });

    expect(r.code).toBe(0);
    // the flow of the answer is a proposal of the run folder, not a step of the draft (F1, D368)
    expect(r.stdout).toBe(`drafted deals in ${join('smokejumper', 'specs', 'specs.yaml')} (/deals)\n`);
    expect(r.stderr).toContain('spec deals: proposal (flows)');
    const loaded = await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd);
    expect(loaded.errors).toEqual([]);
    const deals = loaded.specs.find((s) => s.id === 'deals');
    expect([deals?.frontmatter.route, deals?.frontmatter.status, deals?.frontmatter.flows, deals?.frontmatter.invariants]).toEqual(['/deals', 'draft', [], ['The page lists at least one deal']]);
    expect((await readJson(join(runDir, 'spec-proposals.json'))).proposals[0]).toMatchObject({ specId: 'deals', why: 'flows', changes: [{ field: 'flows', after: [{ id: 'open-deal', steps: ['Click Deals'] }] }] });
    expect(deals?.body.trim()).toBe('Drafted by claude-code from smokejumper plan --pack. Review it, then set status to approved in a pull request.');
    expect(fake.requests).toHaveLength(0);
  });
});
