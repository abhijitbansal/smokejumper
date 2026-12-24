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
  /** its attributes beside `aria-hidden`; a guard says `tabindex` */
  attributes?: Record<string, string>;
}

/** The element facts that are read, as a browser gives them. */
function element({ tag = 'span', hidden = 'true', tabIndex = 0, text = '', children = 0, width = 0, height = 0, attributes = { tabindex: '0' } }: Shape): Element {
  const all: Record<string, string> = hidden === null ? attributes : { ...attributes, 'aria-hidden': hidden };
  return {
    localName: tag,
    getAttribute: (name: string) => all[name] ?? null,
    hasAttribute: (name: string) => name in all,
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
    ['an empty button 1 px wide and flat that says its tabindex', { tag: 'button', width: 1, height: 0 }],
    ['an empty button of 1 px with no tabindex, as a button takes the focus by itself', { tag: 'button', width: 1, height: 0, attributes: {} }],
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
    ['is a span that says no tabindex of its own', { attributes: {} }],
    ['is a div that says no tabindex of its own', { tag: 'div', attributes: {} }],
    ['is a button of 1 px with a name', { tag: 'button', width: 1, height: 1, attributes: { 'aria-label': 'Close' } }],
    ['is an editable box that says its tabindex', { tag: 'div', attributes: { tabindex: '0', contenteditable: '' } }],
    ['is an area of a picture', { tag: 'area' }],
    ['is an embedded object', { tag: 'object' }],
    ['is a summary', { tag: 'summary' }],
    ['takes the focus with no tabindex of its own, as an editable box does', { attributes: { contenteditable: '' } }],
    ['is named by aria-label', { attributes: { tabindex: '0', 'aria-label': 'Close' } }],
    ['is named by another element', { attributes: { tabindex: '0', 'aria-labelledby': 'heading' } }],
    ['is named by its title', { attributes: { tabindex: '0', title: 'Close' } }],
  ])('is not one that %s', (_name, shape) => {
    expect(isFocusGuard(element(shape))).toBe(false);
  });

  it('is not an element that no selector reaches', () => {
    expect(isFocusGuard(null)).toBe(false);
  });
});
