import { describe, expect, it } from 'vitest';
import { parseSpec, serializeSpec } from '@smokejumper/spec';
import { Budget, createLlmLogger, createModelClient, draftFromPlannerOutput, draftSpec, type ModelClient } from '../src/index';
import { fakeModel, type FakeModel } from './helpers/fake-model';

const SNAPSHOT = '- heading "Contact us" [level=1]\n- textbox "Your email"\n- button "Send message"';
const LINKS = ['http://x.test/about', 'http://x.test/pricing'];
const base = { route: '/contact', url: 'http://x.test/contact', title: 'Contact | Shop', ariaSnapshot: SNAPSHOT, links: LINKS, model: 'claude-haiku-4-5' };

const client = (fake: FakeModel, maxUsd = 10): ModelClient =>
  createModelClient({
    provider: fake.provider,
    budget: new Budget({ maxUsd, deadline: Number.POSITIVE_INFINITY }),
    logger: createLlmLogger('/dev/null'),
    baseURL: 'https://api.anthropic.com/v1',
  });
const validates = (d: Awaited<ReturnType<typeof draftSpec>>) => parseSpec(serializeSpec(d.frontmatter, d.body), '/r/specs/x.md', '/r').spec;

describe('draftSpec with a model', () => {
  const reply = {
    purpose: 'Let a visitor send the shop a message.',
    flows: [{ id: 'send-message', steps: ['Fill Your email with jane.tester@example.com', 'Click Send message'], expect: 'shows "Thanks"' }],
    invariants: ['The send button is present'],
  };

  it('uses the planner answer, marks the draft, and round-trips through the spec parser', async () => {
    const fake = fakeModel([{ when: 'Route: /contact', reply }]);
    const d = await draftSpec({ ...base, client: client(fake) });
    expect(d.drafted).toBe('model');
    expect(d.frontmatter).toMatchObject({ route: '/contact', purpose: reply.purpose, status: 'draft', sources: [], checks: {}, invariants: ['The send button is present'] });
    expect(d.frontmatter.flows).toEqual([{ id: 'send-message', steps: reply.flows[0]!.steps, expect: 'shows "Thanks"' }]);
    expect(d.frontmatter).not.toHaveProperty('url');
    expect(validates(d).frontmatter).toEqual(d.frontmatter);
    expect(fake.requests).toHaveLength(1);
  });

  it('asks the planner for 8000 output tokens (the planner thinks by default, which counts toward the cap)', async () => {
    const fake = fakeModel([{ when: 'Route:', reply }]);
    await draftSpec({ ...base, client: client(fake) });
    expect(fake.requests.map((r) => r.maxTokens)).toEqual([8000]);
  });

  it('puts the accessibility snapshot, the title and every link in the prompt', async () => {
    const fake = fakeModel([{ when: 'Route:', reply }]);
    await draftSpec({ ...base, client: client(fake) });
    const user = fake.requests[0]!.messages.find((m) => m.role === 'user')!.content;
    const text = typeof user === 'string' ? user : user.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
    expect(text).toContain(SNAPSHOT);
    expect(text).toContain('Contact | Shop');
    for (const l of LINKS) expect(text).toContain(l);
  });

  it('attaches the screenshot as an image part when one is given', async () => {
    const fake = fakeModel([{ when: 'Route:', reply }]);
    await draftSpec({ ...base, screenshot: Buffer.from('png-bytes'), client: client(fake) });
    const user = fake.requests[0]!.messages.find((m) => m.role === 'user')!.content;
    expect(Array.isArray(user) && user.filter((p) => p.type === 'image')).toEqual([expect.objectContaining({ mediaType: 'image/png', base64: Buffer.from('png-bytes').toString('base64') })]);
  });

  it('a dynamic route carries the concrete path as url, so the draft validates', async () => {
    const fake = fakeModel([{ when: 'Route:', reply: { purpose: 'Show one product.' } }]);
    const d = await draftSpec({ ...base, route: '/products/[id]', url: 'http://x.test/products/42?ref=a', client: client(fake) });
    expect(d.frontmatter.url).toBe('/products/42?ref=a');
    expect(validates(d).frontmatter.route).toBe('/products/[id]');
  });

  it.each([
    ['invalid JSON', { complete: async () => ({ text: 'no json', usage: { inputTokens: 5, outputTokens: 5 } }) }],
    ['a flow id that is not allowed', { complete: async () => ({ text: JSON.stringify({ purpose: 'p', flows: [{ id: 'Bad Id', steps: ['Click x'] }] }), usage: { inputTokens: 5, outputTokens: 5 } }) }],
    ['a provider error', { complete: async () => { throw new Error('503'); } }],
  ])('falls back to a skeleton on %s', async (_name, provider) => {
    const d = await draftSpec({ ...base, client: client({ provider, requests: [] }) });
    expect(d.drafted).toBe('skeleton');
    expect(d.frontmatter.flows).toEqual([]);
    expect(d.frontmatter.status).toBe('draft');
    validates(d);
  });

  it('falls back to a skeleton, with no provider call, when the budget is spent', async () => {
    const fake = fakeModel([{ when: 'Route:', reply }]);
    const d = await draftSpec({ ...base, client: client(fake, 0) });
    expect(d.drafted).toBe('skeleton');
    expect(fake.requests).toHaveLength(0);
  });
});

