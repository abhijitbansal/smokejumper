/** What the `security` check reads from the loaded page. The result is plain data; the scan runs in Node (D286). */

export interface SecurityDomRead {
  /** The document as HTML with every `code` and `pre` marked `data-smokejumper-ignore` removed, cut at `maxChars`. */
  html: string;
  truncated: boolean;
  /** The text of the removed blocks, joined with newlines and cut at `maxChars`. */
  ignoredText: string;
  metaCsp: boolean;
  /** A CSP `meta` of the head holds `upgrade-insecure-requests`. */
  metaUpgrades: boolean;
  metaReferrer: boolean;
  /** The `http:` URLs of what the page loads, each once, at most 500. */
  subresources: string[];
  /** The `http:` URLs a form of the page posts to, each once, at most 500. */
  formActions: string[];
  /** The page takes something that is worth protecting (`hasSomethingToProtect`); null when that could not be read. */
  protects: boolean | null;
}

/** The most URLs of one list that the read returns. */
export const MAX_DOM_URLS = 500;
/** The most characters of one of those URLs. A longer one is left out in the page, and a read that holds one is refused. */
export const MAX_DOM_URL_CHARS = 8192;

const isTextList = (value: unknown): boolean =>
  Array.isArray(value) && value.length <= MAX_DOM_URLS && value.every((item) => typeof item === 'string' && item.length <= MAX_DOM_URL_CHARS);

/**
 * The read runs in the page's own world, so a page can change what comes back, `slice` included: nothing is used
 * unchecked, and `maxChars` is the length each text was to be cut to.
 */
export function isDomRead(value: unknown, maxChars: number): value is SecurityDomRead {
  if (typeof value !== 'object' || value === null) return false;
  const read = value as Record<keyof SecurityDomRead, unknown>;
  return (
    [read.html, read.ignoredText].every((text) => typeof text === 'string' && text.length <= maxChars) &&
    [read.truncated, read.metaCsp, read.metaUpgrades, read.metaReferrer].every((flag) => typeof flag === 'boolean') &&
    (read.protects === null || typeof read.protects === 'boolean') &&
    isTextList(read.subresources) &&
    isTextList(read.formActions)
  );
}

// The functions from here on run in the page (evalInPage sends them as source, D71): each refers to nothing but the page's
// globals and the others, so it takes what it reads as a parameter.

// A form control takes the place of a method of its form by its name ("getAttribute", "closest"), and an element with a
// `name` that of a method of the document, so both are called from the prototype.
function attributeOf(el: Element, name: string): string {
  return Element.prototype.getAttribute.call(el, name) ?? '';
}

/** A shadow root keeps its own methods whatever it holds. */
function allOf(root: Document | ShadowRoot, selector: string): Element[] {
  return Array.from(root instanceof Document ? (Document.prototype.querySelectorAll.call(root, selector) as NodeListOf<Element>) : root.querySelectorAll(selector));
}

function attributeValues(selector: string, attribute: string): string[] {
  return allOf(document, selector).map((el) => attributeOf(el, attribute));
}

/** The document as HTML without the marked `code` and `pre` blocks, and the text of those blocks. */
function htmlLessIgnored(): { html: string; ignoredText: string } {
  // an inert document: a copied `img` or `script` in it fetches and runs nothing
  const copy = document.implementation.createHTMLDocument('').importNode(document.documentElement, true);
  const marked = Array.from(copy.querySelectorAll('code[data-smokejumper-ignore], pre[data-smokejumper-ignore]'));
  const ignoredText = marked.map((el) => el.textContent ?? '').join('\n');
  for (const el of marked) el.remove();
  return { html: copy.outerHTML, ignoredText };
}

/** A candidate list: the URLs of every `srcset` that name http themselves, less the comma that ends one. */
function srcsetHttpUrls(): string[] {
  return attributeValues('img[srcset], source[srcset]', 'srcset').flatMap((srcset) =>
    Array.from(srcset.match(/http:\/\/\S+/gi) ?? [], (url) => {
      let end = url.length;
      while (url[end - 1] === ',') end -= 1;
      return url.slice(0, end);
    }),
  );
}

// only an http URL can be mixed content, so nothing else (a `data:` image of megabytes) is sent back
function httpUrls(values: string[], maxUrls: number, maxUrlChars: number): string[] {
  const urls = new Set<string>();
  for (const value of values) {
    if (urls.size >= maxUrls) break;
    try {
      const url = new URL(value, document.baseURI);
      // a URL past the limit is left out: this page would otherwise have its whole read refused
      if (url.protocol === 'http:' && url.href.length <= maxUrlChars) urls.add(url.href);
    } catch {
      // not a URL: the browser loads nothing for it
    }
  }
  return Array.from(urls);
}

/** A search, by what it says of itself or by what holds it. */
function saysSearch(el: Element): boolean {
  if (Element.prototype.closest.call(el, 'search, [role="search" i]') !== null) return true;
  const [name = '', id = '', placeholder = '', label = '', ...rest] = ['name', 'id', 'placeholder', 'aria-label', 'type', 'role', 'action'].map((attribute) => attributeOf(el, attribute));
  // "search" wherever it stands (`searchbox`, `docsearch`), but not in "research"; a capital starts a word (`storeSearch`)
  if (/(?<!re)search/i.test([name, id, placeholder, label, ...rest].join(' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2'))) return true;
  // `s` is the search of many sites and short for much else: it counts when nothing else names the field
  if (/^s$/i.test(name)) return /^s?$/i.test(id) && placeholder === '' && label === '';
  return /^(?:q|query)$/i.test(name);
}

