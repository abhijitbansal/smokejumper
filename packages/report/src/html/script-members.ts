/**
 * The half of the findings script that chooses which member of a card is on screen (D414): the first that passes the route, the
 * screen size and the search together, or the one a `#finding-<id>` address or an "also on" link asked for. Concatenated into
 * the one IIFE of `script.ts`, whose closure it shares (state, fRows, fSupBox, render, write). A constant string with no report
 * data; what it writes on the page goes through `hidden` and `textContent` only.
 */
export const MEMBERS_PART = `  var fmPin = null;
  var fmReady = false;

  function fmValid(m) {
    return m !== null && typeof m === 'object' && typeof m.id === 'string' && typeof m.route === 'string' && typeof m.text === 'string' && Array.isArray(m.widths);
  }

  // The members of a row. The row of a finding on one page lists none: the row is its one member.
  function fmMembersOf(d) {
    if (Array.isArray(d.members) && d.members.length > 0 && d.members.every(fmValid)) return d.members;
    return [{ id: d.id, route: String(d.routes[0]), widths: d.widths, text: d.text }];
  }

  // One member has to pass all three: a route of one page and a width of another is no page.
  function fmPasses(m, width, q) {
    return (state.route === '' || m.route === state.route)
      && (width === null || m.widths.indexOf(width) >= 0)
      && (q === '' || m.text.indexOf(q) >= 0);
  }

  function fmFilters() {
    return JSON.stringify([state.route, state.w, state.q]);
  }

  // A member asked for by name holds until the filters change or another address is read.
  function fmChoose(row, width, q) {
    var pinned = fmPin && fmPin.row === row ? row.members.filter(function (m) { return m.id === fmPin.id; })[0] : undefined;
    if (pinned && fmPasses(pinned, width, q)) return pinned;
    // an ignored page of a card that is not ignored is chosen only with the ignored ones on, as the counts of a route have it
    return row.members.filter(function (m) { return (!m.sup || row.d.sup || state.sup === '1') && fmPasses(m, width, q); })[0] || null;
  }

  function fmAsk(row, id) {
    fmPin = { state: state, row: row, id: id, at: fmFilters() };
  }

  // The address named a card, or one member of it: that member is shown, and the card is what the page scrolls to.
  function fmFollowAddress() {
    var target = state.target;
    if (!target || state.followed || !target.closest) return;
    var card = target.closest('#findings [data-finding]');
    var row = card ? fRows.filter(function (r) { return r.el === card; })[0] : null;
    var id = target.getAttribute('data-anchor') || (target === card ? card.getAttribute('data-finding') : null);
    if (!row || id === null) return;
    state.followed = true;
    state.target = card;
    // a link to an ignored finding shows the ignored ones, or it would lead nowhere
    if (row.d.sup) {
      state.sup = '1';
      if (fSupBox) fSupBox.checked = true;
    }
    fmAsk(row, id);
  }

  // The member past the rendered ones: its own words, as text, in the one block that holds no picture and no file.
  function fmFill(block, member) {
    var far = member.far || {};
    var words = { route: member.route, sizes: far.sizes, message: far.message, url: far.url, selector: far.selector, id: member.id };
    Array.prototype.forEach.call(block.querySelectorAll('[data-fill]'), function (el) {
      var value = String(words[el.getAttribute('data-fill')] || '');
      el.textContent = value;
      if (el.parentNode.hasAttribute('data-optional')) el.parentNode.hidden = value === '';
    });
  }

  // Under a size filter the picture of that size goes first and open; without one, the order the page was written in.
  function fmSize(box) {
    if (!box.fmShots) box.fmShots = Array.prototype.slice.call(box.querySelectorAll('.shot'));
    var chosen = box.fmShots.filter(function (shot) {
      var figure = shot.querySelector('figure');
      return state.w !== '' && figure !== null && figure.getAttribute('data-w') === state.w;
    })[0] || null;
    if (chosen === (box.fmChosen || null)) return;
    box.fmChosen = chosen;
    if (box.fmOpened) box.fmOpened.open = false;
    box.fmOpened = chosen && chosen.tagName === 'DETAILS' && !chosen.open ? chosen : null;
    if (box.fmOpened) box.fmOpened.open = true;
    var order = chosen ? [chosen].concat(box.fmShots.filter(function (shot) { return shot !== chosen; })) : box.fmShots;
    order.forEach(function (shot) { shot.parentNode.appendChild(shot); });
  }

  function fmShow(row) {
    Array.prototype.forEach.call(row.el.querySelectorAll('[data-field="evidence"]'), fmSize);
    var member = row.shown;
    if (row.on === member.id) return;
    row.on = member.id;
    Array.prototype.forEach.call(row.el.querySelectorAll('[data-of]'), function (part) {
      part.hidden = part.getAttribute('data-of') !== member.id;
    });
    var beyond = row.el.querySelector('[data-beyond]');
    if (beyond) {
      beyond.hidden = !member.far;
      if (member.far) fmFill(beyond, member);
    }
    // the list of the other pages hides the entry of the route on screen, the lists of elements the element on screen
    Array.prototype.forEach.call(row.el.querySelectorAll('[data-other]'), function (item) {
      item.hidden = fmRouteOf(row, item.getAttribute('data-other')) === member.route;
    });
    Array.prototype.forEach.call(row.el.querySelectorAll('[data-el]'), function (item) {
      item.hidden = item.getAttribute('data-el') === member.id;
    });
    Array.prototype.forEach.call(row.el.querySelectorAll('[data-here]'), function (box) {
      box.hidden = box.getAttribute('data-here') !== member.route;
    });
  }

  function fmRouteOf(row, id) {
    var found = row.members.filter(function (m) { return m.id === id; })[0];
    return found ? found.route : null;
  }

  // A card that moved or changed under the focus keeps it: on the same control, else on the card's own title.
  function fmKeepFocus(before) {
    var card = before && before.closest ? before.closest('#findings [data-finding]') : null;
    if (!card || card.hidden) return;
    var to = before.closest('[hidden]') === null ? before : card.querySelector('h5');
    if (to !== before) to.tabIndex = -1;
    if (document.activeElement !== to) to.focus({ preventScroll: true });
  }

  // "Also on": the route filter goes to that page. An element of the same page ("on this page") sets no route filter. A width or
  // a search that the member does not pass is dropped, or the card would vanish.
  function fmClick(event) {
    var source = event.target;
    var link = source && source.closest ? source.closest('a[data-also]') : null;
    if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    var card = link.closest('[data-finding]');
    var row = fRows.filter(function (r) { return r.el === card; })[0];
    var member = row ? row.members.filter(function (m) { return m.id === link.getAttribute('data-also'); })[0] : null;
    if (!member) return;
    event.preventDefault();
    if (!link.closest('[data-here]')) state.route = member.route;
    if (state.w !== '' && member.widths.indexOf(Number(state.w)) < 0) state.w = '';
    if (state.q !== '' && member.text.indexOf(state.q.toLowerCase()) < 0) state.q = '';
    fmAsk(row, member.id);
    render();
    write();
  }

  function fmBind() {
    if (fmReady) return;
    fmReady = true;
    fRows.forEach(function (row) {
      row.members = fmMembersOf(row.d);
      row.on = row.members[0].id;
    });
    document.addEventListener('click', fmClick);
  }

  // The member of each card: null when no page of it passes, and then the card is hidden and keeps its first one.
  function fmPick() {
    var q = state.q.toLowerCase();
    var width = state.w === '' ? null : Number(state.w);
    fmFollowAddress();
    if (fmPin && (fmPin.state !== state || fmPin.at !== fmFilters())) fmPin = null;
    fRows.forEach(function (row) {
      row.member = fmChoose(row, width, q);
      row.shown = row.member || row.members[0];
    });
  }`;
