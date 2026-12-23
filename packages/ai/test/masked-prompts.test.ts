/**
 * In a planner or resolver prompt the address, the route and the links are masked by shape, as a file name is (D459). The
 * title, the page snapshot and an error text have named secrets redacted only, so a token of no named kind can stand there.
 * No answer that writes the mask is used: it would go into a draft spec or into the committed action cache, where it can
 * only fail.
 */
import { describe, expect, it } from 'vitest';
import type { CompletionRequest } from '../src/index';
import { Budget, createLlmLogger, createModelClient, draftSpec, type ModelClient } from '../src/index';
import { resolveExpect } from '../src/flow-expect';
import { resolveStep } from '../src/flow-step';
import type { FlowRunCtx, StepTrace } from '../src/flow-types';
import { buildPlannerPrompt } from '../src/prompts/planner';
import { buildResolverPrompt } from '../src/prompts/resolver';
import { fakeModel, type FakeModel } from './helpers/fake-model';

const APP = 'http://app.test';
// made up; the second is in the shape of a personal access token and joined here so that no scanner reads it as one
const INVITE = '9f8e7d6c5b4a39281706';
const RESET = 'madeup0123456789';
const PAT = ['ghp', 'a1B2c3D4e5F6g7H8i9J0a1B2c3D4e5F6g7H8'].join('_');

const textOf = (prompt: { user: ReadonlyArray<{ type: string; text?: string }> }): string => prompt.user.map((p) => p.text ?? '').join('\n');
const asked = (request: CompletionRequest): string => {
  const content = request.messages.find((m) => m.role === 'user')!.content;
  return typeof content === 'string' ? content : textOf({ user: content });
};
const client = (fake: FakeModel): ModelClient =>
  createModelClient({ provider: fake.provider, budget: new Budget({ maxUsd: 10, deadline: Number.POSITIVE_INFINITY }), logger: createLlmLogger('/dev/null'), baseURL: 'https://api.anthropic.com/v1' });

describe('the planner prompt', () => {
  const input = {
    route: `/invite/${INVITE}`,
    url: `${APP}/invite/${INVITE}`,
    title: 'Invite',
    ariaSnapshot: `- link "Reset":\n  - /url: /reset?token=${RESET}`,
    links: [`${APP}/invite/${INVITE}`, `${APP}/reset?token=${RESET}`],
    hasScreenshot: false,
  };

  it('masks the route, each link and the snapshot', () => {
    const text = textOf(buildPlannerPrompt(input));
    expect(text).not.toContain(INVITE);
    expect(text).not.toContain(RESET);
    expect(text).toContain('Route: /invite/REDACTED');
    expect(text).toContain(`\n${APP}/invite/REDACTED\n${APP}/reset?token=REDACTED\n`);
  });

  it('masks a token that the cut of the snapshot would split, and one in the title', () => {
    const text = textOf(buildPlannerPrompt({ ...input, title: `Key ${PAT}`, ariaSnapshot: `${'x '.repeat(40)}${PAT}`, maxChars: 100 }));
    expect(text).not.toContain(PAT.slice(0, 12));
  });
});

describe('the resolver prompt', () => {
  it('masks the snapshot before it is cut, and the error of the attempt before', () => {
    const text = textOf(
      buildResolverPrompt({
        mode: 'step',
        text: 'Open the reset page',
        url: `${APP}/a`,
        ariaSnapshot: `  - /url: /reset?token=${RESET}\n${'x '.repeat(20)}${PAT}`,
        previousError: `page.goto: ${APP}/reset?token=${RESET} timed out`,
        maxChars: 90,
      }),
    );
    expect(text).not.toContain(RESET);
    expect(text).not.toContain(PAT.slice(0, 8));
    expect(text).toContain('/reset?token=REDACTED');
  });
});

const INVITE_PAGE = { route: `/invite/${INVITE}`, url: `${APP}/invite/${INVITE}`, title: 'Invite', ariaSnapshot: '- heading "REDACTED files"', links: [] as string[], model: 'claude-haiku-4-5' };

describe('a planner answer that writes the mask', () => {
  const draft = async (step: string, expectation?: string) => {
    const reply = { purpose: 'Accept an invitation.', flows: [{ id: 'accept', steps: [step], ...(expectation ? { expect: expectation } : {}) }] };
    return draftSpec({ ...INVITE_PAGE, client: client(fakeModel([{ when: 'Route:', reply }])) });
  };

  it.each<[string, string, string?]>([
    ['a step that goes to the masked address', 'Go to /invite/REDACTED'],
    ['an expectation that names a masked query', 'Click Accept', 'URL contains /done?token=REDACTED'],
    ['a step that fills in a masked token', 'Fill Code with ghp_…REDACTED'],
  ])('gives a skeleton for %s', async (_name, step, expectation) => {
    const result = await draft(step, expectation);
    expect([result.drafted, result.frontmatter.flows]).toEqual(['skeleton', []]);
  });

  it('is used when the word is one that the page itself shows', async () => {
    const result = await draft('Click REDACTED files', 'shows "REDACTED files".');
    expect([result.drafted, result.frontmatter.flows.map((f) => f.steps)]).toEqual(['model', [['Click REDACTED files']]]);
  });
});

