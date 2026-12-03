import { describe, expect, it } from 'vitest';
import { viewportFor } from '../src/index';

describe('viewportFor', () => {
  it('emulates a phone below 768 px', () => {
    expect(viewportFor(375)).toEqual({ width: 375, height: 812, isMobile: true });
    expect(viewportFor(767)).toEqual({ width: 767, height: 812, isMobile: true });
  });
  it('uses a desktop window from 768 px', () => {
    expect(viewportFor(768)).toEqual({ width: 768, height: 900, isMobile: false });
    expect(viewportFor(1440)).toEqual({ width: 1440, height: 900, isMobile: false });
  });
});
