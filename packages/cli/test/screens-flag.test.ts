import { describe, expect, it } from 'vitest';
import { prepareCrawl, type CrawlOptions } from '../src/commands/crawl';
import type { ExecuteArgs } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';

const BASE = 'http://127.0.0.1:4010';
/** A screen of the project's own at a preset's width (1728), and one at a width of its own. */
const OWN = [{ name: 'studio', width: 1728, height: 1000 }, { name: 'classic', width: 1600, ratio: '4:3' }];

const project = (viewports?: unknown): Promise<string> =>
  tempProject({ 'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: BASE, ...(viewports === undefined ? {} : { viewports }) })};\n` });

async function prepare(options: CrawlOptions, viewports?: unknown): Promise<{ result: ExecuteArgs | number; stderr: string }> {
  const f = fakeIo(await project(viewports));
  const result = await prepareCrawl(`${BASE}/`, options, f.io);
  return { result, stderr: f.stderr() };
}

/** The screens the plan of the crawl opens its widths at, as `name WxH`. */
function opened(r: { result: ExecuteArgs | number }): string[] {
  const args = r.result as ExecuteArgs;
  const screens = args.screens ?? args.config.screens;
  return (args.crawl as NonNullable<ExecuteArgs['crawl']>).viewports.map((width) => {
    const s = screens.find((x) => x.width === width);
    return s === undefined ? `no screen of ${width}` : `${s.name} ${s.width}x${s.height}`;
  });
}

describe('crawl --viewports', () => {
  it('takes preset names, names of the project and widths, mixed, in the order given', async () => {
    const r = await prepare({ viewports: 'phone, classic,1440' }, OWN);
    expect(r.stderr).toBe('');
    expect(opened(r)).toEqual(['phone 375x812', 'classic 1600x1200', '1440px 1440x900']);
  });

  it("gives a bare width the project's screen of that width", async () => {
    expect(opened(await prepare({ viewports: '1728' }, OWN))).toEqual(['studio 1728x1000']);
  });

  it('takes a preset name over the screen of the project at the same width', async () => {
    expect(opened(await prepare({ viewports: 'macbook-16' }, OWN))).toEqual(['macbook-16 1728x1117']);
  });

  it.each(['375,1440,375', 'phone,1440,phone'])('drops an exact repeat in %s, as 0.3 took one', async (value) => {
    const r = await prepare({ viewports: value });
    expect(r.stderr).toBe('');
    expect(opened(r)).toEqual(['phone 375x812', '1440px 1440x900']);
  });

  it('keeps the screens of the config without the flag', async () => {
    expect(opened(await prepare({}, OWN))).toEqual(['studio 1728x1000', 'classic 1600x1200']);
  });

  it('names what it accepts for a name it does not know, with the names of the project', async () => {
    const r = await prepare({ viewports: 'phone,desktop' }, OWN);
    expect(r.result).toBe(2);
    expect(r.stderr).toBe(
      'error: --viewports: "desktop" is not a screen; give a width in pixels (200 to 4000) or one of: phone, tablet, windows-16, macbook-16, studio, classic\n',
    );
  });

  it.each([[''], ['100'], ['5000'], ['375,'], ['Phone'], ['375 768']])('refuses %j before anything else, with what a part may be', async (value) => {
    const r = await prepare({ viewports: value });
    expect(r.result).toBe(2);
    expect(r.stderr).toBe(`error: --viewports must be comma-separated widths from 200 to 4000 or screen names (got "${value}")\n`);
  });

  it.each([
    ['1728,studio', '"studio" and "studio" are both 1728 px wide'],
    ['macbook-16,studio', '"studio" and "macbook-16" are both 1728 px wide'],
    ['375,phone', '"phone" and "phone" are both 375 px wide'],
  ])('refuses %s, two of one width, in the words of the config', async (value, pair) => {
    const r = await prepare({ viewports: value }, OWN);
    expect(r.result).toBe(2);
    expect(r.stderr).toBe(`error: --viewports: ${pair}; a run takes one screen for a width, because runs are compared by width\n`);
  });
});
