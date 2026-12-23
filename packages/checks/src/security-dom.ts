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
  /** The page takes something that is worth protecting (`hasSomethingToProtect`). */
  protects: boolean;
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
    [read.truncated, read.metaCsp, read.metaUpgrades, read.metaReferrer, read.protects].every((flag) => typeof flag === 'boolean') &&
    isTextList(read.subresources) &&
    isTextList(read.formActions)
  );
}

// The functions from here on run in the page (evalInPage sends them as source, D71): each refers to nothing but the page's
// globals and the others, so it takes what it reads as a parameter.

function attributeValues(selector: string, attribute: string): string[] {
  return Array.from(document.querySelectorAll(selector), (el) => el.getAttribute(attribute) ?? '');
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

/** A search, by what it says of itself or by what holds it: it asks the visitor nothing that is worth protecting. */
function isSearch(el: Element): boolean {
  if (el.closest('search, [role="search" i]') !== null) return true;
  const said = ['type', 'role', 'name', 'id', 'placeholder', 'aria-label', 'action'].map((name) => el.getAttribute(name) ?? '').join(' ');
  return /search/i.test(said) || /^(?:q|s|query)$/i.test(el.getAttribute('name') ?? '');
}

/** A password field, or a field that takes a text or a file and is no search. */
function takesInput(el: Element): boolean {
  const { type } = el as HTMLInputElement;
  if (type === 'password') return true;
  const form = el.closest('form');
  return ['text', 'email', 'tel', 'textarea', 'file'].includes(type) && !isSearch(el) && !(form !== null && isSearch(form));
}

/** A form that posts and is no search: it changes something on the server. */
function postsMore(form: Element): boolean {
  const posts = form.getAttribute('method')?.toLowerCase() === 'post' || form.querySelector('[formmethod="post" i]') !== null;
  return posts && !isSearch(form) && form.querySelector('input[type="search" i]') === null;
}

/**
 * Whether the page takes something from its visitor that is worth protecting. Fields count with no form too, as a script
 * builds one, and so do those of an open shadow root.
 */
export function hasSomethingToProtect(root: Document | ShadowRoot): boolean {
  if (Array.from(root.querySelectorAll('form')).some((form) => postsMore(form))) return true;
  if (Array.from(root.querySelectorAll('input, textarea')).some((field) => takesInput(field))) return true;
  return Array.from(root.querySelectorAll('*')).some((el) => !!el.shadowRoot && hasSomethingToProtect(el.shadowRoot));
}

/** What the page holds that the `security` check reads: its HTML,its policy and referrer meta tags, and the http URLs it loads and posts to. */
export function readSecurityDom(arg: { maxChars: number; maxUrls: number; maxUrlChars: number }): SecurityDomRead {
  const { html, ignoredText } = htmlLessIgnored();
  const policies = attributeValues('head meta[http-equiv="content-security-policy" i][content]', 'content');
  const urls = (values: string[]): string[] => httpUrls(values, arg.maxUrls, arg.maxUrlChars);

  return {
    html: html.slice(0, arg.maxChars),
    truncated: html.length > arg.maxChars,
    ignoredText: ignoredText.slice(0, arg.maxChars),
    // a browser honours a CSP `meta` in the head only
    metaCsp: policies.some((policy) => policy !== ''),
    metaUpgrades: policies.some((policy) => policy.split(';').some((part) => part.trim().toLowerCase() === 'upgrade-insecure-requests')),
    metaReferrer: document.querySelector('meta[name="referrer" i][content]:not([content=""])') !== null,
    subresources: urls([
      ...attributeValues('script[src], img[src], iframe[src], audio[src], video[src], source[src], embed[src], track[src], input[type="image" i][src]', 'src'),
      ...attributeValues('video[poster]', 'poster'),
      ...attributeValues('link[rel~="stylesheet" i][href]', 'href'),
      ...attributeValues('object[data]', 'data'),
      ...srcsetHttpUrls(),
    ]),
    formActions: urls([...attributeValues('form[action]', 'action'), ...attributeValues('button[formaction], input[formaction]', 'formaction')]),
    protects: hasSomethingToProtect(document),
  };
}

/** What `readSecurityDom` calls, in the page, by name. */
export const SECURITY_DOM_HELPERS = [attributeValues, htmlLessIgnored, srcsetHttpUrls, httpUrls, isSearch, takesInput, postsMore, hasSomethingToProtect];
