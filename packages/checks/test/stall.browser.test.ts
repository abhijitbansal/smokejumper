import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultChecks, perf, security } from '../src/index';
import { createEnv, type Env } from './helpers';

/**
 * The bound of one read of the page that these tests give the pass. The real checks run here (axe included), and one of them
 * can hold the main thread for a while on a loaded machine: the bound is well over a second so that a healthy page is
 * never called stalled.
 */
const READ_MS = 2000;
/**
 * A stalled page answers none of the recorder's reads either, and those have bounds of their own that run before any check
 * reads the page: the two stall tests take over 10 s each (measured), and get a long limit. The request-log read has its own
 * 5 s bound, which they shorten (`STALLED_LOG_READ_MS`; a test in `packages/core` keeps the real one).
 */
const TEST_MS = 60_000;
/** A stalled page never answers, so this bound races nothing. */
const STALLED_LOG_READ_MS = 250;

describe('every shipped check on a page whose main thread stops after it loads (D291)', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv();
  });
  afterAll(() => env.close());

  const timeouts = { networkIdleMs: 1500, settleMs: 50, readMs: READ_MS };
  const stalled = { ...timeouts, logReadMs: STALLED_LOG_READ_MS };

  // overflow reads first and stalls; the checks after it that read the page cannot, whether or not they throw. The checks that
  // read nothing from the page (console, failed requests, duplicate requests) and the advisory ones that say they need no page
  // (`perf` and `security`: their notes say what was not read, D292) are not incomplete.
  it('marks the checks that needed to read the page incomplete, and the ones that read nothing or need no page complete', async () => {
    const r = await env.run({ path: '/stall/stalls.html', checks: defaultChecks, timeouts: stalled });
    expect(r.page.incomplete).toEqual(['overflow', 'a11y', 'broken-links', 'vitals']);
    expect(r.warnings.filter((w) => w.includes('did not answer a read'))).toHaveLength(1);
    // nothing of a check that did not finish is reported for the page
    expect(r.findings.filter((f) => ['overflow', 'a11y', 'broken-links', 'vitals'].includes(f.checkId))).toEqual([]);
  }, TEST_MS);

  // a config can switch off every check that reads the page but these two: a stall then costs no check a result it held
  it('marks nothing incomplete when only the advisory checks run on a stalled page, and the warning says the page stalled', async () => {
    const r = await env.run({ path: '/stall/stalls.html', checks: [perf, security], timeouts: stalled });
    expect(r.page.incomplete).toBeUndefined();
    expect(r.warnings.filter((w) => w.includes('did not answer a read'))).toHaveLength(1);
  }, TEST_MS);

  // the positive control: the same checks on a page that answers leave nothing incomplete
  it('marks nothing incomplete on a page that answers', async () => {
    const r = await env.run({ path: '/overflow/clean-ellipsis.html', checks: defaultChecks, timeouts });
    expect(r.page.incomplete).toBeUndefined();
    expect(r.warnings.filter((w) => w.includes('did not answer a read'))).toEqual([]);
  }, TEST_MS);
});
