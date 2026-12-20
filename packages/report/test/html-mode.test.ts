import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { SCRIPT } from '../src/html/script';
import { pageScripts, report } from './helpers';

/**
 * The script of the page run against a stand-in for the parts of the browser it meets while the page is still loading:
 * `document.readyState` is `loading`, so nothing of the body exists yet, and the stored choice is whatever `storage` gives.
 * The oracle for "before the first paint" is that the attribute is set during this run, with no `DOMContentLoaded` fired.
 */
function runWhileLoading(storage: { get: () => string | null } | 'throws' | 'absent'): { mode: string | null; deferred: string[]; errors: unknown[] } {
  const attrs = new Map<string, string>([['data-mode', 'day']]);
  const deferred: string[] = [];
  const errors: unknown[] = [];
  const document = {
    readyState: 'loading',
    documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v), getAttribute: (k: string) => attrs.get(k) ?? null, classList: { add: () => undefined } },
    addEventListener: (type: string) => deferred.push(type),
  };
  const window: Record<string, unknown> = {};
  if (storage === 'throws') Object.defineProperty(window, 'localStorage', { get: () => { throw new Error('SecurityError: storage is blocked'); } });
  else if (storage !== 'absent') window.localStorage = { getItem: () => storage.get(), setItem: () => undefined };
  try {
    runInNewContext(SCRIPT, { document, window, location: { hash: '' } });
  } catch (error) {
    errors.push(error);
  }
  return { mode: attrs.get('data-mode') ?? null, deferred, errors };
}

describe('the script applies the stored mode before the body exists', () => {
  it('sets Night from a stored night, while the page is still loading', () => {
    const run = runWhileLoading({ get: () => 'night' });
    expect(run.errors).toEqual([]);
    expect(run.mode).toBe('night');
    expect(run.deferred).toEqual(['DOMContentLoaded']); // control: the rest of the script waits for the body, so the mode was set without it
  });

  it('keeps Day from a stored day', () => {
    expect(runWhileLoading({ get: () => 'day' }).mode).toBe('day');
  });

  it.each([
    ['nothing stored', null],
    ['a value the page never writes', 'purple'],
    ['a value with markup', '"><img src=x onerror=alert(1)>'],
    ['an empty value', ''],
  ])('keeps Day when the stored value is %s', (_label, value) => {
    const run = runWhileLoading({ get: () => value });
    expect(run.errors).toEqual([]);
    expect(run.mode).toBe('day');
  });

  it('keeps Day and raises no error when the browser refuses to give out its storage (a file: page, a private window)', () => {
    const run = runWhileLoading('throws');
    expect(run.errors).toEqual([]);
    expect(run.mode).toBe('day');
  });

  it('keeps Day and raises no error when reading the stored value throws', () => {
    const run = runWhileLoading({ get: () => { throw new Error('QuotaExceededError'); } });
    expect(run.errors).toEqual([]);
    expect(run.mode).toBe('day');
  });

  it('keeps Day when there is no storage at all', () => {
    const run = runWhileLoading('absent');
    expect(run.errors).toEqual([]);
    expect(run.mode).toBe('day');
  });
});

describe('the one script sits in the head', () => {
  it('is the only executable script, after the policy and the style and before the body', () => {
    const html = renderHtml(report());
    expect(pageScripts(html).code).toEqual([SCRIPT]);
    const script = html.indexOf(`<script>${SCRIPT}</script>`);
    expect(script).toBeGreaterThan(html.indexOf('<meta http-equiv="Content-Security-Policy"'));
    expect(script).toBeGreaterThan(html.indexOf('</style>'));
    expect(script).toBeLessThan(html.indexOf('</head>'));
    expect(script).toBeLessThan(html.indexOf('<body>'));
  });
});
