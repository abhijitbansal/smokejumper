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

/** A password, a telephone number or a file is worth protecting wherever it is asked, in a search too. */
function isSecret(field: Element): boolean {
  return ['password', 'tel', 'file'].includes((field as HTMLInputElement).type);
}

/** What `autocomplete` asks the browser to fill in that is personal or payment data, the user name of a sign-in among it. */
function fillsPersonal(field: Element): boolean {
  return /(^|\s)(name|given-name|additional-name|family-name|username|current-password|new-password|one-time-code|street-address|address-line\d|address-level\d|postal-code|cc-[a-z-]+|bday(-[a-z]+)?|tel(-[a-z-]+)?)(\s|$)/i.test(attributeOf(field, 'autocomplete'));
}

/** What a field calls itself, each of its names as words apart: `billingLastName` and `billing_last_name` read alike. */
function namesOf(field: Element): string[] {
  return ['name', 'id', 'placeholder', 'aria-label'].map((attribute) =>
    attributeOf(field, attribute)
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim(),
  );
}

/** A field for personal or payment data by its own names. A bare "name" counts, "project name" does not. */
function namesPersonal(field: Element): boolean {
  return namesOf(field).some(
    (name) =>
      /\b(phone|telephone|mobile|address|street|zip|zipcode|postcode|postal|birth|birthday|birthdate|dob|cvc|cvv|iban|ssn|passport|otp|passcode|password|surname|firstname|lastname|fullname|username|login)\b/.test(name) ||
      /^((your|my|first|last|full|given|family|user|contact|billing|shipping|customer) ?)*name$/.test(name) ||
      /^(credit ?|debit ?)?card ?(number|num|no|holder|holder name|expiry)$/.test(name),
  );
}

/** An email address: alone it signs up for news, beside something else it is a part of an account or a message. */
function isEmail(field: Element): boolean {
  if ((field as HTMLInputElement).type === 'email' || /(^|\s)email(\s|$)/i.test(attributeOf(field, 'autocomplete'))) return true;
  return namesOf(field).some((name) => /\b(e ?mail)\b/.test(name));
}

/** A form is a search when all it asks is one: each of its fields says so, or it says so of its only one. */
function isSearchForm(form: Element): boolean {
  const fields = fieldsAmong(Element.prototype.querySelectorAll.call(form, fieldSelector()));
  if (fields.length === 0) return saysSearch(form);
  if (fields.some((field) => isSecret(field) || isEmail(field))) return false;
  return fields.every(saysSearch) || (fields.length === 1 && saysSearch(form));
}

/**
 * The registrable domain of an origin, near enough and with no list of public suffixes: the last two labels of the host, or
 * three under a two-letter country code with a second level. An address and a name of one label stand for themselves, so
 * the port decides nothing; the names and addresses of this machine are one, but not `*.localhost`, which apps use to
 * stand for other sites. Null for what is no URL. Under a shared host (`*.github.io`) two owners read as one, which only
 * keeps a finding.
 */
export function domainOf(origin: string): string | null {
  if (!URL.canParse(origin)) return null;
  const host = new URL(origin).hostname.replace(/\.$/, '');
  const labels = host.split('.');
  if (/^(?:localhost|0\.0\.0\.0|127(?:\.\d+){3}|\[::1\])$/.test(host)) return 'localhost';
  if (labels.length < 2 || /^\d+(?:\.\d+){3}$/.test(host)) return host;
  const [second = '', last = ''] = labels.slice(-2);
  // second-level names under a country code, below which the next label is the owner's: `example.co.uk`
  return labels.slice(last.length === 2 && /^(?:ac|co|com|edu|gob|gov|mil|ne|net|nom|or|org)$/.test(second) ? -3 : -2).join('.');
}

/**
 * A sign-up for news: an email address is all it asks, and not as the user name of a sign-in. The first step of a sign-in
 * by email says so by its address or its button.
 */
