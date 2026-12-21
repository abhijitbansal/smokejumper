/**
 * Texts that differ only in digits share one target. A suppression still covers only the texts it matches: the others
 * stay their own raw finding, so the report shows one of them and gates on it.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext, RawFinding } from '@smokejumper/core';
import { consoleCheck } from '../src/console';

const ACCEPTED = 'Request failed with status code 404';
const OTHER = 'Request failed with status code 500';

async function evaluate(texts: string[]): Promise<RawFinding[]> {
  let log: (message: unknown) => void = () => {};
  const page = { on: (event: string, handler: (message: unknown) => void) => void (event === 'console' && (log = handler)) } as unknown as Page;
  const context = { origin: 'http://app.test', suppressions: [{ pattern: 'status code 404', reason: 'known' }], phase: () => 'load' };
  const check = consoleCheck.create(context as unknown as CheckContext);
  await check.setup(page);
  for (const text of texts) log({ type: () => 'error', text: () => text, location: () => ({ url: '' }) });
  return check.evaluate();
}

const shown = (findings: RawFinding[]) => findings.map((f) => [f.message, f.gating, f.suppressedBy?.reason, f.details?.['count'], f.target]);
const TARGET = 'console.error:Request failed with status code N';
const accepted = (count: number) => [`console.error: ${ACCEPTED}`, false, 'known', count, TARGET];
const open = (count: number) => [`console.error: ${OTHER}`, true, undefined, count, TARGET];

describe('a suppression of a console text', () => {
  it('leaves another text of the same target gating, when the accepted one comes first', async () => {
    expect(shown(await evaluate([ACCEPTED, OTHER]))).toEqual([accepted(1), open(1)]);
  });

  it('leaves it gating when the accepted one comes second', async () => {
    expect(shown(await evaluate([OTHER, ACCEPTED]))).toEqual([open(1), accepted(1)]);
  });

  it('still counts repeats as one finding on each side', async () => {
    const texts = [ACCEPTED, OTHER, ACCEPTED, 'Request failed with status code 503'];
    expect(shown(await evaluate(texts))).toEqual([accepted(2), open(2)]);
  });
});
