import { describe, expect, it } from 'vitest';
import { PoolFailure } from '../src/run-pool';
import type { RunSession } from '../src/run-session';
import { newRefusals } from '../src/refusal';
import { lostPage, settleUnreached, type Unreached } from '../src/run-unreached';

const failed = (message: string) => ({ warnings: [], findings: [{ checkId: 'page', target: 'unreachable', message: `Page did not load: ${message}` }] });

describe('lostPage', () => {
  it.each(['page.goto: net::ERR_CONNECTION_TIMED_OUT at https://a.test/', 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://a.test/', 'page.goto: Timeout 30000ms exceeded.'])('takes %s for a lost connection', (message) => {
    expect(lostPage(failed(message))).toBe(message);
  });
  it.each(['page.goto: net::ERR_CERT_DATE_INVALID at https://a.test/', 'page.goto: net::ERR_TOO_MANY_REDIRECTS at https://a.test/', 'page.goto: net::ERR_ABORTED at https://a.test/'])('leaves %s as it is', (message) => {
    expect(lostPage(failed(message))).toBeNull();
  });
});

describe('settleUnreached', () => {
  const session = (unreached: Unreached[]) => ({ unreached, refusals: newRefusals(), pages: [{ status: 200 }], plan: { deadline: Date.now() + 60_000 } }) as unknown as RunSession;

  it('records what the first tries said when the browser is gone at the second, and ends as a run that broke off', async () => {
    const recorded: string[] = [];
    const pass = (url: string): Unreached => ({
      url,
      error: 'lost',
      again: () => Promise.reject(new Error('the browser is gone')),
      record: () => {
        recorded.push(url);
        return { links: [], guarded: false };
      },
    });
    await expect(settleUnreached(session([pass('/a'), pass('/b')]), true)).rejects.toBeInstanceOf(PoolFailure);
    expect(recorded).toEqual(['/a', '/b']);
  });
});
