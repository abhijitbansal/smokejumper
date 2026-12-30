/**
 * Which pages have something to protect. The function runs in the page; made-up elements stand for the document's here,
 * and security.browser.test.ts has real ones. The elements have no methods of their own: a control named `getAttribute`
 * takes the place of a form's, so the read calls them from `Element.prototype`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hasSomethingToProtect, isDomRead, readSecurityDom } from '../src/security-dom';

interface Fake {
  tag: string;
  localName: string;
  type: string | undefined;
  attributes: Record<string, string>;
  inSearch: boolean;
  form: Fake | null;
  fields: Fake[];
  postButton: boolean;
  shadowRoot: unknown;
  textContent: string;
}

interface Extra {
  inSearch?: boolean;
  postButton?: boolean;
  shadow?: unknown;
  text?: string;
}

const TYPES: Record<string, string> = { textarea: 'textarea', select: 'select-one' };

function el(tag: string, attributes: Record<string, string> = {}, extra: Extra = {}): Fake {
  const type = tag === 'input' ? (attributes['type'] ?? 'text') : TYPES[tag];
  return { tag, localName: tag, type, attributes, inSearch: extra.inSearch === true, form: null, fields: [], postButton: extra.postButton === true, shadowRoot: extra.shadow ?? null, textContent: extra.text ?? '' };
}

const email = (): Fake => el('input', { type: 'email' });
const button = (text: string, attributes: Record<string, string> = {}): Fake => el('button', attributes, { text });

/** A form and the fields it holds. */
function form(attributes: Record<string, string>, ...fields: Fake[]): Fake {
  const made = el('form', attributes);
  made.fields = fields;
  for (const field of fields) field.form = made;
  return made;
}

const isField = (e: Fake): boolean => ['input', 'textarea', 'select'].includes(e.tag) || 'contenteditable' in e.attributes;

const isButton = (e: Fake): boolean => e.tag === 'button' || (e.tag === 'input' && ['submit', 'button', 'image'].includes(e.type ?? ''));

const found = (elements: Fake[], selector: string): Fake[] => {
  if (selector.startsWith('button')) return elements.filter(isButton);
  return selector === '[formaction]' ? elements.filter((e) => 'formaction' in e.attributes) : selector === 'form' ? elements.filter((e) => e.tag === 'form') : selector === '*' ? elements : elements.filter(isField);
};

/** The document: the elements and the fields their forms hold. */
const rootOf = (...elements: Fake[]) => {
  const all = elements.flatMap((e) => [e, ...e.fields]);
  return { querySelectorAll: (selector: string) => found(all, selector) } as unknown as Document;
};

// a class: the test runner asks `instanceof Element` of what it prints
class FakeElement {
  getAttribute(this: Fake, name: string) {
    return this.attributes[name] ?? null;
  }
  hasAttribute(this: Fake, name: string) {
    return name in this.attributes;
  }
  closest(this: Fake, selector: string) {
    if (selector === 'form') return this.form;
    return this.inSearch ? {} : null;
  }
  querySelector(this: Fake) {
    return this.postButton ? {} : null;
  }
  querySelectorAll(this: Fake, selector: string) {
    return found(this.fields, selector);
  }
}

beforeAll(() => void vi.stubGlobal('Element', FakeElement));
beforeAll(() => void vi.stubGlobal('document', { baseURI: 'https://cdn.test/shop/' }));
beforeAll(() => void vi.stubGlobal('location', { origin: 'https://app.test' }));
afterAll(() => void vi.unstubAllGlobals());

