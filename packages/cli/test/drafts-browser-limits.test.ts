// A browser for the drafts that does not start, or does not end, is a warning that names the routes: the report of the run
// is written after the drafts, so nothing here may throw or wait without end.
import { describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { resolveConfig } from '@smokejumper/spec';
import { draftInOwnBrowser } from '../src/commands/drafts';

const opts = {
  routes: ['/a', '/items/[id]', '/b'],
  baseURL: 'http://localhost:3100',
  config: resolveConfig({ baseURL: 'http://localhost:3100' }, '/r', null),
  client: null,
  runDir: '/r/run',
  runRef: 'run',
  deadline: 0,
};
const NOT_STARTED = 'the browser could not be started; is it installed (npx playwright install chromium)?';

describe('the browser of the drafts', () => {
  it('that fails to start is a warning for each concrete route, with the first line of the error', async () => {
    const result = await draftInOwnBrowser(() => Promise.reject(new Error('Executable does not exist\nat somewhere')), opts);

    const why = `${NOT_STARTED} (Executable does not exist)`;
    expect(result).toEqual({ drafts: [], texts: {}, warnings: [`no draft for /a: ${why}`, `no draft for /b: ${why}`], browserFault: why });
  });

  it('that gives no answer within the limit is the same warning, and one that starts later is closed', async () => {
    let start: (browser: Browser) => void = () => undefined;
    let closed: () => void = () => undefined;
    const isClosed = new Promise<void>((resolve) => (closed = resolve));

    const result = await draftInOwnBrowser(() => new Promise<Browser>((resolve) => (start = resolve)), opts, { launchMs: 20, closeMs: 20 });
    start({ close: async () => closed() } as unknown as Browser);

    expect(result.warnings).toEqual([`no draft for /a: ${NOT_STARTED}`, `no draft for /b: ${NOT_STARTED}`]);
    await isClosed;
  });

  it('that does not close within the limit is a warning that names the routes, and the result is returned', async () => {
    const stuck = { close: () => new Promise<void>(() => undefined) } as unknown as Browser;

    const result = await draftInOwnBrowser(async () => stuck, { ...opts, routes: ['/a'] }, { launchMs: 1000, closeMs: 20 });

    expect(result.drafts).toEqual([]);
    // this browser has no `newContext` either: the page is one warning, the close another
    expect(result.warnings).toEqual(['no draft for /a: the browser could not open the page', 'the browser that drafted /a did not close']);
  });
});
