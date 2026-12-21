import { fc, it } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import { layoutOf, type PageMeasure } from '../src/picture-layout';

const PHONE: PageMeasure = { left: 20, top: 300, right: 620, bottom: 350, docWidth: 620, docHeight: 3000, screenWidth: 375 };
const at = (over: Partial<PageMeasure>): PageMeasure => ({ ...PHONE, ...over });
const boxed = { box: true };

describe('layoutOf: the size of the picture', () => {
  it('is as wide as the screen when the element is inside it', () => {
    expect(layoutOf(at({ left: 20, right: 120, docWidth: 375 }), boxed)?.clip).toMatchObject({ x: 0, width: 375 });
  });

  it('reaches to the right edge of an element that goes past the screen', () => {
    expect(layoutOf(PHONE, boxed)?.clip.width).toBe(620);
  });

  it('stops at 2400 px for a very wide element', () => {
    expect(layoutOf(at({ right: 9000, docWidth: 9000 }), boxed)?.clip.width).toBe(2400);
  });

  it('goes on past 2400 px to hold an element that starts further right', () => {
    expect(layoutOf(at({ left: 3000, right: 3100, docWidth: 9000 }), boxed)?.clip.width).toBe(3116);
  });

  it('shows 120 px above and below the element', () => {
    expect(layoutOf(at({ top: 500, bottom: 700 }), boxed)?.clip).toMatchObject({ y: 380, height: 440 });
  });

  it('is at least 360 px tall, with a small element in the middle', () => {
    expect(layoutOf(at({ top: 500, bottom: 540 }), boxed)?.clip).toMatchObject({ y: 340, height: 360 });
  });

  it('is at most 700 px tall, from 120 px above a very tall element', () => {
    expect(layoutOf(at({ top: 500, bottom: 2500 }), boxed)?.clip).toMatchObject({ y: 380, height: 700 });
  });

  it('moves down to stay on the page when the element is at the top', () => {
    expect(layoutOf(at({ top: 0, bottom: 40 }), boxed)?.clip).toMatchObject({ y: 0, height: 360 });
  });

  it('moves up to stay on the page when the element is at the bottom', () => {
    expect(layoutOf(at({ top: 2960, bottom: 3000 }), boxed)?.clip).toMatchObject({ y: 2640, height: 360 });
  });

  it('is no taller than a short page', () => {
    expect(layoutOf(at({ top: 10, bottom: 50, docHeight: 200 }), boxed)?.clip).toMatchObject({ y: 0, height: 200 });
  });
});

describe('layoutOf: the marks', () => {
  it('draws the box 4 px outside the element', () => {
    expect(layoutOf(PHONE, boxed)?.box).toEqual({ x: 16, y: 296, width: 604, height: 58 });
  });

  it('keeps the box on the page when the element reaches its edges', () => {
    expect(layoutOf(at({ left: 0, top: 0, right: 620, bottom: 50 }), boxed)?.box).toEqual({ x: 0, y: 0, width: 620, height: 54 });
  });

  it('puts the line on the right edge of the screen, over the whole height of the picture', () => {
    const layout = layoutOf(PHONE, { box: true, edge: 375 });
    expect(layout?.line).toEqual({ x: 373, y: layout?.clip.y, width: 4, height: layout?.clip.height });
  });

  it('draws no line when none was asked for', () => {
    expect(layoutOf(PHONE, boxed)?.line).toBeUndefined();
  });

  it('with no element to name shows the top of the page at its whole width, with only the line', () => {
    const layout = layoutOf(at({ docWidth: 900, docHeight: 3000 }), { box: false, edge: 375 });
    expect(layout).toEqual({ clip: { x: 0, y: 0, width: 900, height: 700 }, line: { x: 373, y: 0, width: 4, height: 700 } });
  });

  it.each([
    ['has no width', { left: 40, right: 40 }],
    ['has no height', { top: 40, bottom: 40 }],
    ['is left of the page', { left: -9999, right: -9000 }],
    ['is above the page', { top: -500, bottom: -10 }],
    ['is right of the page', { left: 700, right: 800 }],
    ['is below the page', { top: 3100, bottom: 3200 }],
  ])('gives no picture for an element that %s', (_name, over) => {
    expect(layoutOf(at(over), boxed)).toBeNull();
  });

  const size = fc.integer({ min: 1, max: 20_000 });
  const start = fc.integer({ min: 0, max: 19_999 });
  it.prop([start, start, size, size, fc.integer({ min: 320, max: 1920 })])(
    'never reaches outside the page, with the picture, the box or the line',
    (left, top, width, height, screen) => {
      const docWidth = Math.max(screen, left + width);
      const docHeight = Math.max(800, top + height);
      const layout = layoutOf({ left, top, right: left + width, bottom: top + height, docWidth, docHeight, screenWidth: screen }, { box: true, edge: screen });
      for (const rect of [layout!.clip, layout!.box!, layout!.line!]) {
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(docWidth);
        expect(rect.y + rect.height).toBeLessThanOrEqual(docHeight);
      }
      // the element's top left corner is always in the picture: a box nobody can see is no picture
      expect(left).toBeLessThan(layout!.clip.width);
      expect(top).toBeGreaterThanOrEqual(layout!.clip.y);
      expect(top).toBeLessThan(layout!.clip.y + layout!.clip.height);
    },
  );
});
