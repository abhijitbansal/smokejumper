import { describe, expect, it } from 'vitest';
import { viewportFor } from '../src/index';

describe('viewportFor', () => {
  it('emulates a phone below 768 px', () => {
    expect(viewportFor(375)).toEqual({ width: 375, height: 812, isMobile: true });
    expect(viewportFor(767)).toEqual({ width: 767, height: 812, isMobile: true });
  });
  it('uses a desktop window from 768 px', () => {
    expect(viewportFor(769)).toEqual({ width: 769, height: 900, isMobile: false });
    expect(viewportFor(1440)).toEqual({ width: 1440, height: 900, isMobile: false });
  });
  it.each([
    [768, 1024],
    [1536, 960],
    [1728, 1117],
  ])('gives the width %i of a named screen the height %i with no screen in the plan', (width, height) => {
    expect(viewportFor(width)).toEqual({ width, height, isMobile: false });
  });
  it('takes the height of the plan screen of that width, and no other', () => {
    const screens = [{ name: 'wall', width: 1440, height: 600, isMobile: false }];
    expect(viewportFor(1440, screens)).toEqual({ width: 1440, height: 600, isMobile: false });
    expect(viewportFor(1441, screens)).toEqual({ width: 1441, height: 900, isMobile: false });
  });
});