describe('hasSomethingToProtect', () => {
  it.each<[string, Fake]>([
    ['a password field', el('input', { type: 'password' })],
    ['a password field inside a search', el('input', { type: 'password' }, { inSearch: true })],
    ['a password field that says it can be edited in place', el('input', { type: 'password', contenteditable: '' })],
    ['a telephone field', el('input', { type: 'tel' })],
    ['a telephone field named q', el('input', { type: 'tel', name: 'q' })],
    ['a file field', el('input', { type: 'file' })],
    ['a file field whose label speaks of search', el('input', { type: 'file', 'aria-label': 'Search by picture' })],
    ['a one-time code, by its name', el('input', { type: 'number', name: 'otp' })],
    ['a date of birth, by its name', el('input', { type: 'date', name: 'dob' })],
    ['a name, by its label', el('input', { 'aria-label': 'Your name' })],
    ['a last name, by its id in camel case', el('input', { id: 'billingLastName' })],
    ['a field named s that its id calls a surname', el('input', { name: 's', id: 'surname' })],
    ['a street address, by what it asks the browser to fill in', el('input', { autocomplete: 'shipping street-address' })],
    ['a card number, by what it asks the browser to fill in', el('input', { autocomplete: 'cc-number' })],
    ['a card number, by its placeholder', el('input', { placeholder: 'Card number' })],
    ['an email field that is the user name of a sign-in', el('input', { type: 'email', autocomplete: 'username' })],
    ['an email field beside a message, with no form, as a script builds one', el('div', {}, { shadow: rootOf(el('input', { type: 'email' }), el('textarea', { name: 'message' })) })],
    ['an email field beside a message in a form that asks with GET', form({}, el('input', { type: 'email' }), el('textarea', { name: 'message' }))],
    ['a list to pick from in a form that posts', form({ method: 'post' }, el('select', { name: 'country' }))],
    ['a text that can be edited in place, in a form that posts', form({ method: 'post' }, el('div', { contenteditable: '' }))],
    ['a message in a form that posts', form({ method: 'post' }, el('textarea', { name: 'message' }))],
    ['a form that posts and holds only a button', el('form', { method: 'post', action: 'https://app.test/logout' })],
    ['a button that sends hidden fields to the address of the page', form({ method: 'post' }, el('input', { type: 'hidden', name: 'id' }))],
    ['a button that sends hidden fields to its own site by its whole address', form({ method: 'post', action: 'https://app.test/cart' }, el('input', { type: 'hidden', name: 'id' }))],
    ['a button that sends hidden fields to another host of its own site', form({ method: 'post', action: 'https://cart.app.test/add' }, el('input', { type: 'hidden', name: 'id' }))],
    ['the first step of a sign-in by email, by its address', form({ method: 'post', action: '/login' }, email())],
    ['the same, by an address that joins the word with an underline', form({ method: 'post', action: '/user_login' }, email())],
    ['the same, by the address of its button', form({ method: 'post', action: '/go' }, email(), button('Next', { formaction: '/signin' }))],
    ['the same, by what its button says', form({ method: 'post' }, email(), button(' Continue '))],
    ['the same, by the words of a submit input', form({ method: 'post', action: '/session' }, email(), el('input', { type: 'submit', value: 'Sign in' }))],
    ['the same, by the label of a button with a picture alone', form({ method: 'post' }, email(), button('', { 'aria-label': 'Log in' }))],
    ['a message sent to another site', form({ method: 'post', action: 'https://forms.test/send' }, el('textarea', { name: 'message' }))],
    ['a choice sent to another site', form({ method: 'post', action: 'https://forms.test/send' }, el('input', { type: 'radio', name: 'plan' }))],
    ['a button that runs a script of the page', form({ method: 'post', action: 'javascript:save()' }, el('input', { type: 'hidden', name: 'id' }))],
    ['a button that posts to an address that cannot be read', form({ method: 'post', action: 'https://' }, el('input', { type: 'hidden', name: 'id' }))],
    ['a button with an address of its own beside a form to another site', form({ method: 'post', action: 'https://sandbox.test/open' }, el('button', { formaction: '/order' }))],
    ['a form that posts by its button', el('form', { action: 'https://app.test/order' }, { postButton: true })],
    ['a form that posts to research grants', el('form', { method: 'post', action: 'https://app.test/research-grants/apply' })],
    ['a form that posts a field whose id speaks of research in camel case', form({ method: 'post' }, el('input', { id: 'marketResearch' }))],
    ['a form that posts a field whose name speaks of research with a capital', form({ method: 'post' }, el('input', { name: 'Research' }))],
    ['a form that posts a field whose id has search inside a word', form({ method: 'post' }, el('input', { id: 'research-title' }))],
    ['a form that posts and holds a search field beside another', form({ method: 'post' }, el('input', { type: 'search' }), el('input', { name: 'note' }))],
    ['a form that goes to a search and also takes a message', form({ method: 'post', action: '/search' }, el('input', { name: 'term' }), el('textarea', { name: 'message' }))],
    ['a field in an open shadow root', el('div', {}, { shadow: rootOf(el('input', { type: 'password' })) })],
  ])('finds %s', (_name, element) => {
    expect(hasSomethingToProtect(rootOf(element))).toBe(true);
  });

  it.each<[string, Fake]>([
    ['no field and no form', el('a')],
    ['a form that asks with GET', el('form', { action: '/find' })],
    ['a newsletter field alone', el('input', { type: 'email', name: 'email' })],
    ['a newsletter form that posts one email address', form({ method: 'post', action: '/subscribe' }, el('input', { type: 'email' }))],
    ['a newsletter whose text says to continue reading and to log in', Object.assign(form({ method: 'post', action: '/subscribe' }, email(), button('Subscribe')), { textContent: 'Continue reading by email. Already a subscriber? Log in Subscribe' })],
    ['a newsletter that posts to an address with "continue" in it', form({ method: 'post', action: '/continue-reading' }, email(), button('Subscribe'))],
    ['a newsletter whose button says something that only holds the letters of "log in"', form({ method: 'post', action: '/subscribe' }, email(), button('Get our blog in your inbox'))],
    ['a newsletter form that names a text field email', form({ method: 'post' }, el('input', { name: 'EMAIL' }))],
    ['a newsletter field beside a site search', el('div', {}, { shadow: rootOf(el('input', { type: 'email' }), el('input', { type: 'search' })) })],
    ['a text field that no form holds', el('input')],
    ['a message field that no form holds', el('textarea', { name: 'message' })],
    ['a date and time field', el('input', { type: 'datetime-local' })],
    ['an address field of a site', el('input', { type: 'url' })],
    ['the name of a project', el('input', { name: 'project_name' })],
    ['a text field beside a list in a form that asks with GET', form({}, el('select', { name: 'country' }), el('input', { name: 'note' }))],
    ['a search field', el('input', { type: 'search' })],
    ['a search for a name', el('input', { type: 'search', name: 'name' })],
    ['a search by address', el('input', { placeholder: 'Search by address' })],
    ['a field named q', el('input', { name: 'q' })],
    ['a field named s with nothing else to name it', el('input', { name: 's' })],
    ['a field named s whose id says the same', el('input', { name: 's', id: 's' })],
    ['a field inside a search', el('input', {}, { inSearch: true })],
    ['a field of a form that goes to a search', form({ action: '/search' }, el('input', { name: 'term' }))],
    ['a field whose placeholder speaks of search', el('input', { placeholder: 'Search the docs' })],
    ['a field whose name joins search to another word', el('input', { name: 'site_search' })],
    ['a form that posts a search', el('form', { method: 'post', action: '/search' })],
    ['a form that posts and holds only searches', form({ method: 'post' }, el('input', { type: 'search' }), el('select', { name: 'in', 'aria-label': 'Search in' }))],
    ['a list to pick from that no form holds, as a theme switcher is', el('select', { 'aria-label': 'Select theme' })],
    ['a list in a form that asks with GET', form({ action: '/find' }, el('select', { name: 'lang' }))],
    ['a text that can be edited in place with no form, as a code sample is', el('div', { contenteditable: '' })],
    ['a field whose id joins search in camel case', el('input', { id: 'searchInput' })],
    ['a field whose id ends in Search after a word', el('input', { id: 'storeSearch' })],
    ['a search box by its role', el('input', { role: 'searchbox' })],
    ['a field named searchterm', el('input', { name: 'searchterm' })],
    ['a field with the id docsearch', el('input', { id: 'docsearch' })],
    ['a checkbox', el('input', { type: 'checkbox' })],
    ['a slider and a colour', el('input', { type: 'range' })],
    ['a button that opens an example in the sandbox of another site', form({ method: 'POST', action: 'https://sandbox.test/open' }, el('input', { type: 'hidden', name: 'files' }))],
    ['a button that posts to another site and nothing else', el('form', { method: 'post', action: '//sandbox.test/open' })],
    ['a hidden field and a submit button', el('input', { type: 'hidden' })],
  ])('does not take %s for something to protect', (_name, element) => {
    expect(hasSomethingToProtect(rootOf(element))).toBe(false);
  });
});

