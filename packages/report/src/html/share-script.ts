/**
 * The style, the words and the script that only the copy to send carries (D416). `report.html` holds none of them.
 */
import { createHash } from 'node:crypto';

export const SHARE_WORDS = {
  head: 'This is the file to send',
  noScript: 'The pictures and logs open only with the script of this page, which is not running here.',
  failed: 'The pictures and logs could not be added to this file.',
  zip: 'The command smokejumper report --zip packs the run into one zip file.',
  listed: 'Files in this copy',
  notHere: '(not in this copy)',
  pictureNotHere: 'Picture not in this copy:',
  close: 'Close',
  save: 'Save the file',
  opening: 'Opening the file.',
  cannotUnpack: 'This browser cannot unpack the file. Open this copy in a current version of Chrome, Edge, Firefox or Safari.',
  cannotOpen: 'The file could not be opened.',
} as const;

export const SHARE_CSS = `
.sc-note{margin:12px 0 0;padding:10px 14px;border:1px solid var(--ink);font-size:14px}
.sc-note p{margin:0 0 4px}
.sc-note h2{margin:0 0 4px}
.sc-note summary{cursor:pointer}
.sc-note ul{margin:6px 0 0;padding-left:20px}
.sc-on .sc-nojs{display:none}
html:not(.sc-on) img[data-sc-img],html:not(.sc-on) img[data-sc-img]+i{display:none!important}
.sc-on a[data-sc]{cursor:pointer;text-decoration:underline}
.sc-on .shot a[data-sc],.sc-on a.thumb[data-sc]{text-decoration:none}
/* a picture that is not loaded yet holds some room, so that the ones below it are not all seen at once */
.shot img[data-sc-img]:not([src]){width:100%;min-height:200px}
.nic{color:var(--muted)}
#sc-view{box-sizing:border-box;width:min(1200px,96vw);max-width:96vw;max-height:92vh;padding:0;border:2px solid var(--ink);background:var(--ground);color:var(--ink)}
#sc-view::backdrop{background:rgba(0,0,0,.6)}
.sc-bar{position:sticky;top:0;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--hair);background:var(--ground)}
.sc-bar h2{flex:1 1 12rem;min-width:0;margin:0;padding:0;border:0;font-size:15px;letter-spacing:0;text-transform:none;overflow-wrap:anywhere}
.sc-bar button{min-height:32px;padding:4px 12px;border:1px solid var(--ink);background:var(--ground);color:var(--ink);cursor:pointer}
#sc-view img{display:block;max-width:100%;height:auto;margin:12px auto}
#sc-view pre{margin:0;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace}
#sc-view p{margin:0;padding:12px}
#sc-view [hidden]{display:none}
/* on a phone the name takes its own line, so that Save and Close stay together */
@media (max-width:480px){.sc-bar h2{flex-basis:100%}}
`;

/** The viewer. Its words are filled by the script with `textContent` only. */
export const SHARE_DIALOG =
  `<dialog id="sc-view" aria-labelledby="sc-title"><div class="sc-bar"><h2 id="sc-title"></h2><button type="button" id="sc-save">${SHARE_WORDS.save}</button>` +
  `<button type="button" id="sc-close">${SHARE_WORDS.close}</button></div><p id="sc-status" role="status" hidden></p><img id="sc-picture" alt="" hidden><pre id="sc-text" tabindex="0" hidden></pre></dialog>`;

/**
 * Opens the files of the copy. A constant string with no report data in it, allowed by its hash. A file is one inert
 * element that holds base64; nothing of it becomes markup: a picture is a `data:` address of an `img`, a log is the
 * `textContent` of a `pre`, and a saved file is a `blob:` address. It makes no request.
 *
 * It must hold no `</script` text, no `<!--` and no `<script`.
 */
