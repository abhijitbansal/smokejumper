import { createHash } from 'node:crypto';
import { CATEGORIES, LEVELS } from '../classify';
import { chartScriptHash } from './chart-script';
import { COPY } from './copy';
import { COMPARE_PART } from './script-compare';
import { FINDINGS_PART } from './script-findings';
import { ROUTES_PART } from './script-routes';

/** A constant list as the text of a JS array of strings: the script holds the classifier's own lists and never a copy typed twice. */
const listText = (items: readonly string[]): string => `[${items.map((item) => `'${item}'`).join(', ')}]`;

/**
 * The one script of `report.html`: vanilla JS in one IIFE. It is a constant string, not a serialised function (a
 * bundler may rewrite a function's text, and the CSP hash below is of this exact text), and no report data is ever
 * interpolated into it: data reaches it only through `dataBlock` elements (the lists and words written above are constants of the tool). The page is untrusted text, so the script
 * never turns text into markup or code (no HTML sink, no eval); `location.hash` is input and is only compared with
 * known values, written to a form control's `value`, or matched against ids.
 *
 * The hash grammar (the one contract of every tab):
 *   #<tab>                an empty or unknown hash means the first tab, overview
 *   #<tab>?<params>       URLSearchParams text; keys q, w, route, sev, check, gate, level, cat, sup, sort, dir, tag
 *                         level and cat are the classifier's own lists. gate=gating is the Must fix rows, gate=advisory the others;
 *                         sort=flag is the old name of sort=level, and level (must fix first) is the sort when none is named.
 *                         A level or cat filter has no control: the status line names it. tag is the tag filter of the Routes tab:
 *                         it is compared with the tags of the page's controls, and a tag the page does not have is no filter.
 *   #<element id>         the tab that holds the element is selected, then the element is scrolled into view
 *   #run-setup            the Run setup fold under the masthead (it holds no tab) is opened; the tab is the first one
 *   #compare              the Compare tab. Its picker (the run to compare with) is not in the address and is no state: choosing one
 *                         shows that comparison only and leaves the filters of every other tab as they are.
 * A key or value the page does not know is ignored. The state is written with history.replaceState (a default state
 * writes `#<tab>` only) and read on load and on hashchange.
 *
 * Findings: the cards ([data-finding]) are hidden, never removed, by the filters; each card is paired by its id with the
 * row of the `sj-findings` data block that has it, and a group of cards with none left is hidden too. A link anywhere with
 * data-route, data-gate, data-check or data-sev sets exactly those filters and opens Findings. The sort control moves the
 * cards inside their category in the DOM and never rebuilds them. A button with data-copy copies the text of the code before it.
 *
 * It must hold no `</script` text, no `<!--` and no `<script`: the HTML parser would read them in script data.
 */
