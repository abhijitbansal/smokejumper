// The name of the files of one page pass: short enough for any file system, apart for different pages, and holding no more
// of a route than the report shows.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveRecording } from '../src/page-pass';
import { pageKey } from '../src/page-key';
import { keyFor, type RunSession } from '../src/run-session';

const at = (path: string): string => new URL(path, 'http://127.0.0.1:3000').href;
const key = (path: string, route = path): string => pageKey(route, at(path), 375);
/** The longest name a run adds to a key, with the suffixes a second address and a flow pass add. */
const longestFile = (name: string): string => `${name.replace('@', '-v123456@')}-flows-full.png`;

describe('pageKey of a short route', () => {
  it.each([
    ['/', 'index@375'],
    ['/docs/getting-started', 'docs-getting-started@375'],
    [`${'/ab'.repeat(32)}/abcd`, `${'ab-'.repeat(32)}abcd@375`],
  ])('names %s as before', (route, name) => {
    expect(key(route)).toBe(name);
  });
});

describe('pageKey of a long route', () => {
  const words = 'ab/'.repeat(120);

  it('cuts a slug of over 100 characters, and keeps two such routes apart', () => {
    const [first, second] = [key(`/${words}first`), key(`/${words}second`)];
    expect(first).toMatch(/^(?:ab-){26}ab-[0-9a-f]{6}@375$/);
    expect(second).not.toBe(first);
  });

  it.each([
    ['a path', `/${words}end`],
    ['a path behind a hash, with a query on both sides', `/?q=1#/${words}end?tab=2`],
    ['one long word behind a hash', `/#/search/${'a'.repeat(400)}`],
  ])('gives %s a name that a file system takes', (_name, path) => {
    const url = new URL(at(path));
    const route = url.hash === '' ? url.pathname : `${url.pathname}${url.hash.split('?')[0]}`;
    expect(Buffer.byteLength(longestFile(pageKey(route, url.href, 1440)))).toBeLessThanOrEqual(255);
  });

  it('keeps two long hash pages of one route apart', () => {
    const long = `/#/search/${'a'.repeat(400)}`;
    expect(key(`${long}?page=1`, long)).not.toBe(key(`${long}?page=2`, long));
  });
});

describe('pageKey of a route that holds a token', () => {
  it.each([
    ['/#/reset;token=abc123secret', 'abc123secret'],
    ['/#/access_token=abc123secret&state=1', 'abc123secret'],
    ['/#/invite/9f8e7d6c5b4a39281706', '9f8e7d6c5b4a39281706'],
    ['/invite/9f8e7d6c5b4a39281706', '9f8e7d6c5b4a39281706'],
  ])('leaves it out of the name of %s', (path, token) => {
    expect(key(path)).not.toContain(token);
    expect(key(path)).toContain('redacted');
  });

  it('still gives two pages that differ only in the token files of their own', () => {
    const session = { keyOwners: new Map<string, string>() } as unknown as RunSession;
    const keys = ['/invite/9f8e7d6c5b4a39281706', '/invite/0a1b2c3d4e5f60718293'].map((path) => keyFor(session, path, at(path), 375));
    expect(new Set(keys).size).toBe(2);
  });
});

describe('the request log of a page pass that cannot be written', () => {
  let runDir: string;
  beforeEach(async () => {
    runDir = await mkdtemp(join(tmpdir(), 'sj-key-'));
  });
  afterEach(async () => {
    await rm(runDir, { recursive: true, force: true });
  });

  const state = (warnings: string[]) => ({
    input: { runDir },
    recorder: { settle: async () => {}, entries: [] },
    context: { tracing: { stop: async () => {} } },
    traceMs: 1000,
    warnings,
  });
  const rels = (name: string) => ({ requestLog: name, trace: 'trace.zip' });
  const finding = () => ({ evidence: { requestLog: 'x' } });

  it('is a warning, not an error, and no finding names it', async () => {
    const warnings: string[] = [];
    const found = finding();
    const saved = await saveRecording(state(warnings) as never, rels(`${'a'.repeat(300)}.json`), false, undefined, [found] as never);
    expect([saved.logSaved, found.evidence, warnings]).toEqual([false, {}, ['the request log could not be saved (ENAMETOOLONG)']]);
  });

  const failingTrace = (warnings: string[], message: string) => ({
    ...state(warnings),
    context: { tracing: { stop: async () => Promise.reject(new Error(message)) } },
  });

  it('drops a trace that cannot be written in the same way', async () => {
    const warnings: string[] = [];
    const found = { evidence: { trace: 'x' } };
    const saved = await saveRecording(failingTrace(warnings, "tracing.stop: ENOSPC: no space left on device, write '/x'") as never, rels('log.json'), true, undefined, [found] as never);
    expect([saved.traceSaved, found.evidence, warnings]).toEqual([false, {}, ['the trace could not be saved (ENOSPC)']]);
  });

  it('does not take a fault in building its text for a file that cannot be written', async () => {
    const warnings: string[] = [];
    const scrub = (): string => {
      throw new TypeError('scrub broke');
    };
    const broken = { ...state(warnings), input: { runDir, scrub }, recorder: { settle: async () => {}, entries: [{ url: 'http://app.test/' }] } };
    await expect(saveRecording(broken as never, rels('log.json'), false, undefined, [])).rejects.toThrow('scrub broke');
    expect(warnings).toEqual([]);
  });

  it('does not take another failure of the browser for a file that cannot be written', async () => {
    const stop = saveRecording(failingTrace([], 'tracing.stop: Target closed') as never, rels('log.json'), true, undefined, []);
    await expect(stop).rejects.toThrow('Target closed');
  });

  it('is named by the finding when it was written', async () => {
    await writeFile(join(runDir, 'seen'), '');
    const warnings: string[] = [];
    const found = finding();
    const saved = await saveRecording(state(warnings) as never, rels('log.json'), false, undefined, [found] as never);
    expect([saved.logSaved, found.evidence, warnings]).toEqual([true, { requestLog: 'x' }, []]);
  });
});
