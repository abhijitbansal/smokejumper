/**
 * The Ignore half of the findings script (D413), concatenated into the one IIFE of `script.ts` with `script-findings.ts`, whose
 * closure it shares (fRows). Constant strings with no report data: the words are the page's own copy. The page writes nothing;
 * it builds a command from ids it has checked and a reason it has cleaned.
 */
import { RUN_ID_PATTERN } from '@smokejumper/core';
import { COPY } from './copy';

/**
 * The two functions that decide what reaches a shell line; they touch no page, so the tests run this very text. The reason is
 * typed text that is pasted into sh, zsh, PowerShell or cmd, in double quotes: letters, marks, digits, spaces and a few signs
 * stay, and everything a shell reads (quotes, `$`, backtick, `\\`, `%`, `!`, `&`, `|`, `<`, `>`, `*`) is dropped.
 */
export const IGNORE_PURE_PART = String.raw`  function igCleanReason(typed) {
    var spaced = String(typed).replace(/\s+/g, ' ');
    var kept = spaced.replace(/[^\p{L}\p{M}\p{Nd} .,:;()\-_\/+=#?']/gu, '');
    var text = kept.replace(/ +/g, ' ').trim();
    var chars = Array.from(text);
    while (text.length > 200) { chars.pop(); text = chars.join(''); }
    return { text: text.trim(), dropped: kept.length !== spaced.length };
  }

  // What "Everywhere" ignores: the finding on screen, or one finding of each problem that the card joins (D472).
  function igEveryOf(listed, id) { return listed ? listed.split(' ') : [id]; }

  // What "On this page only" ignores: every member of the card on the route of the one on screen, each once.
  function igPageOf(members, shown) {
    var ids = [];
    members.forEach(function (m) { if (m.route === shown.route && !m.off && ids.indexOf(m.id) < 0) ids.push(m.id); });
    return ids;
  }

  // The command of the CLI: the ids of single pages, then the ids to ignore everywhere (the option takes all that follow it),
  // then the run and the reason. An id or a run id of another shape than the tool's is left out.
  function igCommandOf(pages, every, run, reason) {
    var isId = function (id) { return /^[0-9a-f]{12}$/.test(id); };
    var only = pages.filter(isId);
    var all = every.filter(isId);
    var why = igCleanReason(reason).text;
    if (only.length + all.length === 0 || why === '') return '';
    var parts = ['npx smokejumper ignore'].concat(only);
    if (all.length > 0) parts = parts.concat('--everywhere', all);
    if (/${RUN_ID_PATTERN.source}/.test(run)) parts = parts.concat('--run', run);
    return parts.concat('--reason', '"' + why + '"').join(' ');
  }`;

// what the script writes; the functions of the copy are the server's alone
const WORDS = JSON.stringify(COPY.ignore);

/** The buttons of the cards and the bar. The choices live here only: not in the address, gone with the page. */
export const IGNORE_PART = `${IGNORE_PURE_PART}

  var IG_WORDS = ${WORDS};
  var igBar = null;
  var igReady = false;

  function igBind() {
    if (igReady) return;
    igReady = true;
    fRows.forEach(function (row) { row.pages = []; row.every = null; });
    igBar = document.querySelector('#findings [data-ig-bar]');
    if (!igBar) return;
    igBar.querySelector('input').addEventListener('input', igWrite);
    document.addEventListener('click', igClick);
  }

  // The button of one card, for the member on screen: what it says and which choices it offers.
  function igShow(row) {
    var box = row.el.querySelector('[data-ignore]');
    if (!box || !igBar) return;
    var member = row.shown;
    var onPage = row.pages.indexOf(member.id) >= 0;
    var listed = row.every !== null || row.pages.length > 0;
    box.hidden = member.off === true && !listed;
    var label = IG_WORDS.open;
    if (row.every !== null) label = IG_WORDS.listedEverywhere;
    else if (onPage) label = IG_WORDS.listedPage;
    else if (listed) label = IG_WORDS.listedOther;
    box.querySelector('[data-ig="open"]').textContent = label;
    box.querySelector('[data-ig="page"]').hidden = member.off === true || onPage;
    var all = box.querySelector('[data-ig="all"]');
    if (all) all.hidden = member.off === true || row.every !== null;
    box.querySelector('[data-ig="remove"]').hidden = !listed;
  }

  function igChoose(row, what) {
    if (what === 'page') {
      row.every = null;
      row.pages = row.pages.concat(igPageOf(row.members, row.shown).filter(function (id) { return row.pages.indexOf(id) < 0; }));
    } else if (what === 'all') {
      row.pages = [];
      row.every = igEveryOf(row.el.querySelector('[data-ignore]').getAttribute('data-every'), row.shown.id);
    } else {
      row.pages = [];
      row.every = null;
    }
  }

  function igClick(event) {
    var source = event.target;
    var button = source && source.closest ? source.closest('button[data-ig]') : null;
    if (!button) return;
    var card = button.closest('[data-finding]');
    var row = fRows.filter(function (r) { return r.el === card; })[0];
    if (!row) return;
    var open = card.querySelector('[data-ig="open"]');
    var choices = card.querySelector('[data-ig="choices"]');
    var what = button.getAttribute('data-ig');
    if (what === 'open') {
      choices.hidden = !choices.hidden;
      open.setAttribute('aria-expanded', choices.hidden ? 'false' : 'true');
      return;
    }
    igChoose(row, what);
    choices.hidden = true;
    open.setAttribute('aria-expanded', 'false');
    igShow(row);
    // the choice that was clicked is hidden now, so the focus goes back to the button that opened it
    open.focus();
    igWrite();
  }

  // The bar: how many are chosen, and the command once there is a reason to put in it.
  function igWrite() {
    var pages = [];
    var every = [];
    fRows.forEach(function (row) {
      pages = pages.concat(row.pages);
      if (row.every !== null) every = every.concat(row.every);
    });
    var n = pages.length + every.length;
    igBar.hidden = n === 0;
    igBar.querySelector('[data-ig-count]').textContent = n + ' ' + (n === 1 ? IG_WORDS.countOne : IG_WORDS.countMany);
    var typed = igBar.querySelector('input').value;
    var command = igCommandOf(pages, every, igBar.getAttribute('data-run') || '', typed);
    igBar.querySelector('[data-ig-dropped]').hidden = !igCleanReason(typed).dropped;
    igBar.querySelector('[data-ig-need]').hidden = command !== '';
    igBar.querySelector('[data-ig-ready]').hidden = command === '';
    igBar.querySelector('[data-ig-cmd]').textContent = command;
  }`;
