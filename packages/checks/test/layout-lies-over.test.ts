/**
 * A box that lies behind a button does not cover it, although a hit test at a corner of a round button, or anywhere on one
 * that takes no clicks, finds the box. A made-up hit test stands for the browser's; layout.browser.test.ts has the pages.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liesOver } from '../src/layout-scan';

const RECT = { left: 100, top: 100, right: 300, bottom: 140, width: 200, height: 40 } as DOMRect;
const PAINTED = { opacity: '1', backgroundImage: 'none', backgroundColor: 'rgb(34, 34, 34)' };

interface Button {
  /** the corners of its shape are cut off: what lies behind is found there */
  round?: boolean;
  /** `pointer-events: none`: a hit test passes through it */
  clickless?: boolean;
  /** whether it is painted above the box */
  above: boolean;
  /** its `style` attribute, if it has one */
  style?: string | null;
  /** the hit test throws while the button is made to take clicks, as one a page has replaced can */
  breaks?: boolean;
}

/** `liesOver` for a button and a painted box that takes the whole of its rect. */
function cover({ round = false, clickless = false, above, style = null, breaks = false }: Button) {
  // the declarations of the attribute, as the CSSOM holds and writes them
  const declared = new Map<string, [string, string]>((style ?? '').split(';').flatMap((part) => {
    const [name, value] = part.split(':').map((side) => side.trim());
    return name && value ? [[name, [value.replace(' !important', ''), value.endsWith('!important') ? 'important' : '']]] : [];
  }));
  let present = style !== null;
  const attribute = (): string | null => (present ? [...declared].map(([name, [value, priority]]) => `${name}: ${value}${priority ? ' !important' : ''};`).join(' ') : null);
  const forced = () => declared.get('pointer-events')?.join(' ') === 'auto important';
  const box = { tagName: 'DIV', parentElement: null, contains: (other: unknown) => other === box };
  const button = {
    tagName: 'BUTTON',
    parentElement: null,
    contains: (other: unknown) => other === button,
    getAttribute: () => attribute(),
    hasAttribute: () => present,
    // a CSP without `'unsafe-inline'` refuses a write of the attribute, and says so in the console
    setAttribute: () => undefined,
    removeAttribute: () => {
      present = false;
      declared.clear();
    },
    style: {
      getPropertyValue: (name: string) => declared.get(name)?.[0] ?? '',
      getPropertyPriority: (name: string) => declared.get(name)?.[1] ?? '',
      setProperty: (name: string, value: string, priority: string) => {
        present = true;
        declared.set(name, [value, priority]);
      },
      removeProperty: (name: string) => void declared.delete(name),
    },
  };
  vi.stubGlobal('getComputedStyle', (e: unknown) => ({ ...PAINTED, pointerEvents: e === button && clickless && !forced() ? 'none' : 'auto' }));
  vi.stubGlobal('document', {
    elementFromPoint: (x: number, y: number) => {
      if (breaks && forced()) throw new Error('no hit test');
      const corner = x !== 200 || y !== 120;
      const hittable = !clickless || forced();
      return above && hittable && !(round && corner) ? button : box;
    },
  });
  const ask = () => liesOver(box as unknown as Element, RECT, button as unknown as Element);
  if (breaks) {
    expect(ask).toThrow('no hit test');
    return { lies: undefined, style: attribute() };
  }
  return { lies: ask(), style: attribute() };
}

afterEach(() => void vi.unstubAllGlobals());

describe('liesOver', () => {
  it.each<[string, Button]>([
    ['a round button painted above it', { above: true, round: true }],
    ['a button above it that takes no clicks', { above: true, clickless: true }],
    ['a square button painted above it', { above: true }],
  ])('says a box does not lie over %s', (_name, button) => {
    expect(cover(button).lies).toBe(false);
  });

  it.each<[string, Button]>([
    ['a button', { above: false }],
    ['a round button', { above: false, round: true }],
    ['a button that takes no clicks', { above: false, clickless: true }],
  ])('says a box lies over %s painted under it', (_name, button) => {
    expect(cover(button).lies).toBe(true);
  });

  it.each([null, '', 'color: red;', 'pointer-events: none;', 'color: red; pointer-events: none !important;'])('leaves the style attribute of a clickless button as it was: %j', (style) => {
    expect(cover({ above: true, clickless: true, style }).style).toBe(style);
    expect(cover({ above: false, clickless: true, style }).style).toBe(style);
  });

  it.each([null, 'color: red;', 'pointer-events: none;'])('puts the style back when the hit test throws: %j', (style) => {
    expect(cover({ above: true, clickless: true, style, breaks: true }).style).toBe(style);
  });
});
