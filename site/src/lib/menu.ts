/**
 * What the section menu does when something happens to it (T24). A file of its own, with no import, so that
 * scripts/check-build.mjs can run it under Node.
 *
 * The menu is a native <details>: a visitor reaches every section with scripts off. This only adds what a menu is
 * expected to do on top of that.
 */

export type MenuEvent = 'escape' | 'link' | 'outside';

export type MenuState = { open: boolean; focusButton: boolean };

/** Escape closes it and gives the focus back to the button; a link, or a click or the focus outside, closes it and leaves the focus where it went. */
export function menuAfter(open: boolean, event: MenuEvent): MenuState {
  if (!open) return { open: false, focusButton: false };
  return { open: false, focusButton: event === 'escape' };
}
