import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

/** An ignored finding (D413): `smokejumper ignore` or a config rule, and everything that reads a run follows. */
let site: TestServer;

beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html(page('<p>shop</p><script>console.error("vendor boom")</script>')) } });
});
afterAll(() => site.close());
beforeEach(() => {
  site.requests.length = 0;
});

const RULE = { ignore: [{ check: 'console', match: 'vendor boom', reason: 'vendor script' }] };
const STALE = { ignore: [{ check: 'console', match: 'no such text', reason: 'old' }] };
const SPEC = '---\nroute: /\npurpose: p\nstatus: approved\n---\n';

const project = (more: Record<string, unknown> = {}, files: Record<string, string> = {}, baseURL = site.url) =>
  tempProject({
    'smokejumper.config.yaml': configYaml({ baseURL, viewports: [1440], ...more }),
    'smokejumper/specs/home.md': SPEC,
    ...files,
  });

const run = (cwd: string, ...args: string[]) => runCli(['run', '--no-model', ...args], { cwd });
const consoleFinding = async (cwd: string) => (await latestRun(cwd)).report.findings.find((f: { source: string }) => f.source === 'console');
const fileOf = async (cwd: string, name: string): Promise<string> => readFile(join((await latestRun(cwd)).dir, name), 'utf8');

describe('an id recorded with smokejumper ignore', () => {
  it('turns a failing run into a passing one that shows it as ignored, everywhere the run is read', async () => {
    const cwd = await project();
    // positive control: without the entry the finding gates
    expect((await run(cwd)).code).toBe(1);
    const { id } = await consoleFinding(cwd);
    expect((await runCli(['ignore', id, '--reason', 'vendor script'], { cwd })).code).toBe(0);

    const second = await run(cwd);
    expect(second.code).toBe(0);
    expect(second.stderr).not.toContain('matched nothing');
    expect(await consoleFinding(cwd)).toMatchObject({ status: 'suppressed', gating: false, suppression: { pattern: id, reason: 'vendor script', by: 'file' } });
    expect((await latestRun(cwd)).report.summary).toMatchObject({ gating: 0, suppressed: 1, new: 0 });
    expect(await fileOf(cwd, 'junit.xml')).not.toContain('<failure');
    expect(await fileOf(cwd, 'summary.md')).toContain('1 suppressed');
    const compared = await runCli(['compare'], { cwd });
    expect(compared.stdout).toContain('ignored now: 1 finding');
    expect(compared.stdout).toContain('fixed: none\n');
  });
});

describe('a rule of the config', () => {
  it('passes the run and says where the reason was written', async () => {
    const cwd = await project(RULE);
    const r = await run(cwd);
    expect(r.code).toBe(0);
    expect(await consoleFinding(cwd)).toMatchObject({ status: 'suppressed', suppression: { pattern: 'check=console match=vendor boom', reason: 'vendor script', by: 'config' } });
  });

  it('keeps a known secret written in a reason out of every file of the run', async () => {
    const secret = 'preview-bypass-7f3a9c2e51';
    const ignore = [{ check: 'console', match: 'vendor boom', reason: `works behind ${secret}` }];
    const cwd = await project({ http: { headers: { 'x-bypass': secret } }, ignore });
    expect((await run(cwd)).code).toBe(0);
    expect((await consoleFinding(cwd)).suppression.reason).toBe('works behind REDACTED');
    for (const file of ['report.json', 'report.html', 'summary.md', 'junit.xml']) expect(await fileOf(cwd, file)).not.toContain(secret);
  });

  it('keeps an ignored finding out of the baseline', async () => {
    const plain = await project();
    await runCli(['baseline'], { cwd: plain });
    const cwd = await project(RULE);
    await runCli(['baseline'], { cwd });
    const messages = async (dir: string): Promise<string> => readFile(join(dir, 'smokejumper', 'baseline.json'), 'utf8');
    expect(await messages(plain)).toContain('vendor boom');
    expect(await messages(cwd)).not.toContain('vendor boom');
  });

  it('that matched nothing is named once after a full run, and not after a narrowed one', async () => {
    const cwd = await project(STALE);
    const line = 'ignore: matched nothing in this run, so it may be out of date: config ignore[0] (check=console match=no such text)\n';
    const full = await run(cwd);
    expect(full.stderr.split(line)).toHaveLength(2);
    expect(full.code).toBe(1);
    const narrowed = await run(cwd, '--spec', 'home');
    expect(narrowed.code).toBe(1);
    expect(narrowed.stderr).not.toContain('matched nothing');
  });
});

describe('an ignore file that is not valid', () => {
  it('stops the run before any page is requested and names the file', async () => {
    const cwd = await project({}, { 'smokejumper/ignore.json': '{"version":2}' });
    const r = await run(cwd);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`${join(cwd, 'smokejumper', 'ignore.json')} is not a valid ignore file`);
    expect(site.requests).toEqual([]);
  });
});

describe('a crawl', () => {
  it('of the project’s own site applies the rules', async () => {
    const cwd = await project(RULE);
    const r = await runCli(['crawl', site.url], { cwd });
    expect(r.code).toBe(0);
    expect(await consoleFinding(cwd)).toMatchObject({ status: 'suppressed' });
  });

  it('of another site reads neither the rules nor the file', async () => {
    const cwd = await project(RULE, {}, 'http://127.0.0.1:9');
    await mkdir(join(cwd, 'smokejumper'), { recursive: true });
    await writeFile(join(cwd, 'smokejumper', 'ignore.json'), 'not read');
    const r = await runCli(['crawl', site.url], { cwd });
    expect(r.code).toBe(1);
    expect(await consoleFinding(cwd)).toMatchObject({ status: 'new', gating: true });
    // the report says whose site it was, so the page offers no Ignore and the command takes no id from it
    const { id } = (await consoleFinding(cwd))!;
    await writeFile(join(cwd, 'smokejumper', 'ignore.json'), JSON.stringify({ version: 1, entries: [] }));
    const refused = await runCli(['ignore', id, '--reason', 'known'], { cwd });
    expect(refused.stderr).toContain('is a crawl of another site');
    expect(refused.code).toBe(2);
  });
});
