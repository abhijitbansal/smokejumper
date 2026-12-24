import type { Page } from 'playwright';
import { cssPath } from './css-path';

export type InPageFn<A, R> = (arg: A, cssPath: (el: Element) => string) => R | Promise<R>;

/** A function that is sent to the page beside the one that calls it. It must be written as `function name() {}` and refer to nothing but the page's globals and the other helpers. */
export type InPageHelper = (...args: never[]) => unknown;

const FUNCTION_DECLARATION = /^(async\s+)?function\b/;

/** The time a scan may still take in the page, and whether it ran out. */
export interface Clock {
  end: number;
  late: boolean;
}

/**
 * Runs `fn` in the page as one expression (D71). A long in-page function is split into `helpers`: they are declared next
 * to it, inside the same expression, so `fn` and the helpers call each other by name and nothing reaches the page's global
 * scope. A helper is sent as its own source text, which is why it must be a function declaration (a name in the text).
 */
export async function evalInPage<A, R>(page: Page, fn: InPageFn<A, R>, arg: A, helpers: readonly InPageHelper[] = []): Promise<R> {
  const call = `(${fn.toString()})(${JSON.stringify(arg ?? null)}, ${cssPath.toString()})`;
  if (helpers.length === 0) return (await page.evaluate(call)) as R;
  const declarations = helpers.map((helper) => {
    const source = helper.toString();
    if (!FUNCTION_DECLARATION.test(source)) {
      throw new Error(`evalInPage: the helper ${JSON.stringify(helper.name)} must be a function declaration (function name() {}), not an arrow function or a method`);
    }
    return source;
  });
  const expression = `(function () {\n${declarations.join('\n')}\nreturn ${call};\n})()`;
  return (await page.evaluate(expression)) as R;
}
