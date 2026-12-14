import { createHash } from 'node:crypto';

/**
 * The one script of `report.html`: vanilla JS in one IIFE. It is a constant string, not a serialised function (a
 * bundler may rewrite a function's text, and the CSP hash below is of this exact text), and no report data is ever
 * interpolated into it: data reaches it only through `dataBlock` elements. The page is untrusted text, so the script
 * never turns text into markup or code (no HTML sink, no eval); `location.hash` is input and is only compared with
 * known values, written to a form control's `value`, or matched against ids.
 *
 * The hash grammar (the one contract of every tab):
 *   #<tab>                an empty or unknown hash means the first tab, overview
 *   #<tab>?<params>       URLSearchParams text; keys q, w, route, sev, check, gate, sup, sort, dir
 *   #<element id>         the tab that holds the element is selected, then the element is scrolled into view
 * A key or value the page does not know is ignored. The state is written with history.replaceState (a default state
 * writes `#<tab>` only) and read on load and on hashchange.
 *
 * It must hold no `</script` text, no `<!--` and no `<script`: the HTML parser would read them in script data.
 */
export const SCRIPT = `(function () {
  'use strict';
  var KEYS = ['q', 'w', 'route', 'sev', 'check', 'gate', 'sup', 'sort', 'dir'];
  var ENUMS = { gate: ['gating', 'advisory'], sup: ['1'], sort: ['flag', 'route', 'width', 'check'], dir: ['asc', 'desc'] };
  var nav = document.querySelector('nav.tabs');
  var list = nav ? nav.querySelector('ul') : null;
  if (!list) return;

  document.documentElement.classList.add('js');

  var tabs = [];
  Array.prototype.forEach.call(list.querySelectorAll('a[href^="#"]'), function (link) {
    var id = link.getAttribute('href').slice(1);
    var panel = document.getElementById(id);
    if (panel && panel.classList.contains('tab')) tabs.push({ id: id, link: link, panel: panel });
  });
  if (tabs.length === 0) return;

  var tools = nav.querySelector('.tools');
  var qBox = document.getElementById('q');
  var wBox = document.getElementById('w');
  if (tools) tools.hidden = false;

  list.setAttribute('role', 'tablist');
  tabs.forEach(function (t) {
    t.link.parentNode.setAttribute('role', 'presentation');
    t.link.setAttribute('role', 'tab');
    t.link.id = 'tab-' + t.id;
    t.link.setAttribute('aria-controls', t.id);
    t.panel.setAttribute('role', 'tabpanel');
    t.panel.setAttribute('aria-labelledby', 'tab-' + t.id);
  });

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
    return next;
  }

  var state = parse(location.hash);
  var appliedWidth = null;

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

  function applyControls() {
    if (qBox && qBox.value !== state.q) qBox.value = state.q;
    if (wBox) {
      if (wBox.value !== state.w) wBox.value = state.w;
      // a value with no option leaves the select with nothing chosen: show the first option, All widths
      if (wBox.selectedIndex < 0) wBox.selectedIndex = 0;
      state.w = wBox.value;
    }
  }

  // An element with a data-w attribute is hidden exactly when a width is chosen and its data-w differs.
  function applyWidth() {
    if (appliedWidth === state.w) return;
    appliedWidth = state.w;
    Array.prototype.forEach.call(document.querySelectorAll('[data-w]'), function (el) {
      el.hidden = state.w !== '' && el.getAttribute('data-w') !== state.w;
    });
  }

  function render() {
    applyTabs();
    applyControls();
    applyWidth();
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

  window.addEventListener('hashchange', fromAddress);
  render();
  if (state.target) state.target.scrollIntoView();
})();`;

const SCRIPT_HASH = createHash('sha256').update(SCRIPT).digest('base64');

/** base64 of the sha256 of `SCRIPT`: the value the page's CSP allows. */
export function scriptHash(): string {
  return SCRIPT_HASH;
}

/**
 * The policy of `report.html`, unescaped. The page is opened from disk, so `file:` is in `img-src` (the thumbnails
 * of the run folder; `isRunPath` is what keeps an image inside the folder); the one script is allowed by its hash and
 * nothing else runs; the style is the one inline `<style>`; `base-uri` and `form-action` are hardening beyond the
 * design (the page has no `<base>` and no form that submits).
 */
export function csp(): string {
  return `default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash()}'; base-uri 'none'; form-action 'none'`;
}
