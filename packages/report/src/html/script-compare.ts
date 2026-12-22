/**
 * The picker of the Compare tab: a part of the one IIFE of `script.ts`, concatenated into `SCRIPT` before `render` is defined, so it
 * shares that closure. `setupCompare` is its one step with an effect: `init` calls it once, at the place the code stood before it was a
 * step. Like `SCRIPT` it is a constant string with no report data in it and holds no `</script`, no `<!--` and no `<script`.
 *
 * Every comparison is on the page, one under another, and the picker (hidden in the markup, since it does nothing without this script)
 * is shown here. The run it holds is the one comparison that shows; the number in the tab follows it. The choice is not part of the
 * address and is not in `state`, so a choice never touches the filters of another tab. The reference of a run is page text: it is
 * compared with the select's value and is never made into a selector.
 */
export const COMPARE_PART = `  var cmpSelect = null;
  var cmpRuns = [];
  var cmpTab = null;
  var cmpCount = null;
  var cmpLabel = '';

  // Finds the picker and the comparisons, shows the picker when there is a comparison to pick, and listens for a choice. It runs once, from init.
  function setupCompare() {
    cmpSelect = document.getElementById('cmp-run');
    var cmpPick = document.querySelector('#compare [data-part="cmp-pick"]');
    cmpRuns = Array.prototype.slice.call(document.querySelectorAll('#compare [data-compare-run]'));
    cmpTab = document.querySelector('nav.tabs a[href="#compare"]');
    cmpCount = cmpTab ? cmpTab.querySelector('.tab-c') : null;
    cmpLabel = cmpTab && cmpTab.firstChild ? cmpTab.firstChild.textContent.trim() : '';
    if (cmpPick && cmpSelect && cmpRuns.length > 0) cmpPick.hidden = false;
    if (cmpSelect) cmpSelect.addEventListener('change', applyCompare);
  }

  // Shows the comparison against the run the select holds, and hides the others. A value that no comparison has shows the first.
  function applyCompare() {
    if (!cmpSelect || cmpRuns.length === 0) return;
    var chosen = cmpRuns.filter(function (run) { return run.getAttribute('data-compare-run') === cmpSelect.value; })[0] || cmpRuns[0];
    cmpRuns.forEach(function (run) { run.hidden = run !== chosen; });
    var label = chosen.getAttribute('data-count-label');
    var name = chosen.getAttribute('data-count-name');
    if (cmpCount && label) cmpCount.textContent = label;
    if (cmpTab && name) cmpTab.setAttribute('aria-label', cmpLabel + ' ' + name);
  }`;
