/** What the `security` check reads from the loaded page. The result is plain data; the scan runs in Node (D286). */

export interface SecurityDomRead {
  /** The document as HTML with every `code` and `pre` marked `data-smokejumper-ignore` removed, cut at `maxChars`. */
  html: string;
  truncated: boolean;
  /** The text of the removed blocks, joined with newlines and cut at `maxChars`. */
  ignoredText: string;
  metaCsp: boolean;
  metaReferrer: boolean;
  /** Resolved URLs of script, img, stylesheet link, iframe, audio, video, source, object and embed. */
  subresources: string[];
  /** Resolved `action` of every form that has one. */
  formActions: string[];
}

const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every((item) => typeof item === 'string');

/** The read runs in the page's own world, so a page can change what comes back: nothing is used unchecked. */
export function isDomRead(value: unknown): value is SecurityDomRead {
  if (typeof value !== 'object' || value === null) return false;
  const read = value as Record<keyof SecurityDomRead, unknown>;
  return (
    [read.html, read.ignoredText].every((text) => typeof text === 'string') &&
    [read.truncated, read.metaCsp, read.metaReferrer].every((flag) => typeof flag === 'boolean') &&
    isTextList(read.subresources) &&
    isTextList(read.formActions)
  );
}

/** Runs in the page, so it refers to nothing outside itself. */
export function readSecurityDom(arg: { maxChars: number }): SecurityDomRead {
  // an inert document: a copied `img` or `script` in it fetches and runs nothing
  const copy = document.implementation.createHTMLDocument('').importNode(document.documentElement, true);
  const marked = Array.from(copy.querySelectorAll('code[data-smokejumper-ignore], pre[data-smokejumper-ignore]'));
  const ignoredText = marked.map((el) => el.textContent ?? '').join('\n');
  for (const el of marked) el.remove();
  const html = copy.outerHTML;

  const resolved = (selector: string, attribute: string): string[] =>
    Array.from(document.querySelectorAll(selector)).flatMap((el) => {
      try {
        return [new URL(el.getAttribute(attribute) ?? '', document.baseURI).href];
      } catch {
        return [];
      }
    });

  return {
    html: html.slice(0, arg.maxChars),
    truncated: html.length > arg.maxChars,
    ignoredText: ignoredText.slice(0, arg.maxChars),
    // a browser honours a CSP `meta` in the head only
    metaCsp: document.querySelector('head meta[http-equiv="content-security-policy" i][content]:not([content=""])') !== null,
    metaReferrer: document.querySelector('meta[name="referrer" i][content]:not([content=""])') !== null,
    subresources: [
      ...resolved('script[src], img[src], iframe[src], audio[src], video[src], source[src], embed[src]', 'src'),
      ...resolved('link[rel~="stylesheet" i][href]', 'href'),
      ...resolved('object[data]', 'data'),
    ],
    formActions: resolved('form[action]', 'action'),
  };
}
