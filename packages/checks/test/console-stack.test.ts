/**
 * A page writes `error.stack`, so a line of it may be as long as the page likes. The stack is read line by line with a
 * pattern whose work grows with the square of a line, so a line no real frame could be is not read at all.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { consoleCheck } from '../src/console';

async function originOf(stack: string): Promise<unknown> {
  const handlers: Record<string, (event: unknown) => void> = {};
  const page = { on: (event: string, handler: (event: unknown) => void) => void (handlers[event] = handler) } as unknown as Page;
  const check = consoleCheck.create({ origin: 'http://app.test', suppressions: [], phase: () => 'load' } as unknown as CheckContext);
  await check.setup(page);
  handlers['pageerror']?.({ message: 'boom', stack });
  const [finding] = await check.evaluate();
  return finding?.details?.['scriptOrigin'];
}

describe('the script origin of an uncaught exception', () => {
  it('is that of the top frame', async () => {
    expect(await originOf('Error: boom\n    at f (http://cdn.app.test/a.js:1:2)\n    at http://app.test/b.js:1:2')).toBe('http://cdn.app.test');
  });

  it('is not read from a line longer than 4000 characters', async () => {
    const long = `    at f (http://cdn.app.test/${'a'.repeat(4_000)}.js:1:2)`;
    expect(await originOf(`Error: boom\n${long}\n    at http://other.app.test/b.js:1:2`)).toBe('http://other.app.test');
  });
});
