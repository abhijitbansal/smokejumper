import { THEME } from './theme';

/** The dark pair of the icon: `THEME.favicon` holds the light plate and mark, and the dark values live in the SVG text only. */
const DARK_PLATE = '#dfe8f2';
const DARK_MARK = '#0e1826';

/**
 * The icon of `report.html`: one SVG on a filled plate, no text, font or outside reference, so it cannot fail to load. Its own
 * `prefers-color-scheme: dark` rule swaps the plate and the mark, so it reads on a light and on a dark tab strip.
 */
export const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><style>' +
  `.p{fill:${THEME.favicon.plate}}.m{fill:${THEME.favicon.mark}}.s{stroke:${THEME.favicon.mark};fill:none}` +
  `@media (prefers-color-scheme: dark){.p{fill:${DARK_PLATE}}.m{fill:${DARK_MARK}}.s{stroke:${DARK_MARK}}}` +
  `</style><rect class="p" width="32" height="32" rx="7"/>${THEME.favicon.path}</svg>`;

/** `data:` plus the percent-encoded SVG; a space stays a space, which is smaller and legal inside a quoted attribute. */
export const FAVICON_HREF = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG).replace(/%20/g, ' ').replace(/'/g, '%27')}`;