function isNewsletter(form: Element, fields: Element[]): boolean {
  // the buttons and the addresses only: a newsletter's own text may well say "continue reading" or "log in"
  const buttons = Array.from(Element.prototype.querySelectorAll.call(form, 'button, input[type="submit"], input[type="button"], input[type="image"]'));
  const words = buttons.map((button) => `${button.localName === 'input' ? attributeOf(button, 'value') : (button.textContent ?? '')} ${attributeOf(button, 'aria-label')}`).join(' ');
  const addresses = [attributeOf(form, 'action'), ...buttons.map((button) => attributeOf(button, 'formaction'))].join(' ');
  // not `\b`, which does not part `user_login`
  if (/(?<![a-z])(?:sign|log)[-_ ]?in(?![a-z])/i.test(`${words} ${addresses}`) || /\bcontinue\b/i.test(words)) return false;
  return fields.length === 1 && isEmail(fields[0] as Element) && !fillsPersonal(fields[0] as Element);
}

/**
 * A button that opens another site with data the page itself wrote, such as "Open in Sandbox": the visitor gives nothing, and
 * nothing changes on the server of this page.
 */
function onlyOpensAnotherSite(form: Element): boolean {
  const given = Array.from(Element.prototype.querySelectorAll.call(form, fieldSelector())).some((field) => !['hidden', 'submit', 'button', 'image'].includes((field as HTMLInputElement).type));
  // a button may have an address of its own
  if (given || Element.prototype.querySelectorAll.call(form, '[formaction]').length > 0) return false;
  try {
    const action = attributeOf(form, 'action').trim();
    const to = new URL(action, document.baseURI);
    // with no address a form goes to its own page, whatever `<base>` says
    // another host of the same site is the site's own server
    return action !== '' && /^https?:$/.test(to.protocol) && domainOf(to.origin) !== domainOf(location.origin);
  } catch {
    // an address that cannot be read says nothing of where it goes
    return false;
  }
}

/** A form that posts and is neither a search, a sign-up for news nor a button to another site: it changes something on the server. */
function postsMore(form: Element): boolean {
  const posts = attributeOf(form, 'method').toLowerCase() === 'post' || Element.prototype.querySelector.call(form, '[formmethod="post" i]') !== null;
  return posts && !isSearchForm(form) && !onlyOpensAnotherSite(form) && !isNewsletter(form, fieldsAmong(Element.prototype.querySelectorAll.call(form, fieldSelector())));
}

/**
 * A field for personal or payment data. An email address counts beside another field that is typed into and is no search:
 * of its form, or with no form among the fields that have none, as a script builds one.
 */
function isPersonal(field: Element, fields: Element[]): boolean {
  if (isSecret(field) || fillsPersonal(field)) return true;
  if (saysSearch(field)) return false;
  if (!isEmail(field)) return namesPersonal(field);
  const form = Element.prototype.closest.call(field, 'form');
  return fields.some((other) => other !== field && (other.localName === 'input' || other.localName === 'textarea') && !saysSearch(other) && Element.prototype.closest.call(other, 'form') === form);
}

/**
 * Whether the page takes something from its visitor that the response headers protect: a password, a field for personal or
 * payment data, or a form that sends. Fields count with no form too, as a script builds one, and so do those of an open
 * shadow root.
 */
export function hasSomethingToProtect(root: Document | ShadowRoot): boolean {
  if (allOf(root, 'form').some(postsMore)) return true;
  const fields = fieldsAmong(allOf(root, fieldSelector()));
  if (fields.some((field) => isPersonal(field, fields))) return true;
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
export const SECURITY_DOM_HELPERS = [attributeOf, allOf, attributeValues, htmlLessIgnored, srcsetHttpUrls, httpUrls, saysSearch, fieldsAmong, fieldSelector, isSecret, fillsPersonal, namesOf, namesPersonal, isEmail, isSearchForm, domainOf, isNewsletter, onlyOpensAnotherSite, postsMore, isPersonal, hasSomethingToProtect];
