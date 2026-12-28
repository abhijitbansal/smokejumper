import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { agentJudgeReason } from '@smokejumper/core';
import { Budget, createJudge, createLlmLogger, createModelClient } from '../src/index';
import { fakeModel, type FakeModel } from './helpers/fake-model';

describe('createJudge', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      routes: { '/c': respond.html('<!doctype html><html lang="en"><title>c</title><body><main><h1>Checkout</h1><p>Items: $117.00</p><p>Shipping: $5.00</p><p>Total: $117.00</p></main></body></html>') },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  const spec = (invariants: string[]): Spec =>
    parseSpec(
      `---\nroute: /c\npurpose: Review and pay.\ninvariants:\n${invariants.map((i) => `  - ${i}`).join('\n')}\nstatus: approved\n---\n\nNotes: coupons are hidden for guests.\n`,
      '/r/specs/checkout.md',
      '/r',
    ).spec;
  const client = (fake: FakeModel, maxUsd = 10) =>
    createModelClient({
      provider: fake.provider,
      budget: new Budget({ maxUsd, deadline: Number.POSITIVE_INFINITY }),
      logger: createLlmLogger('/dev/null'),
      baseURL: 'https://api.anthropic.com/v1',
    });

  async function judge(s: Spec, fake: FakeModel, maxUsd = 10, at = `${server.url}/c`, instructions?: string[]) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(at);
      const runDir = await makeTempDir('sj-judge-');
      const made = createJudge({ client: client(fake, maxUsd), model: 'claude-haiku-4-5', ...(instructions ? { instructions } : {}) });
      const out = await made.judge(page, { spec: s, runDir, baseURL: server.url });
      return { out, runDir };
    } finally {
      await context.close();
    }
  }
  const INV = ['Order total equals sum of line items plus shipping', 'A heading names the page'];

  it('makes one call and maps verdicts to invariants by index, whatever the order they come back in', async () => {
    const fake = fakeModel([
      {
        when: 'Purpose: Review and pay.',
        reply: { verdicts: [{ index: 1, verdict: 'pass', reason: 'Heading is Checkout.', evidence: 'heading "Checkout"' }, { index: 0, verdict: 'fail', reason: 'Total omits shipping.', evidence: '' }] },
      },
    ]);
    const { out, runDir } = await judge(spec(INV), fake);
    expect(fake.requests).toHaveLength(1);
    expect(out.map((j) => [j.invariant, j.verdict, j.reason])).toEqual([
      [INV[0], 'fail', 'Total omits shipping.'],
      [INV[1], 'pass', 'Heading is Checkout. (evidence: heading "Checkout")'],
    ]);
    expect(out[0]).toMatchObject({ specId: 'checkout', route: '/c', evidence: { screenshot: 'screenshots/checkout-judge.png' } });
    expect(existsSync(join(runDir, 'screenshots/checkout-judge.png'))).toBe(true);
  });

  it('asks the model for 4000 output tokens (the judge model thinks by default, which counts toward the cap)', async () => {
    const fake = fakeModel([{ when: 'Purpose:', reply: { verdicts: [] } }]);
    await judge(spec(INV), fake);
    expect(fake.requests.map((r) => r.maxTokens)).toEqual([4000]);
  });

  it('sends the purpose, numbered invariants, notes, the page snapshot and the screenshot as an image part', async () => {
    const fake = fakeModel([{ when: 'Purpose:', reply: { verdicts: [] } }]);
    await judge(spec(INV), fake);
    const user = fake.requests[0]!.messages.find((m) => m.role === 'user')!.content;
    const parts = Array.isArray(user) ? user : [];
    const text = parts.filter((p) => p.type === 'text').map((p) => (p.type === 'text' ? p.text : '')).join('\n');
    expect(text).toContain('0. Order total equals sum of line items plus shipping');
    expect(text).toContain('1. A heading names the page');
    expect(text).toContain('Notes: coupons are hidden for guests.');
    expect(text).toContain('heading "Checkout"');
    expect(text).toContain('Total: $117.00');
    expect(parts.filter((p) => p.type === 'image')).toEqual([expect.objectContaining({ mediaType: 'image/png', ref: 'screenshots/checkout-judge.png' })]);
  });

  it('gives unsure for an invariant the model skipped, ignoring out-of-range and repeated indexes', async () => {
    const fake = fakeModel([
      {
        when: 'Purpose:',
        reply: { verdicts: [{ index: 0, verdict: 'pass', reason: 'first', evidence: '' }, { index: 0, verdict: 'fail', reason: 'repeat', evidence: '' }, { index: 7, verdict: 'fail', reason: 'nowhere', evidence: '' }] },
      },
    ]);
    const { out } = await judge(spec(INV), fake);
    expect(out.map((j) => [j.verdict, j.reason])).toEqual([['pass', 'first'], ['unsure', 'the judge gave no verdict for this invariant']]);
    expect(agentJudgeReason(out)).toBe('no verdict'); // core reads the judge's own texts back (D236)
  });

  it('a spent budget gives skipped-budget for every invariant with no provider call', async () => {
    const fake = fakeModel([{ when: 'Purpose:', reply: { verdicts: [] } }]);
    const { out } = await judge(spec(INV), fake, 0);
    expect(fake.requests).toHaveLength(0);
    expect(out.map((j) => j.verdict)).toEqual(['skipped-budget', 'skipped-budget']);
    expect(agentJudgeReason(out)).toBe('budget');
  });

  it('an unusable answer gives unsure with the reason, never a pass or fail', async () => {
    const bad = { provider: { complete: async () => ({ text: 'no json here', usage: { inputTokens: 5, outputTokens: 5 } }) }, requests: [] };
    const { out } = await judge(spec(INV), bad);
    expect(out.map((j) => j.verdict)).toEqual(['unsure', 'unsure']);
    expect(out[0]!.reason).toContain('the judge call failed (invalid');
    expect(agentJudgeReason(out)).toBe('call failed');
  });

  it('a page on another origin than the base URL gets unsure for every invariant, with no call and no screenshot', async () => {
    const elsewhere = await startServer({ routes: { '/c': respond.html('<!doctype html><html lang="en"><title>e</title><body><main><h1>Foreign page</h1></main></body></html>') } });
    try {
      const fake = fakeModel([{ when: 'Purpose:', reply: { verdicts: [] } }]);
      const { out, runDir } = await judge(spec(INV), fake, 10, `${elsewhere.url}/c`);
      expect(fake.requests).toHaveLength(0);
      expect(out.map((j) => [j.invariant, j.verdict, j.reason])).toEqual(
        INV.map((i) => [i, 'unsure', `the page is on ${elsewhere.url}, not ${server.url}; nothing was sent to the model`]),
      );
      expect(out.map((j) => j.evidence)).toEqual([{}, {}]);
      expect(agentJudgeReason(out)).toBeNull(); // not the app's page: nothing for an agent to judge either
      expect(existsSync(join(runDir, 'screenshots/checkout-judge.png'))).toBe(false);
    } finally {
      await elsewhere.close();
    }
  });

  it('judges the instructions of the config and of the spec in the same call, naming each by its id', async () => {
    const own = parseSpec('---\nroute: /c\npurpose: p\ninvariants:\n  - A heading names the page\nreview: Never address the reader informally\nstatus: approved\n---\n', '/r/specs/c.md', '/r').spec;
    const fake = fakeModel([
      { when: 'Purpose:', reply: { verdicts: [{ index: 0, verdict: 'pass', reason: 'a', evidence: '' }, { index: 1, verdict: 'fail', reason: 'b', evidence: '' }, { index: 2, verdict: 'unsure', reason: 'c', evidence: '' }] } },
    ]);

    const { out } = await judge(own, fake, 10, `${server.url}/c`, ['Prices always show the currency']);

    expect(fake.requests).toHaveLength(1);
    expect(out.map((j) => [j.instruction, j.invariant, j.verdict])).toEqual([
      [undefined, 'A heading names the page', 'pass'],
      ['c1', 'Prices always show the currency', 'fail'],
      ['s1', 'Never address the reader informally', 'unsure'],
    ]);
  });

  it('makes no call for a spec without invariants, whatever the instructions are', async () => {
    const fake = fakeModel([]);
    const none = parseSpec('---\nroute: /c\npurpose: p\nreview: Formal address\nstatus: approved\n---\n', '/r/specs/c.md', '/r').spec;
    const { out } = await judge(none, fake, 10, `${server.url}/c`, ['Prices show the currency']);
    expect(out).toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });

  it('a spec without invariants makes no call and returns nothing', async () => {
    const fake = fakeModel([]);
    const none = parseSpec('---\nroute: /c\npurpose: p\nstatus: approved\n---\n', '/r/specs/c.md', '/r').spec;
    const { out } = await judge(none, fake);
    expect(out).toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });
});
