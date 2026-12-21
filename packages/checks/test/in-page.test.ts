import { runInNewContext } from 'node:vm';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { cssPath } from '../src/css-path';
import { evalInPage } from '../src/in-page';

/** A page whose `evaluate` runs the expression in a fresh JavaScript context, as the browser does, and keeps what it was given. */
function pageThatRuns(): { page: Page; expressions: string[] } {
  const expressions: string[] = [];
  const page = {
    evaluate: (expression: string) => {
      expressions.push(expression);
      return Promise.resolve(runInNewContext(expression, {}));
    },
  } as unknown as Page;
  return { page, expressions };
}

function twice(n: number): number {
  return n * 2;
}
function fourTimes(n: number): number {
  return twice(twice(n));
}

describe('evalInPage', () => {
  it('sends one expression that calls the function with the argument and the shared cssPath', async () => {
    const { page, expressions } = pageThatRuns();
    const fn = (arg: { n: number }, path: unknown): { n: number; pathIsFunction: boolean } => ({ n: arg.n, pathIsFunction: typeof path === 'function' });
    const result = await evalInPage(page, fn, { n: 7 });
    expect(result).toEqual({ n: 7, pathIsFunction: true });
    expect(expressions).toEqual([`(${fn.toString()})({"n":7}, ${cssPath.toString()})`]);
  });

  it('puts a helper function in scope of the function, without passing it', async () => {
    const { page } = pageThatRuns();
    const result = await evalInPage(page, (arg: { n: number }) => twice(arg.n), { n: 21 }, [twice]);
    expect(result).toBe(42);
  });

  it('lets helpers call each other, whatever their order', async () => {
    const { page } = pageThatRuns();
    const run = (arg: { n: number }): number => fourTimes(arg.n);
    expect(await evalInPage(page, run, { n: 5 }, [fourTimes, twice])).toBe(20);
    expect(await evalInPage(page, run, { n: 5 }, [twice, fourTimes])).toBe(20);
  });

  it('keeps a helper out of the global scope of the page', async () => {
    const globals: Record<string, unknown> = {};
    const page = { evaluate: (expression: string) => Promise.resolve(runInNewContext(expression, globals)) } as unknown as Page;
    await evalInPage(page, (arg: { n: number }) => twice(arg.n), { n: 1 }, [twice]);
    expect(Object.keys(globals)).toEqual([]);
    expect(await runInNewContext('typeof twice', globals)).toBe('undefined');
  });

  it('refuses a helper that is not written as a function declaration, and names it', async () => {
    const { page } = pageThatRuns();
    const arrow = (n: number): number => n + 1;
    await expect(evalInPage(page, () => 1, null, [arrow])).rejects.toThrow(/helper .* must be a function declaration/);
  });
});
