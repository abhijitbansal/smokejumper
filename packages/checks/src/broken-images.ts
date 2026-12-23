/**
 * The images a page shows a gap for. A failed image request of another origin is often a beacon or a tracking pixel,
 * which nobody misses: it is reported only when an `<img>` of the page stands empty.
 */

/** Runs in the page: the addresses of the images that failed and that a visitor would miss. */
export function brokenImages(): string[] {
  return Array.from(document.images)
    .filter((image) => {
      // checkVisibility: `display: none` and `visibility: hidden`, on the image or around it. Not opacity: an image that
      // fades in once loaded stays at 0 when it fails, and the picture is still missing
      if (!image.complete || image.naturalWidth !== 0 || !image.checkVisibility({ visibilityProperty: true })) return false;
      const box = image.getBoundingClientRect();
      // parked outside the document, left of it or above it: no scrolling reaches it
      if ((box.left < 0 && box.right + window.scrollX <= 0) || (box.top < 0 && box.bottom + window.scrollY <= 0)) return false;
      // sized to 0 by CSS. The computed value tells that from an image with no size of its own, which is `auto`
      const css = image.computedStyleMap();
      if (['width', 'height', 'max-width', 'max-height'].some((property) => String(css.get(property)) === '0px')) return false;
      // a pixel: one by one, by its box or by what its tag asks for. An image with no size at all is not one
      const sides = [
        [box.width, image.getAttribute('width')],
        [box.height, image.getAttribute('height')],
      ] as const;
      return !sides.some(([drawn, asked]) => drawn === 1 || asked === '0' || asked === '1');
    })
    .map((image) => image.currentSrc || image.src);
}
