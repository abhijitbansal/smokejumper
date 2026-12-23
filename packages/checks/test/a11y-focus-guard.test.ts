/** A focus guard is meant to be hidden and focusable at once, so `aria-hidden-focus` leaves it out. */
import { describe, expect, it } from 'vitest';
import { isFocusGuard } from '../src/a11y';

interface Shape {
  tag?: string;
  hidden?: string | null;
  tabIndex?: number;
  text?: string;
  children?: number;
  width?: number;
  height?: number;
}

/** The element facts that are read, as a browser gives them. */
function element({ tag = 'span', hidden = 'true', tabIndex = 0, text = '', children = 0, width = 0, height = 0 }: Shape): Element {
  return {
    localName: tag,
    getAttribute: (name: string) => (name === 'aria-hidden' ? hidden : null),
    tabIndex,
    textContent: text,
    children: { length: children },
    getBoundingClientRect: () => ({ width, height }),
  } as unknown as Element;
}

describe('isFocusGuard', () => {
  it.each<[string, Shape]>([
    ['an empty span of no size', {}],
    ['an empty div of 1 by 1 px', { tag: 'div', width: 1, height: 1 }],
    ['an empty button 1 px wide and flat', { tag: 'button', width: 1, height: 0 }],
  ])('is %s that is hidden from readers and takes the focus', (_name, shape) => {
    expect(isFocusGuard(element(shape))).toBe(true);
  });

  it.each<[string, Shape]>([
    ['is 2 px wide', { width: 2, height: 1 }],
    ['is 2 px high', { width: 1, height: 2 }],
    ['holds text', { text: 'Close' }],
    ['holds an element', { children: 1 }],
    ['is not hidden from readers', { hidden: null }],
    ['says aria-hidden="false"', { hidden: 'false' }],
    ['does not take the focus', { tabIndex: -1 }],
    ['is a form field', { tag: 'input' }],
    ['is a select', { tag: 'select' }],
    ['is a text area', { tag: 'textarea' }],
    ['is a link', { tag: 'a' }],
    ['is a frame', { tag: 'iframe' }],
  ])('is not one that %s', (_name, shape) => {
    expect(isFocusGuard(element(shape))).toBe(false);
  });

  it('is not an element that no selector reaches', () => {
    expect(isFocusGuard(null)).toBe(false);
  });
});