/** What holds a value the visitor writes or picks. A checkbox, a button, a slider or a hidden field holds none. */
function fieldsAmong(found: ArrayLike<Element>): Element[] {
  const none = ['hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'color', 'range'];
  return Array.from(found).filter((el) => !none.includes((el as HTMLInputElement).type));
}

function fieldSelector(): string {
  return 'input, textarea, select, [contenteditable]:not([contenteditable="false" i])';
}

/** A password, an email address, a telephone number or a file is worth protecting wherever it is asked, in a search too. */
function isPrivate(field: Element): boolean {
  return ['password', 'email', 'tel', 'file'].includes((field as HTMLInputElement).type);
}

/** A form is a search when all it asks is one: each of its fields says so, or it says so of its only one. */
function isSearchForm(form: Element): boolean {
  const fields = fieldsAmong(Element.prototype.querySelectorAll.call(form, fieldSelector()));
  if (fields.length === 0) return saysSearch(form);
  if (fields.some(isPrivate)) return false;
  return fields.every(saysSearch) || (fields.length === 1 && saysSearch(form));
}

/** A field that takes something private, or that takes something and is no search. */
function takesInput(field: Element): boolean {
  if (isPrivate(field)) return true;
  if (saysSearch(field)) return false;
  const form = Element.prototype.closest.call(field, 'form');
  return form === null || !isSearchForm(form);
}

/** A form that posts and is no search: it changes something on the server. */
function postsMore(form: Element): boolean {
  const posts = attributeOf(form, 'method').toLowerCase() === 'post' || Element.prototype.querySelector.call(form, '[formmethod="post" i]') !== null;
  return posts && !isSearchForm(form);
}

/**
 * A list to pick from and a text that can be edited in place are also a theme switcher and a code sample: they count in a
 * form that posts (`postsMore`), or beside a field that counts, and never alone.
 */
function isTypedInto(field: Element): boolean {
  return (field as HTMLSelectElement).type?.startsWith('select') !== true && !Element.prototype.hasAttribute.call(field, 'contenteditable');
}

/**
 * Whether the page takes something from its visitor that is worth protecting. Fields count with no form too, as a script
 * builds one, and so do those of an open shadow root.
 */
export function hasSomethingToProtect(root: Document | ShadowRoot): boolean {
  if (allOf(root, 'form').some(postsMore)) return true;
  if (fieldsAmong(allOf(root, fieldSelector())).filter(isTypedInto).some(takesInput)) return true;
  return allOf(root, '*').some((el) => !!el.shadowRoot && hasSomethingToProtect(el.shadowRoot));
}

/** What the page holds that the `security` check reads: its HTML,its policy and referrer meta tags, and the http URLs it loads and posts to. */
export function readSecurityDom(arg: { maxChars: number; maxUrls: number; maxUrlChars: number }): SecurityDomRead {
  const { html, ignoredText } = htmlLessIgnored();
  const policies = attributeValues('head meta[http-equiv="content-security-policy" i][content]', 'content');
  const urls = (values: string[]): string[] => httpUrls(values, arg.maxUrls, arg.maxUrlChars);

  // a page that breaks this one read says nothing of what it takes from a visitor, and loses nothing else
  let protects: boolean | null = null;
  try {
    protects = hasSomethingToProtect(document);
  } catch {
    // cannot tell
  }

  return {
    html: html.slice(0, arg.maxChars),
    truncated: html.length > arg.maxChars,
    ignoredText: ignoredText.slice(0, arg.maxChars),
    // a browser honours a CSP `meta` in the head only
    metaCsp: policies.some((policy) => policy !== ''),
    metaUpgrades: policies.some((policy) => policy.split(';').some((part) => part.trim().toLowerCase() === 'upgrade-insecure-requests')),
    metaReferrer: allOf(document, 'meta[name="referrer" i][content]:not([content=""])').length > 0,
    subresources: urls([
      ...attributeValues('script[src], img[src], iframe[src], audio[src], video[src], source[src], embed[src], track[src], input[type="image" i][src]', 'src'),
      ...attributeValues('video[poster]', 'poster'),
      ...attributeValues('link[rel~="stylesheet" i][href]', 'href'),
      ...attributeValues('object[data]', 'data'),
      ...srcsetHttpUrls(),
    ]),
    formActions: urls([...attributeValues('form[action]', 'action'), ...attributeValues('button[formaction], input[formaction]', 'formaction')]),
    protects,
  };
}

/** What `readSecurityDom` calls, in the page, by name. */
export const SECURITY_DOM_HELPERS = [attributeOf, allOf, attributeValues, htmlLessIgnored, srcsetHttpUrls, httpUrls, saysSearch, fieldsAmong, fieldSelector, isPrivate, isSearchForm, takesInput, postsMore, isTypedInto, hasSomethingToProtect];
