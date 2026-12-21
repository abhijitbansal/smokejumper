/**
 * The sort and filter half of the page script: a part of the one IIFE of `script.ts`, concatenated into `SCRIPT` at the
 * place its functions stood, so it shares that closure (state, fRows, fStatus, fControls, KEYS, LEVELS, WORDS,
 * NO_CONTROL, canonSort, render and write are all defined there). Like `SCRIPT` it is a constant string with no report
 * data in it and holds no `</script`, no `<!--` and no `<script`. The member a card shows is chosen in `script-members.ts`
 * and its Ignore button is in `script-ignore.ts`; both are part of this one.
 */
import { IGNORE_PART } from './script-ignore';
import { MEMBERS_PART } from './script-members';

export const FINDINGS_PART = `${MEMBERS_PART}

${IGNORE_PART}

  function compare(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  // The order of two rows by the column that is sorted, by route and screen size those of the member on screen. Ties fall back to report order.
  function byColumn(a, b, key) {
    if (key === 'level') return compare(LEVELS.indexOf(a.d.level), LEVELS.indexOf(b.d.level));
    if (key === 'route') return compare(a.shown.route, b.shown.route);
    if (key === 'width') return compare(Math.min.apply(null, a.shown.widths), Math.min.apply(null, b.shown.widths));
    if (key === 'check') return compare(a.d.check, b.d.check) || compare(a.d.rule, b.d.rule);
    return compare(a.i, b.i);
  }

  // The column in force: the one the address names, and level (the Flag column, must fix first) when it names none.
  function sortKey() {
    return canonSort(state.sort) || 'level';
  }

  var appliedSort = '';

  function applySort() {
    var key = sortKey();
    var sign = state.dir === 'desc' ? -1 : 1;
    // by route or screen size the order also depends on which member each card shows
    var members = key === 'route' || key === 'width' ? fRows.map(function (row) { return row.shown.id; }).join(' ') : '';
    var id = key + '/' + sign + '/' + members;
    if (appliedSort === id) return;
    appliedSort = id;
    var order = fRows.slice().sort(function (a, b) {
      return sign * byColumn(a, b, key) || compare(a.i, b.i);
    });
    // each card goes to the end of its own category's list, so the cards of one category end up in the sorted order
    order.forEach(function (row) { row.el.parentNode.appendChild(row.el); });
  }

  // A row is shown exactly when it passes every filter; a filter that is empty passes everything.
  function applyFindings() {
    if (fRows.length === 0) return;
    fmBind();
    igBind();
    var focused = document.activeElement;
    fmPick();
    applySort();
    var shown = 0;
    fRows.forEach(function (row) {
      var d = row.d;
      var on = (state.sup === '1' || !d.sup)
        && row.member !== null
        && (state.sev === '' || d.sev === state.sev)
        && (state.check === '' || d.check === state.check)
        && (state.gate === '' || gateOf(d) === state.gate)
        && (state.level === '' || d.level === state.level)
        && (state.cat === '' || d.cat === state.cat);
      row.el.hidden = !on;
      fmShow(row);
      igShow(row);
      if (on) shown++;
    });
    fmKeepFocus(focused);
    // a heading with no card under it is not left alone on the page
    Array.prototype.forEach.call(document.querySelectorAll('#findings [data-level-group], #findings [data-category-group]'), function (group) {
      var left = group.querySelectorAll('[data-finding]:not([hidden])').length;
      group.hidden = left === 0;
      // the number of a level is its total, and under a filter how many of them are left
      var count = group.querySelector('.lv-n');
      var total = group.querySelectorAll('[data-finding]').length;
      if (count) count.textContent = left < total ? left + ' of ' + total : String(total);
    });
    // the fold of the ignored cards is open exactly while the toggle shows them
    Array.prototype.forEach.call(document.querySelectorAll('#findings details[data-fold]'), function (fold) {
      fold.open = state.sup === '1';
    });
    var clean = state.route !== '' && !fRows.some(function (row) { return row.d.routes.indexOf(state.route) >= 0; });
    if (fStatus) {
      fStatus.textContent = 'Showing ' + shown + ' of ' + fRows.length + ' rows' + (clean ? '. No finding is on ' + state.route + '.' : '');
      hiddenFilters();
    }
  }

  // The Must fix rows are the rows of level must, so an old link with gate=gating and a new one with level=must show the same rows.
  function gateOf(d) {
    if (d.level === undefined) return d.gate;
    return d.level === 'must' ? 'gating' : 'advisory';
  }

  // A filter with no control on the page (level, cat) is named after the count, with a link that clears every filter.
  var fClearLink = null;
  function hiddenFilters() {
    var named = NO_CONTROL.filter(function (k) { return state[k] !== '' && !fControls[k]; });
    if (named.length === 0) return;
    var words = named.map(function (k) { return (k === 'level' ? 'level ' : 'category ') + WORDS[k][state[k]]; });
    fStatus.appendChild(document.createTextNode('. Filtered by ' + words.join(' and ') + '. '));
    if (!fClearLink) {
      fClearLink = document.createElement('a');
      fClearLink.href = '#findings';
      fClearLink.textContent = 'Clear';
      fClearLink.addEventListener('click', function (event) {
        event.preventDefault();
        clearAll();
      });
    }
    fStatus.appendChild(fClearLink);
  }

  function clearAll() {
    fmPin = null;
    KEYS.forEach(function (k) { state[k] = ''; });
    render();
    write();
  }`;
