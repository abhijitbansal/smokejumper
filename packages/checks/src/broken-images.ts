/**
 * The images a page shows a gap for. A failed image request of another origin is often a beacon or a tracking pixel,
 * which nobody misses: it is reported only when an `<img>` of the page stands empty.
 */

// The functions here run in the page (evalInPage sends them as source, D71).

/**
 * Whether what stands outside the document can still come into view: in an element that scrolls or hides what overflows, as
 * a list or a carousel does, or moved by a transform. `body` and the root scroll the document itself.
 */
export function canComeIntoView(image: Element): boolean {
  for (let el: Element | null = image; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.transform !== 'none' || style.translate !== 'none') return true;
    // the image itself holds nothing to scroll
    if (el !== image && [style.overflowX, style.overflowY].some((overflow) => /^(?:auto|scroll|hidden)$/.test(overflow))) return true;
  }
  return false;
}

/** The addresses of the images that failed and that a visitor would miss. */
export function brokenImages(): string[] {
  // an element with the name `images` takes the place of `document.images`, so the method is the prototype's
  return Array.from(Document.prototype.querySelectorAll.call(document, 'img') as NodeListOf<HTMLImageElement>)
    .filter((image) => {
      // checkVisibility: `display: none` and `visibility: hidden`, on the image or around it. Not opacity: an image that
      // fades in once loaded stays at 0 when it fails, and the picture is still missing
      if (!image.complete || image.naturalWidth !== 0 || !image.checkVisibility({ visibilityProperty: true })) return false;
      const box = image.getBoundingClientRect();
      // parked outside the document, left of it or above it, where nothing brings it into view
      if (((box.left < 0 && box.right + window.scrollX <= 0) || (box.top < 0 && box.bottom + window.scrollY <= 0)) && !canComeIntoView(image)) return false;
      // sized to 0 by CSS, and drawn with that side 0. The computed value tells that from an image with no size of its own,
      // which is `auto`; the drawn side, from one that is given 0 and fills its box all the same (`width: 0; min-width: 100%`)
      const css = image.computedStyleMap();
      const none = (side: number, ...properties: string[]) => side === 0 && properties.some((property) => String(css.get(property)) === '0px');
      if (none(box.width, 'width', 'max-width') || none(box.height, 'height', 'max-height')) return false;
      // a pixel: a side drawn 1 px, or a tag that asks for a side of 0 or 1. An image with no size at all is not one
      if (box.width === 1 || box.height === 1) return false;
      const sides = ['width', 'height'] as const;
      if (!sides.some((side) => ['0', '1'].includes(image.getAttribute(side) ?? ''))) return true;
      // unless the page sizes the picture itself (`width="0"` with `width: 100%`). Its inline style says so even when a
      // broken image is drawn as its alt words, and both its box and its computed size then say nothing
      const sizes = (side: (typeof sides)[number]) => {
        const computed = String(css.get(side));
        return !['', 'auto', '0px', '1px'].includes(image.style[side]) || (computed.endsWith('px') && parseFloat(computed) > 1);
      };
      return image.getAttribute('srcset') !== null || image.getAttribute('sizes') !== null || sides.some(sizes);
    })
    .map((image) => image.currentSrc || image.src);
}