export const SCRIPT = `(function () {
  'use strict';
  // Day or Night. The page is written as Day. This script runs in the head, so a stored Night is on the page element before the body
  // exists and the first paint is already Night; the rest waits for the body (init, below). Storage is read and written inside try:
  // a file: page or a private window may refuse it, and then the page stays Day and the switch still works for this visit.
  var MODE_KEY = 'sj-report-mode';
  var root = document.documentElement;
  function storedMode() {
    try {
      var value = window.localStorage.getItem(MODE_KEY);
      return value === 'night' || value === 'day' ? value : null;
    } catch (err) {
      return null;
    }
  }
  if (storedMode() === 'night') root.setAttribute('data-mode', 'night');

  // The names that more than one step reads. They live in this one closure, and no step takes them as arguments: a step
  // finds its part of the page when init runs (the body does not exist before that), assigns the names below, and the
  // functions after it read them. The initial values are the ones the page has before any step ran.
  var KEYS = ['q', 'w', 'route', 'sev', 'check', 'gate', 'level', 'cat', 'sup', 'sort', 'dir', 'tag'];
  var ENUMS = {
    gate: ['gating', 'advisory'],
    level: ${listText(LEVELS)},
    cat: ${listText(CATEGORIES)},
    sup: ['1'],
    sort: ['level', 'flag', 'route', 'width', 'check'],
    dir: ['asc', 'desc']
  };
  // the words of the two filters that have no control on the page (the status line names them), from the page's own copy
  var WORDS = { level: ${JSON.stringify(COPY.level)}, cat: ${JSON.stringify(COPY.category)}, copy: ${JSON.stringify(COPY.findings.copy)}, copied: ${JSON.stringify(COPY.findings.copied)} };
  var NO_CONTROL = ['level', 'cat'];
  var LEVELS = ${listText(LEVELS)};
  var SELECTS = [['route', 'f-route'], ['sev', 'f-sev'], ['check', 'f-check'], ['gate', 'f-gate']];
  var ARROW = 32; // the arrow's 28 px and a gap: a tab is brought into view clear of it
  // flag is the 0.2 name of the level column
  function canonSort(key) { return key === 'flag' ? 'level' : key; }
  var nav = null; // the tab bar, its list of tabs, and the tabs: { id, link, panel }
  var list = null;
  var tabs = [];
  var qBox = null; // the search box and the width select of the tab bar
  var wBox = null;
  var fStatus = null; // the controls of the Findings tab
  var fSupBox = null;
  var fSort = null;
  var fClear = null;
  var fControls = {}; // the selects of the Findings tab by key, filled where their listeners are put
  var fRows = []; // the cards paired with their rows of the data block: { el, d, i }
  var state = null; // what the address names: the open tab, the filters, the sort
  var revealed = ''; // the tab the strip was last scrolled to
  var appliedWidth = null;
  var stripBox = null; // the scrolling box of the tab strip, and its arrow
  var next = null;
  var setupFold = null; // the Run setup fold under the masthead

  // Day or Night: the switch in the masthead. It is shown only here, because it does nothing without this script.
  function setupModeToggle() {
    var modeButton = document.querySelector('[data-part="mode-toggle"]');
    function showMode() {
      if (modeButton) modeButton.setAttribute('aria-pressed', root.getAttribute('data-mode') === 'night' ? 'true' : 'false');
    }
    if (modeButton) {
      modeButton.hidden = false;
      showMode();
      modeButton.addEventListener('click', function () {
        var next = root.getAttribute('data-mode') === 'night' ? 'day' : 'night';
        root.setAttribute('data-mode', next);
        showMode();
        try {
          window.localStorage.setItem(MODE_KEY, next);
        } catch (err) {
          // the choice holds for this visit only
        }
      });
    }
  }

  // The tab bar and its tabs. False when the page has none, and then nothing else is done.
  function findTabs() {
    nav = document.querySelector('nav.tabs');
    list = nav ? nav.querySelector('ul') : null;
    if (!list) return false;

    document.documentElement.classList.add('js');

    Array.prototype.forEach.call(list.querySelectorAll('a[href^="#"]'), function (link) {
      var id = link.getAttribute('href').slice(1);
      var panel = document.getElementById(id);
      if (panel && panel.classList.contains('tab')) tabs.push({ id: id, link: link, panel: panel });
    });
    return tabs.length > 0;
  }

  // The search box and the width select are in the tab bar, which is hidden in the markup until the script shows it.
  function findSearch() {
    var tools = nav.querySelector('.tools');
    qBox = document.getElementById('q');
    wBox = document.getElementById('w');
    if (tools) tools.hidden = false;
  }

  function validRow(d) {
    return d !== null && typeof d === 'object' && typeof d.id === 'string' && typeof d.text === 'string' && typeof d.rule === 'string' && typeof d.check === 'string'
      && typeof d.sev === 'string' && typeof d.gate === 'string' && typeof d.sup === 'boolean'
      && (d.level === undefined || typeof d.level === 'string') && (d.cat === undefined || typeof d.cat === 'string') && Array.isArray(d.routes) && Array.isArray(d.widths);
  }

  // Findings: each card ([data-finding], in level order) paired by its id with the row of the data block (report order). A
  // page with no findings has neither, and a block that does not fit the cards is ignored: the cards then all show and nothing filters.
  function readFindings() {
    var filters = document.querySelector('#findings .filters');
    var fBlock = document.getElementById('sj-findings');
    fStatus = document.getElementById('f-status');
    fSupBox = document.getElementById('f-sup');
    fSort = document.getElementById('f-sort');
    fClear = document.getElementById('f-clear');
    var fData = null;

    var fCards = Object.create(null);
    var fCardCount = 0;
    Array.prototype.forEach.call(document.querySelectorAll('#findings [data-finding]'), function (el) {
      fCards[el.getAttribute('data-finding')] = el;
      fCardCount++;
    });
    if (fBlock) {
      try { fData = JSON.parse(fBlock.textContent); } catch (err) { fData = null; }
    }
    if (Array.isArray(fData) && fData.length > 0 && fData.length === fCardCount && fData.every(validRow) && fData.every(function (d) { return fCards[d.id] !== undefined; })) {
      fData.forEach(function (d, i) { fRows.push({ el: fCards[d.id], d: d, i: i }); });
    }
    if (filters && fRows.length > 0) filters.hidden = false;
  }

  // The Copy buttons are hidden in the markup: they do nothing without this script. Each copies the text of the code before it,
  // which is page text and is never turned into markup. A browser with no clipboard, or one that refuses, gets the text selected instead.
  function showCopyButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-copy]'), function (button) { button.hidden = false; });
  }

  function copyUrl(button) {
    var code = button.previousElementSibling;
    if (!code) return;
    function select() {
      try {
        var range = document.createRange();
        range.selectNodeContents(code);
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } catch (err) {
        // nothing can be selected: the text stays on the page for the reader to copy
      }
    }
    function done() {
      button.textContent = WORDS.copied;
      setTimeout(function () { button.textContent = WORDS.copy; }, 2000);
    }
    try {
      navigator.clipboard.writeText(code.textContent).then(done, select);
    } catch (err) {
      select();
    }
  }

  function markTabRoles() {
    list.setAttribute('role', 'tablist');
    tabs.forEach(function (t) {
      t.link.parentNode.setAttribute('role', 'presentation');
      t.link.setAttribute('role', 'tab');
      t.link.id = 'tab-' + t.id;
      t.link.setAttribute('aria-controls', t.id);
      t.panel.setAttribute('role', 'tabpanel');
      t.panel.setAttribute('aria-labelledby', 'tab-' + t.id);
    });
  }

  function tabIndexOf(id) {
    for (var i = 0; i < tabs.length; i++) if (tabs[i].id === id) return i;
    return -1;
  }

  function blank() {
    var s = { tab: tabs[0].id, target: null };
    KEYS.forEach(function (k) { s[k] = ''; });
    return s;
  }

  function decode(text) {
    try { return decodeURIComponent(text); } catch (e) { return text; }
  }

  // The state a hash names. Nothing in it is trusted: a tab is one of the known ids, a param is a known key with a
  // known value (or free text for a form control, which the control then checks against its own options).
  function parse(hash) {
    var text = hash.charAt(0) === '#' ? hash.slice(1) : hash;
    var cut = text.indexOf('?');
    var head = decode(cut < 0 ? text : text.slice(0, cut));
    var next = blank();
    if (tabIndexOf(head) >= 0) {
      next.tab = head;
    } else if (cut < 0 && head !== '') {
      var el = document.getElementById(head);
      var owner = el ? el.closest('section.tab') : null;
      if (owner && tabIndexOf(owner.id) >= 0) { next.tab = owner.id; next.target = el; }
    }
    var params = new URLSearchParams(cut < 0 ? '' : text.slice(cut + 1));
    KEYS.forEach(function (k) {
      var v = params.get(k);
      if (v === null) return;
      if (ENUMS[k] && ENUMS[k].indexOf(v) < 0) return;
      next[k] = v;
    });
    next.sort = canonSort(next.sort);
    return next;
  }

  function write() {
    var params = new URLSearchParams();
    KEYS.forEach(function (k) { if (state[k] !== '') params.set(k, state[k]); });
    var query = params.toString();
    try {
      history.replaceState(null, '', '#' + state.tab + (query === '' ? '' : '?' + query));
    } catch (e) {
      // a browser that refuses the address change still shows the right state; only the address is not updated
    }
  }

  function applyTabs() {
    tabs.forEach(function (t) {
      var on = t.id === state.tab;
      t.panel.hidden = !on;
      t.link.setAttribute('aria-selected', on ? 'true' : 'false');
      t.link.tabIndex = on ? 0 : -1;
    });
  }

  // The route select lists the routes that have a finding row. A route a link or the address names that has none (a clean
  // route) gets an option of its own while it is chosen, so the filter shows no row, and not all of them. Any other
  // option the script made is removed when the choice moves on.
  function routeOption(select) {
    var wanted = state.route;
    var have = false;
    Array.prototype.slice.call(select.options).forEach(function (option) {
      if (option.getAttribute('data-clean') !== null) {
        if (option.value === wanted) have = true;
        else select.removeChild(option);
      } else if (option.value === wanted) {
        have = true;
      }
    });
    if (wanted === '' || have) return;
    var made = document.createElement('option');
    made.value = wanted;
    made.textContent = wanted + ' (no findings)';
    made.setAttribute('data-clean', '1');
    select.appendChild(made);
  }

  function applyControls() {
    if (qBox && qBox.value !== state.q) qBox.value = state.q;
    if (wBox) {
      if (wBox.value !== state.w) wBox.value = state.w;
      // a value with no option leaves the select with nothing chosen: show the first option, All widths
      if (wBox.selectedIndex < 0) wBox.selectedIndex = 0;
      state.w = wBox.value;
    }
    // the same for each select of the Findings tab: a value it has no option for shows the first option, All ...
    SELECTS.forEach(function (pair) {
      var el = fControls[pair[0]];
      if (!el) return;
      if (pair[0] === 'route') routeOption(el);
      if (el.value !== state[pair[0]]) el.value = state[pair[0]];
      if (el.selectedIndex < 0) el.selectedIndex = 0;
      state[pair[0]] = el.value;
    });
    if (fSupBox) fSupBox.checked = state.sup === '1';
    if (fSort) fSort.value = sortKey();
  }

  // An element with a data-w attribute is hidden exactly when a width is chosen and its data-w differs.
  function applyWidth() {
    if (appliedWidth === state.w) return;
    appliedWidth = state.w;
    Array.prototype.forEach.call(document.querySelectorAll('[data-w]'), function (el) {
      el.hidden = state.w !== '' && el.getAttribute('data-w') !== state.w;
    });
  }

${FINDINGS_PART}

${ROUTES_PART}

${COMPARE_PART}

  function render() {
    applyTabs();
    reveal();
    applyControls();
    applyWidth();
    applyFindings();
    applyRoutes();
    applyCompare();
    strip();
  }

  function show(id, focus) {
    state.tab = id;
    render();
    write();
    if (focus) tabs[tabIndexOf(id)].link.focus();
  }

  function fromAddress() {
    state = parse(location.hash);
    render();
    if (state.target) state.target.scrollIntoView();
  }

  // A click on a tab opens it, and the arrow keys, Home and End move between the tabs.
  function bindTabs() {
    tabs.forEach(function (t) {
      t.link.addEventListener('click', function (event) {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        show(t.id, false);
      });
    });

    list.addEventListener('keydown', function (event) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      var at = -1;
      for (var i = 0; i < tabs.length; i++) if (tabs[i].link === event.target) at = i;
      if (at < 0) return;
      var to = -1;
      if (event.key === 'ArrowRight') to = (at + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') to = (at + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') to = 0;
      else if (event.key === 'End') to = tabs.length - 1;
      if (to < 0) return;
      event.preventDefault();
      show(tabs[to].id, true);
    });
  }

  function bindSearch() {
    if (qBox) {
      qBox.addEventListener('input', function () {
        state.q = qBox.value;
        if (tabIndexOf('findings') >= 0) state.tab = 'findings';
        render();
        write();
      });
    }
    if (wBox) {
      wBox.addEventListener('change', function () {
        state.w = wBox.value;
        render();
        write();
      });
    }
  }

  // The selects, the toggle of the ignored cards, the clear button and the sort control of the Findings tab. A page with no rows has none of them.
  function bindFindingControls() {
    if (fRows.length === 0) return;
    SELECTS.forEach(function (pair) {
      var el = document.getElementById(pair[1]);
      if (!el) return;
      fControls[pair[0]] = el;
      el.addEventListener('change', function () {
        state[pair[0]] = el.value;
        render();
        write();
      });
    });
    if (fSupBox) {
      fSupBox.addEventListener('change', function () {
        state.sup = fSupBox.checked ? '1' : '';
        render();
        write();
      });
    }
    if (fClear) {
      fClear.addEventListener('click', clearAll);
    }
    // the sort control: it orders the cards inside each category; level (the default, report order) is the empty sort
    if (fSort) {
      fSort.addEventListener('change', function () {
        state.sort = fSort.value === 'level' ? '' : fSort.value;
        state.dir = '';
        render();
        write();
      });
    }
  }

  function bindCopyClicks() {
    document.addEventListener('click', function (event) {
      var source = event.target;
      var button = source && source.closest ? source.closest('[data-copy]') : null;
      if (button) copyUrl(button);
    });
  }

  // A link with a data-route, data-gate, data-check or data-sev sets exactly those filters and opens Findings.
  function bindFilterLinks() {
    document.addEventListener('click', function (event) {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      var source = event.target;
      var link = source && source.closest ? source.closest('a[data-route], a[data-gate], a[data-check], a[data-sev]') : null;
      if (!link || fRows.length === 0 || tabIndexOf('findings') < 0) return;
      var next = blank();
      next.tab = 'findings';
      ['route', 'gate', 'check', 'sev'].forEach(function (k) {
        var v = link.getAttribute('data-' + k);
        if (v === null || (ENUMS[k] && ENUMS[k].indexOf(v) < 0)) return;
        next[k] = v;
      });
      event.preventDefault();
      state = next;
      render();
      write();
    });
  }

  // Tabs that do not fit scroll sideways inside the strip (the list's own box; the search is outside it): the arrow button is shown, and the
  // class "more" is set on the bar, while there is more to scroll to. A click on the arrow scrolls the strip by nearly its width.
  function strip() {
    var more = stripBox.scrollLeft + stripBox.clientWidth < stripBox.scrollWidth - 1;
    nav.classList.toggle('more', more);
    if (next) next.hidden = !more;
  }

  // Scrolls the strip so that the open tab is in view, clear of the arrow.
  function keepInView() {
    var tab = tabs[tabIndexOf(state.tab)].link.getBoundingClientRect();
    var box = stripBox.getBoundingClientRect();
    if (tab.left < box.left) stripBox.scrollLeft -= box.left - tab.left;
    else if (tab.right > box.right - ARROW) stripBox.scrollLeft += tab.right - box.right + ARROW;
    strip();
  }

  // Scrolls the strip to the open tab when another one opens (an address or a link can open a tab that is out of view).
  function reveal() {
    if (state.tab === revealed) return;
    revealed = state.tab;
    keepInView();
  }

  function bindStrip() {
    stripBox = list.parentNode;
    next = nav.querySelector('.tabs-next');
    stripBox.addEventListener('scroll', strip);
    if (next) {
      next.addEventListener('click', function () {
        stripBox.scrollLeft += Math.max(stripBox.clientWidth - 2 * ARROW, ARROW);
        strip();
      });
    }
    // The window got narrower (or wider): the strip keeps its place, so the open tab can be out of view now.
    window.addEventListener('resize', function () {
      strip();
      keepInView();
    });
  }

  // The Run setup is a closed fold under the masthead. An address that names it (#run-setup) and the link in Run details open it. The link
  // does not change the address: a change would be read as a tab address and would clear the filters of the page.
  function openSetupFromAddress() {
    if (setupFold && location.hash === '#run-setup') setupFold.open = true;
  }

  function bindRunSetup() {
    setupFold = document.getElementById('run-setup');
    Array.prototype.forEach.call(document.querySelectorAll('[data-part="run-setup-link"] a'), function (link) {
      link.addEventListener('click', function (event) {
        if (!setupFold || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        setupFold.open = true;
        setupFold.scrollIntoView();
        var summary = setupFold.querySelector('summary');
        if (summary) summary.focus();
      });
    });
  }

  function bindAddress() {
    window.addEventListener('hashchange', function () {
      fromAddress();
      openSetupFromAddress();
    });
  }

  // The steps, in the order their effects happen: find the parts of the page, read the address, put the listeners on, draw the page once.
  // A page with no tab bar or no tab stops after the switch for Day and Night.
  function init() {
    setupModeToggle();
    if (!findTabs()) return;
    findSearch();
    readFindings();
    showCopyButtons();
    markTabRoles();
    state = parse(location.hash);
    setupRoutes();
    setupCompare();
    bindTabs();
    bindSearch();
    bindFindingControls();
    bindCopyClicks();
    bindFilterLinks();
    bindStrip();
    bindRunSetup();
    bindAddress();
    openSetupFromAddress();
    render();
    if (state.target) state.target.scrollIntoView();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();`;

const SCRIPT_HASH = createHash('sha256').update(SCRIPT).digest('base64');

/** base64 of the sha256 of `SCRIPT`: the value the page's CSP allows. */
export function scriptHash(): string {
  return SCRIPT_HASH;
}

/**
 * The policy of `report.html`, unescaped. The page is opened from disk, so `file:` is in `img-src` (the thumbnails
 * of the run folder; `isRunPath` is what keeps an image inside the folder, and refuses any text with a `:`, so a `data:` path of the report is never an image) and `data:` is there for the page's own icon (D319); the script is allowed by its hash and
 * nothing else runs (a page with a chart carries a second script, the chart library and its drawing, allowed by its own hash: D415);
 * the style is the one inline `<style>`; `base-uri` and `form-action` are hardening beyond the
 * design (the page has no `<base>` and no form that submits).
 */
export function csp(charts = false): string {
  const chartHash = charts ? ` 'sha256-${chartScriptHash()}'` : '';
  return `default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash()}'${chartHash}; base-uri 'none'; form-action 'none'`;
}
