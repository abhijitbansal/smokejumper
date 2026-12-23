/**
 * Which pages have something to protect. The function runs in the page; made-up elements stand for the document's here,
 * and security.browser.test.ts of the CLI has real pages.
 */
import { describe, expect, it } from 'vitest';
import { hasSomethingToProtect } from '../src/security-dom';

interface Extra {
  inSearch?: boolean;
  searchField?: boolean;
  postButton?: boolean;
  shadow?: unknown;
  form?: unknown;
}

function el(tag: string, attributes: Record<string, string> = {}, extra: Extra = {}) {
  return {
    tag,
    type: tag === 'textarea' ? 'textarea' : (attributes['type'] ?? 'text'),
    getAttribute: (name: string) => attributes[name] ?? null,
    closest: (selector: string) => (selector === 'form' ? (extra.form ?? null) : extra.inSearch ? {} : null),
    querySelector: (selector: string) => (selector.includes('formmethod') ? extra.postButton : extra.searchField) || null,
    shadowRoot: extra.shadow ?? null,
  };
}

const rootOf = (...elements: Array<ReturnType<typeof el>>) =>
  ({
    querySelectorAll: (selector: string) =>
      selector === 'form' ? elements.filter((e) => e.tag === 'form') : selector === 'input, textarea' ? elements.filter((e) => e.tag === 'input' || e.tag === 'textarea') : elements,
  }) as unknown as Document;

describe('hasSomethingToProtect', () => {
  it.each<[string, ReturnType<typeof el>]>([
    ['a password field', el('input', { type: 'password' })],
    ['a password field inside a search', el('input', { type: 'password' }, { inSearch: true })],
    ['a text field that no form holds, as a script builds a form', el('input')],
    ['an email field', el('input', { type: 'email', name: 'email' })],
    ['a telephone field', el('input', { type: 'tel' })],
    ['a textarea', el('textarea', { name: 'message' })],
    ['a file field', el('input', { type: 'file' })],
    ['a form that posts and holds only a button', el('form', { method: 'post', action: '/logout' })],
    ['a form that posts by its button', el('form', { action: '/order' }, { postButton: true })],
    ['a field in an open shadow root', el('div', {}, { shadow: rootOf(el('input', { type: 'password' })) })],
  ])('finds %s', (_name, element) => {
    expect(hasSomethingToProtect(rootOf(element))).toBe(true);
  });

  it.each<[string, ReturnType<typeof el>]>([
    ['no field and no form', el('a')],
    ['a form that asks with GET', el('form', { action: '/find' })],
    ['a search field', el('input', { type: 'search' })],
    ['a field named q', el('input', { name: 'q' })],
    ['a field inside a search', el('input', {}, { inSearch: true })],
    ['a field of a form that goes to a search', el('input', { name: 'term' }, { form: el('form', { action: '/search' }) })],
    ['a field whose placeholder speaks of search', el('input', { placeholder: 'Search the docs' })],
    ['a form that posts a search', el('form', { method: 'post', action: '/search' })],
    ['a form that posts and holds a search field', el('form', { method: 'post' }, { searchField: true })],
    ['a checkbox', el('input', { type: 'checkbox' })],
    ['a hidden field and a submit button', el('input', { type: 'hidden' })],
  ])('does not take %s for something to protect', (_name, element) => {
    expect(hasSomethingToProtect(rootOf(element))).toBe(false);
  });
});
