/**
 * The tag filter of the Routes tab: a part of the one IIFE of `script.ts`, concatenated into `SCRIPT` before `render` is
 * defined, so it shares that closure (state, render, write and KEYS are defined there). `setupRoutes` is its one step with an
 * effect: `init` calls it once, at the place the code stood before it was a step. Like `SCRIPT` it is a constant string
 * with no report data in it and holds no `</script`, no `<!--` and no `<script`.
 *
 * A row (`[data-route-row]`) carries the tags that are filter controls in `data-tags`, joined by one space. The controls
 * (`[data-tag]` buttons) are hidden in the markup, because they do nothing without this script. The tag of the address is input:
 * it is compared with the tags of the controls and is never made into a selector, so a tag the page does not have (or none)
 * is no filter and every row shows.
 */
export const ROUTES_PART = `  var rRows = [];
  var tagButtons = [];
  var cleanFold = null;
  var foldOpenedByTag = false;

  // Finds the rows and the tag controls, shows the tag bar when it has a control, and listens for a click on a tag. It runs once, from init.
  function setupRoutes() {
    rRows = Array.prototype.slice.call(document.querySelectorAll('#routes [data-route-row]'));
    var tagBar = document.querySelector('#routes [data-part="tag-filter"]');
    tagButtons = tagBar ? Array.prototype.slice.call(tagBar.querySelectorAll('[data-tag]')) : [];
    cleanFold = document.querySelector('#routes [data-part="clean-routes"]');
    if (tagBar && tagButtons.length > 0) tagBar.hidden = false;
    document.addEventListener('click', chooseTag);
  }

  function tagKnown(tag) {
    return tagButtons.some(function (button) { return button.getAttribute('data-tag') === tag; });
  }

  // A row is shown exactly when no tag is chosen or its data-tags holds the tag. The fold of the clean routes opens while a row inside it matches,
  // and is hidden while none does; clearing the tag closes it again if the tag opened it.
  function applyRoutes() {
    if (tagButtons.length === 0) return;
    if (!tagKnown(state.tag)) state.tag = '';
    var chosen = state.tag !== '';
    tagButtons.forEach(function (button) {
      button.setAttribute('aria-pressed', chosen && button.getAttribute('data-tag') === state.tag ? 'true' : 'false');
    });
    var shownInFold = 0;
    rRows.forEach(function (row) {
      var show = !chosen || (row.getAttribute('data-tags') || '').split(' ').indexOf(state.tag) >= 0;
      row.hidden = !show;
      if (show && cleanFold && cleanFold.contains(row)) shownInFold++;
    });
    if (!cleanFold) return;
    cleanFold.hidden = chosen && shownInFold === 0;
    if (chosen && shownInFold > 0 && !cleanFold.open) {
      cleanFold.open = true;
      foldOpenedByTag = true;
    } else if (!chosen && foldOpenedByTag) {
      cleanFold.open = false;
      foldOpenedByTag = false;
    }
  }

  // A click on a tag chooses it; a second click on the same tag clears it.
  function chooseTag(event) {
    var source = event.target;
    var button = source && source.closest ? source.closest('[data-tag]') : null;
    if (!button || tagButtons.indexOf(button) < 0) return;
    var tag = button.getAttribute('data-tag');
    state.tag = state.tag === tag ? '' : tag;
    render();
    write();
  }`;