export const SHARE_SCRIPT = `(function () {
  'use strict';
  var WORDS = ${JSON.stringify({ opening: SHARE_WORDS.opening, cannotUnpack: SHARE_WORDS.cannotUnpack, cannotOpen: SHARE_WORDS.cannotOpen })};
  var store = Object.create(null);
  var dialog = null;
  var opener = null;
  var current = null; // { name, type, bytes } of the open file
  var opens = 0; // the last file that was asked for: a slower one that ends later is dropped

  function byId(id) { return document.getElementById(id); }

  function address(el) {
    return 'data:' + el.getAttribute('data-sc-type') + ';base64,' + el.textContent;
  }

  function bytesOf(el) {
    var text = atob(el.textContent);
    var bytes = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  }

  // the bytes of the file as they were on disk: a log is unpacked
  function unpacked(el) {
    var bytes = bytesOf(el);
    if (!el.hasAttribute('data-sc-gzip')) return Promise.resolve(bytes);
    if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error(WORDS.cannotUnpack));
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer().then(function (buffer) { return new Uint8Array(buffer); });
  }

  function readable(type, bytes) {
    var text = new TextDecoder().decode(bytes);
    if (type !== 'application/json') return text;
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch (err) { return text; }
  }

  function say(message) {
    var status = byId('sc-status');
    status.textContent = message;
    status.hidden = message === '';
  }

  function clear() {
    byId('sc-picture').removeAttribute('src');
    byId('sc-picture').hidden = true;
    byId('sc-text').textContent = '';
    byId('sc-text').hidden = true;
    byId('sc-save').disabled = true;
    current = null;
    say('');
  }

  function open(name, from) {
    var el = store[name];
    if (!el) return;
    var asked = ++opens;
    var type = el.getAttribute('data-sc-type');
    var picture = type.indexOf('image/') === 0;
    clear();
    opener = from;
    byId('sc-title').textContent = name;
    if (!dialog.open) dialog.showModal();
    byId('sc-close').focus();
    if (picture) {
      var img = byId('sc-picture');
      img.alt = from.querySelector('img') ? from.querySelector('img').alt : name;
      img.src = address(el);
      img.hidden = false;
    } else {
      say(WORDS.opening);
    }
    unpacked(el).then(function (bytes) {
      if (asked !== opens || !dialog.open) return;
      current = { name: name, type: type, bytes: bytes };
      byId('sc-save').disabled = false;
      if (picture) return;
      byId('sc-text').textContent = readable(type, bytes);
      byId('sc-text').hidden = false;
      say('');
    }).catch(function (err) {
      if (asked === opens) say(err && err.message === WORDS.cannotUnpack ? WORDS.cannotUnpack : WORDS.cannotOpen);
    });
  }

  function save() {
    if (!current) return;
    var url = URL.createObjectURL(new Blob([current.bytes], { type: current.type }));
    var link = document.createElement('a');
    link.href = url;
    link.download = current.name.slice(current.name.lastIndexOf('/') + 1);
    dialog.appendChild(link);
    link.click();
    dialog.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  // a picture gets its address only when it is about to be seen, so the page draws before the pictures
  function watchPictures() {
    var pictures = Array.prototype.slice.call(document.querySelectorAll('img[data-sc-img]'));
    function load(img) {
      var el = store[img.getAttribute('data-sc-img')];
      if (el && !img.getAttribute('src')) img.src = address(el);
    }
    if (typeof IntersectionObserver === 'undefined') {
      pictures.forEach(load);
      return;
    }
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        observer.unobserve(entry.target);
        load(entry.target);
      });
    }, { rootMargin: '400px' });
    pictures.forEach(function (img) { observer.observe(img); });
  }

  // the controls of the files are links only while this script runs: without it they are plain text
  function makeControls() {
    Array.prototype.forEach.call(document.querySelectorAll('a[data-sc]'), function (a) {
      a.setAttribute('role', 'button');
      a.setAttribute('tabindex', '0');
    });
    document.addEventListener('click', function (event) {
      var control = event.target && event.target.closest ? event.target.closest('a[data-sc]') : null;
      if (!control) return;
      event.preventDefault();
      open(control.getAttribute('data-sc'), control);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      var control = event.target && event.target.closest ? event.target.closest('a[data-sc]') : null;
      if (!control) return;
      event.preventDefault();
      open(control.getAttribute('data-sc'), control);
    });
  }

  function init() {
    Array.prototype.forEach.call(document.querySelectorAll('script[data-sc-file]'), function (el) {
      store[el.getAttribute('data-sc-file')] = el;
    });
    dialog = byId('sc-view');
    if (!dialog || typeof dialog.showModal !== 'function') return;
    document.documentElement.classList.add('sc-on');
    makeControls();
    watchPictures();
    byId('sc-save').addEventListener('click', save);
    byId('sc-close').addEventListener('click', function () { dialog.close(); });
    dialog.addEventListener('close', function () {
      clear();
      if (opener) opener.focus();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();`;

/** base64 of the sha256 of `SHARE_SCRIPT`: the value the copy's policy allows. */
export const SHARE_SCRIPT_HASH = createHash('sha256').update(SHARE_SCRIPT).digest('base64');
