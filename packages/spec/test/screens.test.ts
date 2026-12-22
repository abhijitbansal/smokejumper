import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveConfig, SCREEN_NAMES, screenForWidth } from '../src/index';

const screens = (viewports: unknown) => resolveConfig({ baseURL: 'http://x', viewports }, '/r', 'c.ts').screens;

describe('viewports of the config', () => {
  it('takes a name, a width and a screen of your own, and keeps their order', () => {
    expect(screens(['macbook-16', 375, { name: 'desk', width: 1920, ratio: '16:9' }, { name: 'kiosk', width: 1080, height: 1920 }])).toEqual([
      { name: 'macbook-16', width: 1728, height: 1117, isMobile: false },
      { name: 'phone', width: 375, height: 812, isMobile: true },
      { name: 'desk', width: 1920, height: 1080, isMobile: false },
      { name: 'kiosk', width: 1080, height: 1920, isMobile: false },
    ]);
  });

  it('names a width that has no name after itself, and gives it the usual height', () => {
    expect(screens([1440, 390])).toEqual([
      { name: '1440px', width: 1440, height: 900, isMobile: false },
      { name: '390px', width: 390, height: 812, isMobile: true },
    ]);
  });

  it('drops an exact repeat of a width or a name, as 0.3 took one', () => {
    const config = resolveConfig({ baseURL: 'http://x', viewports: [375, 'tablet', 375, 'tablet', 1440, 1440] }, '/r', 'c.ts');
    expect(config.screens.map((s) => s.width)).toEqual([375, 768, 1440]);
    expect(config.viewports).toEqual([375, 'tablet', 1440]);
  });

  it.each([
    ['an unknown name', ['laptop'], /viewports\.0": unknown screen "laptop"; must be a width in pixels \(200 to 4000\), a name \(phone, tablet, windows-16, macbook-16\)/],
    ['a width out of range', [100], /viewports\.0": must be a width in pixels \(200 to 4000\)/],
    ['two of one width', ['phone', 375], /viewports\.1": "phone" and "phone" are both 375 px wide/],
    ['two of one name', [{ name: 'a', width: 500 }, { name: 'a', width: 600 }], /viewports\.1": two screens are named "a"/],
    ['a built-in name for another size', [{ name: 'phone', width: 390 }], /"phone" is a built-in screen/],
    ['a height and a ratio', [{ name: 'a', width: 500, height: 500, ratio: '1:1' }], /a height or a ratio, not both/],
    ['a ratio that is no ratio', [{ name: 'a', width: 500, ratio: '16/9' }], /ratio must be written width:height, such as '16:9'/],
    ['a ratio that gives a height out of range', [{ name: 'a', width: 4000, ratio: '1:9' }], /gives a height of 36000 px/],
    ['an unknown key', [{ name: 'a', width: 500, hieght: 500 }], /unknown key "hieght"; accepted keys: name, width, height, ratio/],
    ['an empty list', [], /invalid config key "viewports"/],
  ])('refuses %s', (_what, viewports, message) => {
    expect(() => screens(viewports)).toThrow(message);
  });

  it('gives any accepted width one screen of that width, and the named one where there is a name', () => {
    fc.assert(
      fc.property(fc.integer({ min: 200, max: 4000 }), (width) => {
        const screen = screenForWidth(width);
        expect(screen.width).toBe(width);
        expect(screen.isMobile).toBe(width < 768);
        expect((SCREEN_NAMES as string[]).includes(screen.name) || screen.name === `${width}px`).toBe(true);
      }),
    );
  });
});
