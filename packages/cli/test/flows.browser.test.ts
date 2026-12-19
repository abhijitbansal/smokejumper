import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI, type RecordedRequest } from '../../ai/test/helpers/fake-openai';
import { latestRun, page, runCli, tempProject } from './helpers';

const FORM = `<form onsubmit="return false"><label for="n">Full name</label><input id="n"><label for="s">Street</label><input id="s">
<label><input type="radio" name="ship"> Standard shipping</label><button type="button" id="b">Place order</button></form><p id="r"></p>
<script>document.getElementById('b').addEventListener('click',function(){if(document.getElementById('n').value&&document.getElementById('s').value&&document.querySelector('input[name=ship]:checked'))document.getElementById('r').textContent='Order #1001 placed';});</script>`;
const GO = (works: boolean) =>
  `<button id="g">Go</button><p id="o"></p><script>document.getElementById('g').addEventListener('click',function(){${works ? "document.getElementById('o').textContent='done';" : ''}});</script>`;

function userText(req: RecordedRequest): string {
  const m = (req.body.messages as Array<{ role: string; content: unknown }>).find((x) => x.role === 'user');
  if (typeof m?.content === 'string') return m.content;
  return ((m?.content ?? []) as Array<{ type: string; text?: string }>).map((p) => p.text ?? '').join('\n');
}

