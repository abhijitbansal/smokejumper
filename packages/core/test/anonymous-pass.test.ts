/** A check is told that a pass is anonymous only when nothing in it could sign the visitor in (D455). */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { startAttempt, type PagePassEnv } from '../src/page-pass-state';
import type { CheckContext, CheckPlugin } from '../src/types';

type Input = Partial<Pick<PagePassEnv['input'], 'storageState' | 'http' | 'signedInBySpec' | 'url' | 'baseURL'>>;

/** What a check of one attempt of a page pass with `input` is told. */
async function contextOf(input: Input): Promise<CheckContext> {
  const seen: CheckContext[] = [];
  const check: CheckPlugin = {
    id: 'console',
    listener: true,
    create: (ctx) => {
      seen.push(ctx);
      return { setup: async () => {}, collect: async () => {}, evaluate: async () => [] };
    },
  };
  const page = { on: () => page } as unknown as Page;
  const env = {
    input: { route: '/', url: 'http://app.test/', checks: [check], devServer: false, ...input },
    context: { newPage: async () => page },
  } as unknown as PagePassEnv;
  await startAttempt(env);
  return seen[0] as CheckContext;
}

describe('the check context of a page pass', () => {
  it.each<[string, Input]>([
    ['it has no sign-in and no http access', {}],
    ['its http options only ignore certificate errors', { http: { ignoreHTTPSErrors: true } }],
    ['its http options hold an empty list of headers', { http: { headers: {} } }],
    ['an @ stands in the path or the query only, not before the host', { url: 'http://app.test/@ann?to=a@b.test', baseURL: 'http://app.test/' }],
  ])('is anonymous when %s', async (_name, input) => {
    expect((await contextOf(input)).anonymous).toBe(true);
  });

  it.each<[string, Input]>([
    ['it has a saved sign-in', { storageState: '/state.json' }],
    ['its spec signs in', { signedInBySpec: true }],
    ['it sends a header of http access', { http: { headers: { 'x-bypass': 't' } } }],
    ['it has a password of http access', { http: { credentials: { username: 'u', password: 'p' } } }],
    ['it has a saved sign-in under a spec that does not sign in', { storageState: '/state.json', signedInBySpec: false }],
    ['its address holds a user and a password', { url: 'http://ann:pw@app.test/' }],
    ['its address holds a user alone', { url: 'http://ann@app.test/' }],
    ['its address holds a password alone', { url: 'http://:pw@app.test/' }],
    // a link that a crawl read off a page does not carry them
    ['the base address holds a password, though the page\'s own does not', { url: 'http://app.test/next', baseURL: 'http://ann:pw@app.test/' }],
  ])('is not anonymous when %s', async (_name, input) => {
    expect((await contextOf(input)).anonymous).toBeUndefined();
  });
});