// an element can take the place of a method of its document by its name, so the read calls them from the prototype
class FakeDocument {
  querySelector(this: FakeDocument) {
    return null;
  }
  querySelectorAll(this: { asked: (selector: string) => unknown[] }, selector: string) {
    return this.asked(selector);
  }
}

beforeAll(() => void vi.stubGlobal('Document', FakeDocument));

/** A document with nothing in it, or one whose elements cannot be asked for, as `hasSomethingToProtect` asks. */
function page(fails: boolean) {
  const element = { outerHTML: '<html></html>', querySelectorAll: () => [] };
  return Object.assign(new FakeDocument(), {
    baseURI: 'https://app.test/',
    documentElement: element,
    implementation: { createHTMLDocument: () => ({ importNode: () => element }) },
    asked: (selector: string) => {
      if (fails && selector === '*') throw new TypeError('the elements cannot be asked for');
      return [];
    },
  });
}

describe('readSecurityDom', () => {
  it.each([
    [false, false],
    [true, null],
  ])('when the read of what to protect fails: %s, says %s of it and keeps the rest', (fails, protects) => {
    vi.stubGlobal('document', page(fails));
    const read = readSecurityDom({ maxChars: 1000, maxUrls: 10, maxUrlChars: 100 });
    expect(read).toMatchObject({ protects, html: '<html></html>', truncated: false, subresources: [] });
    expect(isDomRead(read, 1000)).toBe(true);
  });

  it('refuses a read whose answer about that is no answer', () => {
    vi.stubGlobal('document', page(false));
    const read = readSecurityDom({ maxChars: 1000, maxUrls: 10, maxUrlChars: 100 });
    expect(isDomRead({ ...read, protects: 'no' }, 1000)).toBe(false);
  });
});
