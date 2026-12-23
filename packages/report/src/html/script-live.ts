/**
 * The part of the page script that only the page of `report --live` has (D413): it goes into the one closure of `script.ts`, after
 * all of it, so it knows the cards and the choices, and it wraps three of its steps. It asks the server it came from to write the
 * ignore entries, with the token of `sj-live`, and writes what the server answers as text only. A constant string with no report
 * data; `report.html` on disk never holds it.
 */
import { COPY } from './copy';

export const LIVE_PART = `
  var LV_WORDS = ${JSON.stringify(COPY.live)};
  var lvToken = '';
  var lvIgnored = [];
  var lvSay = null;
  var lvSave = null;
  var lvBusy = false;
  var lvReady = false;

  var lvShowCard = igShow;
  var lvWriteBar = igWrite;
  var lvApply = applyFindings;
  igShow = function (row) { lvShowCard(row); lvCard(row); };
  igWrite = function () { lvWriteBar(); lvButton(); };
  applyFindings = function () { lvApply(); lvStart(); };

  function lvEl(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function lvControl(what, text) {
    var button = lvEl('button', '', text);
    button.type = 'button';
    button.setAttribute('data-lv', what);
    return button;
  }

  // The bar gets Save, and its explanation says what Save does. The message of the server has its own place above it.
  function lvBuild() {
    var dock = lvEl('div', 'lv-dock no-print');
    lvSay = lvEl('p', 'lv-say');
    lvSay.setAttribute('role', 'status');
    lvSay.setAttribute('aria-live', 'polite');
    lvSay.tabIndex = -1;
    dock.appendChild(lvSay);
    if (!igBar) {
      document.querySelector('#findings > section').appendChild(dock);
      return;
    }
    igBar.parentNode.insertBefore(dock, igBar);
    dock.appendChild(igBar);
    var line = lvEl('p');
    lvSave = lvControl('save', LV_WORDS.save);
    line.appendChild(lvSave);
    igBar.insertBefore(line, igBar.querySelector('[data-ig-ready]'));
    igBar.querySelector('[data-ig-need]').textContent = LV_WORDS.needReason;
    igBar.querySelector('[data-ig-hint]').parentNode.textContent = LV_WORDS.explain;
    igBar.querySelector('input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') lvSaveChosen();
    });
  }

  // A trace is not served: it can hold a sign-in. Its link says where to open it from.
  function lvTraces() {
    Array.prototype.forEach.call(document.querySelectorAll('a[href^="traces/"]'), function (link) {
      link.parentNode.replaceChild(lvEl('span', 'muted', LV_WORDS.trace), link);
    });
  }

  function lvTell(text) {
    lvSay.textContent = text;
  }

  function lvAnswer(response) {
    return response.text().then(function (text) {
      var data;
      try { data = JSON.parse(text); } catch (err) { data = { error: text }; }
      return { ok: response.ok, data: data };
    });
  }

  function lvAsk(body) {
    var init = { method: body ? 'POST' : 'GET', headers: { 'X-Smokejumper-Token': lvToken }, cache: 'no-store' };
    if (body) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return fetch('api/ignores', init).then(lvAnswer).catch(function () { return { ok: false, data: { error: LV_WORDS.gone } }; });
  }

  // One request at a time. What was chosen and typed stays unless the server said it is saved.
  function lvRun(body, done) {
    if (lvBusy) return;
    lvBusy = true;
    lvButton();
    lvTell('');
    lvAsk(body).then(function (answer) {
      lvBusy = false;
      if (answer.ok && Array.isArray(answer.data.ignored)) done(answer.data);
      else lvTell(String(answer.data.error || LV_WORDS.gone));
      // a page with nothing left to ignore has no bar to write
      if (igBar) igWrite();
    });
  }

  function lvTake(data) {
    lvIgnored = data.ignored.filter(function (i) { return i !== null && typeof i === 'object' && typeof i.finding === 'string' && typeof i.entry === 'string'; });
    fRows.forEach(igShow);
  }

  function lvCovering(id) {
    return lvIgnored.filter(function (i) { return i.finding === id; });
  }

  // What a card says of the page on screen when the file ignores it: that, the reason, and Undo.
  function lvCard(row) {
    if (!lvReady) return;
    var box = row.el.querySelector('[data-lv-card]');
    var covering = lvCovering(row.shown.id);
    if (covering.length === 0) {
      if (box) box.hidden = true;
      return;
    }
    if (!box) {
      box = lvEl('p', 'lv-card');
      box.setAttribute('data-lv-card', '');
      box.appendChild(lvEl('span'));
      box.appendChild(lvControl('undo', LV_WORDS.undo));
      row.el.appendChild(box);
    }
    box.hidden = false;
    var wide = covering.some(function (i) { return i.scope === 'everywhere'; });
    box.firstChild.textContent = LV_WORDS.ignored + (wide ? ', ' + LV_WORDS.everywhere : '') + '. ' + LV_WORDS.reason + ': ' + String(covering[0].reason);
    var ignore = row.el.querySelector('[data-ignore]');
    if (ignore) ignore.hidden = true;
  }

  function lvChosen() {
    var chosen = [];
    fRows.forEach(function (row) {
      row.pages.forEach(function (id) { chosen.push({ id: id, everywhere: false }); });
      if (row.every !== null) row.every.forEach(function (id) { chosen.push({ id: id, everywhere: true }); });
    });
    return chosen;
  }

  function lvButton() {
    if (lvSave) lvSave.setAttribute('aria-disabled', lvBusy || igBar.querySelector('input').value.trim() === '' ? 'true' : 'false');
  }

  // The choices that were sent are done; one made while the request was under way stays.
  function lvForget(sent) {
    var ids = sent.map(function (c) { return c.id; });
    fRows.forEach(function (row) {
      row.pages = row.pages.filter(function (id) { return ids.indexOf(id) < 0; });
      if (row.every !== null && ids.indexOf(row.every[0]) >= 0) row.every = null;
    });
  }

  function lvSaveChosen() {
    var input = igBar.querySelector('input');
    var reason = input.value;
    var chosen = lvChosen();
    if (reason.trim() === '' || chosen.length === 0) return;
    lvRun({ action: 'save', reason: reason, ignore: chosen }, function (data) {
      lvForget(chosen);
      if (input.value === reason) input.value = '';
      lvTake(data);
      lvTell(data.saved + ' ' + (data.saved === 1 ? LV_WORDS.savedOne : LV_WORDS.savedMany) + ' ' + data.file + '. ' + LV_WORDS.effect);
      lvSay.focus();
    });
  }

  function lvUndo(card) {
    var row = fRows.filter(function (r) { return r.el === card; })[0];
    if (!row) return;
    var entries = lvCovering(row.shown.id).map(function (i) { return i.entry; });
    lvRun({ action: 'undo', entries: entries }, function (data) {
      lvTake(data);
      lvTell(data.removed + ' ' + (data.removed === 1 ? LV_WORDS.removedOne : LV_WORDS.removedMany) + ' ' + data.file + '. ' + (data.note ? data.note + ' ' : '') + LV_WORDS.effect);
      // the Undo button is gone now
      var open = card.querySelector('[data-ignore]:not([hidden]) [data-ig="open"]');
      (open || lvSay).focus();
    });
  }

  function lvClick(event) {
    var button = event.target && event.target.closest ? event.target.closest('button[data-lv]') : null;
    if (!button) return;
    if (button.getAttribute('data-lv') === 'save') lvSaveChosen();
    else lvUndo(button.closest('[data-finding]'));
  }

  // Once the cards are read: what the file holds now is asked for, so a page opened again shows it.
  function lvStart() {
    if (lvReady || fRows.length === 0) return;
    lvReady = true;
    try { lvToken = JSON.parse(document.getElementById('sj-live').textContent).token; } catch (err) { return; }
    lvBuild();
    lvTraces();
    document.addEventListener('click', lvClick);
    lvRun(null, lvTake);
  }`;

export const LIVE_CSS = `
#findings .lv-dock{position:sticky;bottom:0;z-index:1;margin-top:20px}
#findings .lv-dock .ig-bar{position:static;margin-top:0}
#findings .lv-say{margin:0;white-space:pre-line;overflow-wrap:anywhere;background:var(--ground)}
#findings .lv-say:not(:empty){margin-bottom:6px;padding:8px 12px;border:2px solid var(--ink);max-height:30vh;overflow:auto}
#findings .lv-card{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px;overflow-wrap:anywhere}
#findings .lv-card[hidden]{display:none}
#findings .lv-card button,#findings [data-lv="save"]{padding:4px 12px;border:1px solid var(--ink);background:var(--ground);cursor:pointer}
#findings [data-lv="save"][aria-disabled="true"]{border-style:dashed;cursor:default}
`;