/** What one step or expectation of a flow works with, on a page at `at`; `sent` is where a goto took it. */
function flowOn(at: string, snapshot: string, reply: unknown) {
  const sent: string[] = [];
  const cached: unknown[] = [];
  const fake = fakeModel([{ when: 'URL:', reply }]);
  const context = {};
  const page = { url: () => at, context: () => context, locator: () => ({ ariaSnapshot: async () => snapshot }), goto: async (url: string) => void sent.push(url), on: () => undefined, off: () => undefined };
  const ctx = {
    page,
    base: new URL(APP),
    guard: { foreignOrigin: () => null, takeBlocked: () => null },
    halted: () => null,
    timeouts: { resolveMs: 0, actionMs: 0, idleMs: 0, settleMs: 0 },
    env: { client: client(fake), model: 'claude-haiku-4-5' },
    spec: { id: 'invite', frontmatter: { route: '/invite' } },
    flow: { id: 'accept', steps: [] },
    cache: { get: () => undefined, set: (entry: unknown) => cached.push(entry) },
    counters: { calls: 0 },
  } as unknown as FlowRunCtx;
  const trace: StepTrace = { offOrigin: false, safetyStopped: false, sent: false, pending: undefined };
  return { ctx, trace, sent, cached, fake };
}

describe('a resolver answer that writes the mask', () => {
  const at = `${APP}/invite/${INVITE}`;

  it('fails a step, without acting or keeping it for the cache', async () => {
    const f = flowOn(at, '- heading "REDACTED files"', { actions: [{ kind: 'goto', path: '/invite/REDACTED' }] });
    const result = await resolveStep(f.ctx, f.trace, 0, 'Open the invitation again');
    expect(result).toMatchObject({ status: 'failed', error: expect.stringMatching(/^the model gave no usable actions .*REDACTED/) });
    expect([f.sent, f.trace.pending]).toEqual([[], undefined]);
  });

  it('fails an expectation, without keeping it for the cache', async () => {
    const f = flowOn(at, '- heading "Welcome"', { assertions: [{ kind: 'url', pathIncludes: '/invite/REDACTED' }] });
    const result = await resolveExpect(f.ctx, 1, 'we are still on the invitation');
    expect(result).toMatchObject({ status: 'failed', error: expect.stringMatching(/^the model gave no usable assertions .*REDACTED/) });
    expect(result).not.toHaveProperty('proposed');
    expect(f.cached).toEqual([]);
  });

  it('is used for a step and an expectation when the address itself holds the word', async () => {
    const files = `${APP}/REDACTED-files`;
    const step = flowOn(files, `- link "Files":\n  - /url: /REDACTED-files`, { actions: [{ kind: 'goto', path: '/REDACTED-files' }] });
    expect(await resolveStep(step.ctx, step.trace, 0, 'Open the files again')).toMatchObject({ status: 'passed' });
    expect(step.sent).toEqual([files]);
    const expectation = flowOn(files, '- heading "Files"', { assertions: [{ kind: 'url', pathIncludes: '/REDACTED-files' }] });
    expect(await resolveExpect(expectation.ctx, 1, 'we are still on the files')).toMatchObject({ status: 'passed' });
  });

  // the error of a failed attempt holds the mask that the tool put there: it is not a word of the page
  it('is turned down when only the error of the attempt before holds the word, for an expectation', async () => {
    const stale = { kind: 'expect', assertions: [{ kind: 'url', pathIncludes: '/done' }] };
    const f = flowOn(at, '- heading "Welcome"', { assertions: [{ kind: 'url', pathIncludes: '/invite/REDACTED' }] });
    f.ctx.cache.get = () => stale as ReturnType<FlowRunCtx['cache']['get']>;
    const result = await resolveExpect(f.ctx, 1, 'we are done');
    expect(asked(f.fake.requests[0]!)).toContain('Previous attempt failed: the URL /invite/REDACTED does not match "/done"');
    expect(result).toMatchObject({ status: 'failed', error: 'the URL /invite/REDACTED does not match "/done"' });
    expect(result).not.toHaveProperty('proposed');
  });

  it('proposes a clean expectation for a person to review when the cached one fails', async () => {
    const stale = { kind: 'expect', assertions: [{ kind: 'url', pathIncludes: '/done' }] };
    const f = flowOn(at, '- heading "Welcome"', { assertions: [{ kind: 'url', pathIncludes: '/invite' }] });
    f.ctx.cache.get = () => stale as ReturnType<FlowRunCtx['cache']['get']>;
    expect(await resolveExpect(f.ctx, 1, 'we are done')).toMatchObject({ status: 'failed', proposed: [{ kind: 'url', pathIncludes: '/invite' }] });
  });

  it('is turned down when only the error of the attempt before holds the word, for a step', async () => {
    // the cached action finds nothing, so it has sent nothing, and its error names the masked address
    const stale = { kind: 'step', actions: [{ kind: 'click', target: { css: 'a[href="/invite/REDACTED"]' } }] };
    const f = flowOn(at, '- heading "Welcome"', { actions: [{ kind: 'goto', path: '/invite/REDACTED' }] });
    f.ctx.cache.get = () => stale as ReturnType<FlowRunCtx['cache']['get']>;
    const nothing = { filter: () => nothing, count: async () => 0, ariaSnapshot: async () => '- heading "Welcome"' };
    f.ctx.page.locator = () => nothing as unknown as ReturnType<FlowRunCtx['page']['locator']>;
    const result = await resolveStep(f.ctx, f.trace, 0, 'Open the invitation again');
    expect(asked(f.fake.requests[0]!)).toContain('Previous attempt failed: no visible element matches {"css":"a[href=\\"/invite/REDACTED\\"]"}');
    expect(result).toMatchObject({ status: 'failed', error: expect.stringMatching(/^the model gave no usable actions .*REDACTED/) });
    expect(f.trace.pending).toBeUndefined();
  });

  it('asks the resolver with the address masked', async () => {
    const f = flowOn(at, '- heading "Welcome"', { actions: [{ kind: 'goto', path: '/docs' }] });
    await resolveStep(f.ctx, f.trace, 0, 'Open the documents');
    expect(asked(f.fake.requests[0]!)).not.toContain(INVITE);
  });
});
