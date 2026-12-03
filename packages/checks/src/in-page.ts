import type { Page } from 'playwright';
import { cssPath } from './css-path';

export type InPageFn<A, R> = (arg: A, cssPath: (el: Element) => string) => R | Promise<R>;

export async function evalInPage<A, R>(page: Page, fn: InPageFn<A, R>, arg: A): Promise<R> {
  const expression = `(${fn.toString()})(${JSON.stringify(arg ?? null)}, ${cssPath.toString()})`;
  return (await page.evaluate(expression)) as R;
}