describe('draftFromPlannerOutput', () => {
  const output = {
    purpose: 'Show one product.',
    flows: [{ id: 'view-product', steps: ['Click Add to cart'], expect: 'the cart count is 1' }],
    invariants: ['The price is shown'],
  };
  const note = 'Drafted by an agent. Review it.';

  it('builds a draft spec with status draft, the url for a dynamic route and the given note', () => {
    const d = draftFromPlannerOutput({ route: '/products/[id]', url: 'http://h/products/7?x=1' }, output, note);
    expect(d).toEqual({
      frontmatter: { route: '/products/[id]', url: '/products/7?x=1', purpose: output.purpose, sources: [], flows: output.flows, invariants: output.invariants, checks: {}, status: 'draft' },
      body: note,
      drafted: 'model',
    });
    expect(validates(d).frontmatter).toEqual(d.frontmatter);
  });

  it('writes no url key for a static route', () => {
    const d = draftFromPlannerOutput({ route: '/contact', url: 'http://h/contact?x=1' }, output, note);
    expect(d.frontmatter).not.toHaveProperty('url');
    expect(d.frontmatter.route).toBe('/contact');
  });
});

describe('draftSpec skeleton (no model)', () => {
  it('takes the purpose from the title, writes a TODO note and no flows', async () => {
    const d = await draftSpec({ ...base, client: null });
    expect(d.drafted).toBe('skeleton');
    expect(d.frontmatter).toEqual({ route: '/contact', purpose: 'Contact | Shop', sources: [], flows: [], invariants: [], checks: {}, status: 'draft' });
    expect(d.body).toContain('TODO');
    validates(d);
  });

  it('falls back to the first level-1 heading when the title is empty, then to the route', async () => {
    expect((await draftSpec({ ...base, title: '  ', client: null })).frontmatter.purpose).toBe('Contact us');
    expect((await draftSpec({ ...base, title: '', ariaSnapshot: '- paragraph: hi', client: null })).frontmatter.purpose).toBe('The /contact page');
  });

  // the purpose is cut at 300 characters and written to a spec file: the page's secrets are masked before the cut
  it.each([
    ['the title', (text: string) => ({ title: text })],
    ['the heading', (text: string) => ({ title: '', ariaSnapshot: `- heading "${text}" [level=1]` })],
  ])('keeps no part of a secret that the cut of %s would split', async (_name, page) => {
    const token = 'gh' + 'p_' + 'a1B2'.repeat(9); // built from parts, so no committed file holds it
    const d = await draftSpec({ ...base, ...page(`${'x '.repeat(140)}${token}`), client: null });
    expect(d.frontmatter.purpose).toContain('ghp_…REDACTED');
    expect(d.frontmatter.purpose).not.toContain(token.slice(0, 5));
  });

  it('never makes a model call when the client is null, and a long title is cut to a valid purpose', async () => {
    const d = await draftSpec({ ...base, title: 'x'.repeat(500), client: null });
    expect(d.frontmatter.purpose.length).toBeLessThanOrEqual(300);
    validates(d);
  });
});