describe('flows, judge and the model through the CLI', () => {
  let site: TestServer;
  let fake: FakeOpenAI;
  let judgeVerdict: 'pass' | 'fail' = 'fail';
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/shop': respond.html(page(FORM)),
        '/go': respond.html(page(GO(true))),
        '/go-broken': respond.html(page(GO(false))),
      },
    });
    fake = await startFakeOpenAI((req) => {
      const text = userText(req);
      let reply: unknown;
      if (text.includes('Purpose:')) reply = { verdicts: [{ index: 0, verdict: judgeVerdict, reason: 'because', evidence: '' }] };
      else if (text.includes('Fill shipping address')) {
        reply = { actions: [{ kind: 'fill', target: { label: 'Full name' }, value: 'Jane Tester' }, { kind: 'fill', target: { label: 'Street' }, value: '1 Test Street' }] };
      } else reply = { assertions: [{ kind: 'visible', target: { text: 'Order #' } }] };
      return { body: chatCompletion(JSON.stringify(reply), { prompt_tokens: 1000, completion_tokens: 100 }) };
    });
  });
  afterAll(async () => {
    await site.close();
    await fake.close();
  });

  const config = (extra = '') =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], model: { baseURL: '${fake.baseURL}', name: 'claude-haiku-4-5', pricing: { 'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5 } } }${extra} });\n`;
  const SHOP = (status = 'approved') =>
    `---\nroute: /shop\npurpose: Place an order.\nflows:\n  - id: place-order\n    steps:\n      - Fill shipping address with fixture data\n      - Select Standard shipping\n      - Click Place order\n    expect: 'shows "Order #"'\ninvariants:\n  - Order total equals sum of line items plus shipping\nstatus: ${status}\n---\n`;
  const BROKEN = (status = 'approved') =>
    `---\nroute: /go-broken\npurpose: Go.\nflows:\n  - id: go\n    steps:\n      - Click Go\n    expect: 'shows "done"'\nstatus: ${status}\n---\n`;
  const project = (files: Record<string, string>, extra = '') =>
    tempProject({ 'smokejumper.config.ts': config(extra), ...files }, { linkCli: true });
  const calls = () => fake.requests.length;

  it('a failed flow on an approved spec gates (exit 1) with a flow finding; the same flow on a draft spec does not', async () => {
    const approved = await project({ 'smokejumper/specs/go.md': BROKEN() });
    const r = await runCli(['run', '--no-model'], { cwd: approved });
    expect(r.code).toBe(1);
    const { report } = await latestRun(approved);
    const flow = report.findings.find((f: { source: string }) => f.source === 'flow');
    expect(flow).toMatchObject({ severity: 'high', gating: true, route: '/go-broken' });
    expect(report.summary.flows).toMatchObject({ failed: 1, passed: 0 });
    expect(r.stderr).toContain('Flow "go" failed');

    const draft = await project({ 'smokejumper/specs/go.md': BROKEN('draft') });
    const d = await runCli(['run', '--no-model'], { cwd: draft });
    expect(d.code).toBe(0);
    const run = (await latestRun(draft)).report;
    expect(run.findings.find((f: { source: string }) => f.source === 'flow')).toMatchObject({ gating: false, status: 'new' });
  });

  it('a passing flow replays from the written cache on the next run (the cache lives under .smokejumper/cache)', async () => {
    fake.requests.length = 0;
    const cwd = await project({ 'smokejumper/specs/go.md': BROKEN().replace('go-broken', 'go') });
    const first = await runCli(['run', '--no-model'], { cwd });
    expect(first.code).toBe(0);
    const cache = JSON.parse(await readFile(join(cwd, '.smokejumper', 'cache', 'go.json'), 'utf8'));
    expect(Object.keys(cache.entries)).toHaveLength(2);
    expect((await latestRun(cwd)).report.flows[0]).toMatchObject({ status: 'passed', modelCalls: 0 });
    expect(calls()).toBe(0);
  });

  it('judge output lands in judgments and never changes the exit code; modelCalls and costUsd add up', async () => {
    fake.requests.length = 0;
    judgeVerdict = 'fail';
    const cwd = await project({ 'smokejumper/specs/shop.md': SHOP() });
    const r = await runCli(['run'], { cwd });
    expect(r.code).toBe(0);
    const { report, dir } = await latestRun(cwd);
    expect(report.judgments).toEqual([expect.objectContaining({ verdict: 'fail', invariant: 'Order total equals sum of line items plus shipping', route: '/shop' })]);
    expect(report.summary.judgments).toEqual({ pass: 0, fail: 1, unsure: 0, skipped: 0 });
    expect(report.judgeInputs).toBeUndefined(); // the model judged, so nothing is left for an agent (D236)
    expect(report.run.judge).toBe('advisory');
    // one resolver call for the fill step, one judge call; each costs (1000 * $1 + 100 * $5) / 1M
    expect(report.summary.modelCalls).toBe(2);
    expect(report.summary.costUsd).toBeCloseTo(2 * 0.0015, 10);
    expect(calls()).toBe(2);
    expect(report.flows[0]).toMatchObject({ status: 'passed', modelCalls: 1 });
    const log = (await readFile(join(dir, 'llm.jsonl'), 'utf8')).trim().split('\n');
    expect(log).toHaveLength(2);
    expect(log.map((l) => JSON.parse(l).purpose).sort()).toEqual(['judge', 'resolver']);
  });

  it('--no-judge keeps the flow but skips the judge; model.judge off does the same', async () => {
    fake.requests.length = 0;
    const cwd = await project({ 'smokejumper/specs/shop.md': SHOP() });
    await runCli(['run', '--no-judge'], { cwd });
    const noJudge = (await latestRun(cwd)).report;
    expect(noJudge.judgments).toEqual([]);
    expect(noJudge.flows[0].status).toBe('passed');
    // --no-judge means do not judge: nothing is saved for an agent either (D236)
    expect(noJudge.judgeInputs).toBeUndefined();
  });

  it('model.judge off skips the judge while the flow still runs through the model', async () => {
    fake.requests.length = 0;
    const cwd = await tempProject(
      {
        'smokejumper.config.ts': config().replace("name: 'claude-haiku-4-5',", "name: 'claude-haiku-4-5', judge: 'off',"),
        'smokejumper/specs/shop.md': SHOP(),
      },
      { linkCli: true },
    );
    await runCli(['run'], { cwd });
    const { report } = await latestRun(cwd);
    expect(report.judgments).toEqual([]);
    expect(report.judgeInputs).toBeUndefined();
    expect(report.run.judge).toBe('off');
    expect(report.flows[0]).toMatchObject({ status: 'passed', modelCalls: 1 });
    expect(calls()).toBe(1);
  });

  it('--no-model never contacts the provider; without the flag it does (positive control)', async () => {
    fake.requests.length = 0;
    const cwd = await project({ 'smokejumper/specs/shop.md': SHOP() });
    const without = await runCli(['run', '--no-model'], { cwd });
    expect(without.code).toBe(3); // an approved flow that never ran is not a pass (D143)
    expect(without.stderr).toContain('INCOMPLETE: 1 flow needs a model or a cached action');
    expect(calls()).toBe(0);
    const report = (await latestRun(cwd)).report;
    expect(report.flows[0]).toMatchObject({ status: 'skipped-no-model', modelCalls: 0 });
    expect(report.summary).toMatchObject({ modelCalls: 0, costUsd: 0, exitCode: 3 });
    expect(report.summary.flows).toMatchObject({ skipped: 1, needModel: 1 });
    expect(report.judgments).toEqual([]);
    // no model judged, so the judge's input is saved for an agent (D236); positive control for the three "none" tests above
    expect(report.judgeInputs).toEqual([
      {
        specId: 'shop', route: '/shop', url: `${site.url}/shop`, viewport: 1440,
        screenshot: 'screenshots/shop-judge.png', snapshot: 'snapshots/shop-judge.yml', reason: 'no model',
      },
    ]);

    const cwd2 = await project({ 'smokejumper/specs/shop.md': SHOP() });
    await runCli(['run'], { cwd: cwd2 });
    expect(calls()).toBeGreaterThan(0);
  });

  it('without a key and with a remote endpoint there is no model, and the report says so', async () => {
    const cwd = await tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], model: { baseURL: 'https://api.anthropic.com/v1' } });\n`,
        'smokejumper/specs/shop.md': SHOP(),
      },
      { linkCli: true },
    );
    fake.requests.length = 0;
    const r = await runCli(['run'], { cwd, env: { SMOKEJUMPER_API_KEY: '' } });
    expect(r.code).toBe(3);
    const { report } = await latestRun(cwd);
    expect(report.warnings.some((w: string) => w.startsWith('no model: SMOKEJUMPER_API_KEY is not set'))).toBe(true);
    expect(report.warnings).toContain(
      'no model: SMOKEJUMPER_API_KEY is not set, so the CLI calls no model: flows replay from the action cache, and spec rules that need judgment are left to your coding agent',
    );
    expect(report.flows[0].status).toBe('skipped-no-model');
    expect(calls()).toBe(0);
    // no key: the judge's input is saved, with both files in the run directory
    expect(report.judgeInputs).toEqual([
      {
        specId: 'shop', route: '/shop', url: `${site.url}/shop`, viewport: 1440,
        screenshot: 'screenshots/shop-judge.png', snapshot: 'snapshots/shop-judge.yml', reason: 'no model',
      },
    ]);
    const { dir } = await latestRun(cwd);
    expect(await readFile(join(dir, 'snapshots/shop-judge.yml'), 'utf8')).toContain('Place order');
    expect((await readFile(join(dir, 'screenshots/shop-judge.png'))).subarray(1, 4).toString()).toBe('PNG');
  });

  it('exits 3 when flows were skipped for the budget and nothing gates', async () => {
    fake.requests.length = 0;
    const cwd = await project({ 'smokejumper/specs/shop.md': SHOP() }, ', budget: { maxUsdPerRun: 0.000001 }');
    const r = await runCli(['run'], { cwd });
    expect(r.code).toBe(3);
    const { report } = await latestRun(cwd);
    expect(report.flows[0].status).toBe('skipped-budget');
    expect(report.summary).toMatchObject({ budgetExhausted: true, exitCode: 3, gating: 0, modelCalls: 0 });
    expect(calls()).toBe(0);
  });

  it('a gating finding beats the budget skip (exit 1, not 3)', async () => {
    const cwd = await project({ 'smokejumper/specs/go.md': BROKEN(), 'smokejumper/specs/shop.md': SHOP() }, ', budget: { maxUsdPerRun: 0.000001 }');
    const r = await runCli(['run'], { cwd });
    expect(r.code).toBe(1);
    expect((await latestRun(cwd)).report.summary.budgetExhausted).toBe(true);
  });

  it('an unreadable cache file exits 2 and names the file', async () => {
    const cwd = await project({ 'smokejumper/specs/go.md': BROKEN().replace('go-broken', 'go'), '.smokejumper/cache/go.json': '{not json' });
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('go.json');
  });
});
