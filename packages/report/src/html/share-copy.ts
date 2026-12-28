/**
 * The copy to send (D416): `report.html` with the files it links to inside it. It is made from the text of the drawn
 * page, so a link that any tab adds is covered without a change here. Each file is in the page once, as an inert element
 * with base64; a link to a file the copy does not hold becomes text that says so, and no address of a file beside the
 * page is left. Pure: the files are read by the CLI. It only ever rewrites the tool's own markup, in which every value of
 * a report is escaped, and never looks inside a `<script>` or `<style>` element.
 */
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { isRunPath } from './parts';
import { pagePicturesByName, shownPictures } from './review-picture';
import { SHARE_CSS, SHARE_DIALOG, SHARE_SCRIPT, SHARE_SCRIPT_HASH, SHARE_WORDS as WORDS } from './share-script';

/** The most bytes of a copy, the whole file. */
export const SHARE_COPY_LIMIT_BYTES = 25_000_000;

export type ShareKind = 'picture' | 'log';
/**
 * Why a file is not in a copy: left out for the limit, not in the run folder, of a kind a copy never holds, too large to be
 * checked for secrets (`unchecked`), past the most that a copy reads from a run folder (`unread`), or there but not readable as a
 * plain file of the run (`unreadable`: a link, a file that changed while it was read, a refused read).
 */
export type ShareGone = 'size' | 'absent' | 'never' | 'unchecked' | 'unread' | 'unreadable';

export interface ShareFile {
  kind: ShareKind;
  /** `shareElement` of the file */
  element: string;
}

export interface ListedFiles {
  label: string;
  files: ReadonlyArray<{ path: string; name: string }>;
}

export interface ShareParts {
  files: ReadonlyMap<string, ShareFile>;
  gone: ReadonlyMap<string, ShareGone>;
  /** the files the copy lists itself, at its top */
  listed: readonly ListedFiles[];
  /** the files could not be added at all */
  failed?: boolean;
  /** the limit this copy was made for, in bytes; `SHARE_COPY_LIMIT_BYTES` when absent */
  limit?: number;
  /**
   * The size of the file in bytes, set only when the page alone is over `limit`: no file can then be added, and the copy says
   * how large it really is. The caller sets it to the size of the copy it gets, so the words are the true size.
   */
  over?: number;
}

/**
 * `bytes` as a size to read: whole KB below a MB, else MB with one decimal. Rounded `up` it is never smaller than the file (a
 * size that is claimed), rounded `down` never larger (a limit that is promised).
 */
export function sizeText(bytes: number, round: 'up' | 'down'): string {
  const rounded = (unit: number): number => (round === 'up' ? Math.ceil(bytes / unit) : Math.floor(bytes / unit));
  const kb = rounded(1000);
  if (kb < 1000) return `${kb} KB`;
  const mb = rounded(100_000) / 10;
  return `${mb} MB`;
}

/**
 * The files of a run that a copy may hold, by folder and extension: one plain name in one of these folders, or
 * `report.json`. Never `traces/` (a trace holds the sign-in), Lighthouse reports, model logs or packs, whatever links to them.
 */
const KINDS: ReadonlyArray<readonly [RegExp, ShareKind]> = [
  [/^screenshots\/[^/\\:]+\.(?:png|jpg|jpeg|webp)$/, 'picture'],
  [/^requests\/[^/\\:]+\.json$/, 'log'],
  [/^snapshots\/[^/\\:]+\.yml$/, 'log'],
  [/^drafts\/[^/\\:]+\.(?:md|yaml|yml)$/, 'log'],
  [/^report\.json$/, 'log'],
];

export const shareKindOf = (path: string): ShareKind | null => (isRunPath(path) ? (KINDS.find(([pattern]) => pattern.test(path))?.[1] ?? null) : null);

const CODE = /(<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>)/;
const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a>/g;
const IMAGE = /<img\b([^>]*)>/g;

const attribute = (attributes: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1];

const unescapeHtml = (text: string): string =>
  text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** The path of a file beside the page that an `href` or `src` names, or null for an anchor or an address with a scheme. */
function fileOf(address: string | undefined): string | null {
  if (address === undefined || address === '' || address.startsWith('#') || address.includes(':')) return null;
  const text = unescapeHtml(address);
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
}

/** Calls `change` on the markup of the page and leaves every script and style element as it is. */
const inMarkup = (page: string, change: (markup: string) => string): string =>
  page
    .split(CODE)
    .map((part, i) => (i % 2 === 0 ? change(part) : part))
    .join('');

/** Each file the page links to, once, in the order of the page. */
export function linkedFiles(page: string): string[] {
  const found = new Set<string>();
  inMarkup(page, (markup) => {
    for (const [, attributes = ''] of markup.matchAll(/<(?:a|img)\b([^>]*)>/g)) {
      const file = fileOf(attribute(attributes, 'href') ?? attribute(attributes, 'src'));
      if (file !== null) found.add(file);
    }
    return markup;
  });
  return [...found];
}

/** The rank of each role: a file is left out from the highest number down (D416). */
const RANK = { boxed: 0, rest: 1, reviewed: 2, cleanLog: 3, otherShot: 4, cleanShot: 5, wholePage: 6 } as const;

/** The files that a page pass with a problem, or a finding that is not ignored, names. */
function problemFiles(report: Report): Set<string> {
  const live = report.findings.filter((f) => f.status !== 'suppressed');
  const names = new Set<string>();
  for (const f of live) for (const path of [f.evidence.screenshot, f.evidence.requestLog]) if (path) names.add(path);
  for (const p of report.pages) {
    if (!live.some((f) => f.route === p.route && f.viewports.includes(p.viewport))) continue;
    for (const path of [p.screenshot, p.requestLog, p.snapshot]) if (path) names.add(path);
  }
  return names;
}

/** The pictures that a finding of the AI review names, a small one left out: a reader of the copy needs them to follow it. */
function reviewedPictures(report: Report): Set<string> {
  const strong = (report.review?.findings ?? []).filter((f) => f.severity !== 'low');
  if (strong.length === 0) return new Set();
  const byName = pagePicturesByName(report);
  return new Set(strong.flatMap((f) => shownPictures(f, byName).map((picture) => picture.path)));
}

/** The rank of a file of this report: 0 is kept longest. A file with two roles takes the one that keeps it longest. */
export function shareRankOf(report: Report): (path: string) => number {
  const boxed = new Set(report.findings.flatMap((f) => (Array.isArray(f.evidence.pictures) ? f.evidence.pictures.map((p) => p.path) : [])));
  const problem = problemFiles(report);
  const reviewed = reviewedPictures(report);
  const viewport = new Set(report.pages.flatMap((p) => (p.screenshot ? [p.screenshot] : [])));
  const whole = new Set(report.pages.flatMap((p) => (p.screenshotFull ? [p.screenshotFull] : [])));
  const cleanLogs = new Set(report.pages.flatMap((p) => [p.requestLog, p.snapshot].filter((path): path is string => path !== undefined && !problem.has(path))));
  return (path) => {
    // the icon of the site is small and stands at the top of the page
    if (boxed.has(path) || path === report.run.site?.icon) return RANK.boxed;
    if (reviewed.has(path)) return RANK.reviewed;
    if (whole.has(path)) return RANK.wholePage;
    if (shareKindOf(path) === 'picture') return viewport.has(path) && !problem.has(path) ? RANK.cleanShot : RANK.otherShot;
    return cleanLogs.has(path) ? RANK.cleanLog : RANK.rest;
  };
}

/**
 * The files the copy lists itself, because the page does not link to all of them (the requests and the text of a page pass
 * with no problem): the whole result, then the files of each page pass.
 */
export function listedFiles(report: Report): ListedFiles[] {
  const passes = report.pages.map((p) => {
    const files: ReadonlyArray<readonly [string | undefined, string]> = [[p.screenshot, 'screen'], [p.screenshotFull, 'whole page'], [p.requestLog, 'requests'], [p.snapshot, 'page text']];
    return { label: `${p.route} at ${p.viewport} px${p.colorScheme === undefined ? '' : ', dark'}`, files: files.flatMap(([path, name]) => (path ? [{ path, name }] : [])) };
  });
  return [{ label: 'The whole result', files: [{ path: 'report.json', name: 'report.json' }] }, ...passes.filter((p) => p.files.length > 0)];
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** One file as an inert element: a data block that no browser runs. Its body is base64 only, so no content can end it. */
export function shareElement(path: string, type: string, base64: string, gzip = false): string {
  if (!BASE64.test(base64)) throw new Error(`the text of ${path} is not base64`);
  return `<script type="text/plain" data-sc-file="${e(path)}" data-sc-type="${e(type)}"${gzip ? ' data-sc-gzip' : ''}>${base64}</script>`;
}

/** The text in place of a link to a file the copy does not hold; the width filter and the class of a thumbnail stay. */
function gone(attributes: string, inner: string): string {
  const width = attribute(attributes, 'data-w');
  const alt = attribute(inner, 'alt');
  // a picture with no words, such as the icon of the site, is decoration: nothing is said in its place
  if (inner.startsWith('<img') && alt === '') return '';
  const text = inner.startsWith('<img') ? `${WORDS.pictureNotHere} ${alt ?? ''}` : `${inner} ${WORDS.notHere}`;
  return `<span class="nic"${width === undefined ? '' : ` data-w="${width}"`}>${text}</span>`;
}

/** A link to a file of the run, as the copy writes it: a control of the held file, or text that says it is not there. */
function anchor(files: ShareParts['files']): (whole: string, attributes: string, inner: string) => string {
  return (whole, attributes, inner) => {
    const path = fileOf(attribute(attributes, 'href'));
    if (path === null) return whole;
    if (!files.has(path)) return gone(attributes, inner);
    return `<a${attributes.replace(/\shref="[^"]*"/, '')} data-sc="${e(path)}">${withImageData(inner, path)}</a>`;
  };
}

/**
 * `markup` with its `src` replaced by `data-sc-img` of `path`. The replacement is a function: a path comes from a downloaded
 * report, and as a string `$&`, a backtick and `$'` in it would be patterns that copy the matched text into the attribute.
 */
const withImageData = (markup: string, path: string): string => markup.replace(/\ssrc="[^"]*"/, () => ` data-sc-img="${e(path)}"`);

/** A picture that no link holds: it keeps no address either. */
const loneImage =
  (files: ShareParts['files']) =>
  (whole: string, attributes: string): string => {
    const path = fileOf(attribute(attributes, 'src'));
    if (path === null) return whole;
    return files.has(path) ? withImageData(whole, path) : gone('', whole);
  };

const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
const were = (n: number): string => (n === 1 ? 'was' : 'were');

/** `2 pictures and 1 log`, `1 log`; '' for none. */
function files(pictures: number, logs: number): string {
  return [pictures > 0 ? counted(pictures, 'picture') : '', logs > 0 ? counted(logs, 'log') : ''].filter((part) => part !== '').join(' and ');
}

const pathsGone = (parts: ShareParts, why: ShareGone): string[] => [...parts.gone].filter(([, reason]) => reason === why).map(([path]) => path);

/** What the copy never holds, in counts, among the files that the page links to. */
function neverSentence(paths: readonly string[]): string {
  const traces = paths.filter((path) => path.startsWith('traces/')).length;
  const lighthouse = paths.filter((path) => path.startsWith('lighthouse/')).length;
  const other = paths.length - traces - lighthouse;
  const items = [
    traces > 0 ? `${counted(traces, 'browser trace')} (a trace can hold a sign-in)` : '',
    lighthouse > 0 ? counted(lighthouse, 'Lighthouse report') : '',
    other > 0 ? counted(other, 'other file') : '',
  ].filter((item) => item !== '');
  return items.length === 0 ? '' : `Never in this copy: ${items.join(', ')}.`;
}

/** The files left out because they are too large to check for secrets, and the ones past what a copy reads, in counts. */
function fileSentences(unchecked: number, unread: number, unreadable: number): string[] {
  return [
    unreadable > 0 ? `${counted(unreadable, 'file')} ${were(unreadable)} left out because ${unreadable === 1 ? 'it' : 'they'} could not be read.` : '',
    unchecked > 0 ? `${counted(unchecked, 'file')} ${were(unchecked)} left out because ${unchecked === 1 ? 'it is' : 'they are'} too large to check for secrets.` : '',
    unread > 0 ? `${counted(unread, 'file')} ${were(unread)} left out: the run holds more files than this copy reads.` : '',
  ];
}

/** What the copy holds and what it does not, in words and counts. */
function sentences(parts: ShareParts): string[] {
  const held = [...parts.files.values()];
  const holds = files(held.filter((f) => f.kind === 'picture').length, held.filter((f) => f.kind === 'log').length);
  const large = pathsGone(parts, 'size');
  const pictures = large.filter((path) => shareKindOf(path) === 'picture').length;
  const absent = pathsGone(parts, 'absent').length;
  const limit = parts.limit ?? SHARE_COPY_LIMIT_BYTES;
  const left = [
    parts.failed === true ? WORDS.failed : '',
    parts.over !== undefined
      ? `The file is ${sizeText(parts.over, 'up')}, over the limit of ${sizeText(limit, 'down')}: the page alone is that large, so no pictures or logs were added.`
      : large.length > 0
        ? `${files(pictures, large.length - pictures)} ${were(large.length)} left out to keep the file under ${sizeText(limit, 'down')}.`
        : '',
    absent > 0 ? `${counted(absent, 'file')} ${were(absent)} not in the run folder.` : '',
    ...fileSentences(pathsGone(parts, 'unchecked').length, pathsGone(parts, 'unread').length, pathsGone(parts, 'unreadable').length),
    neverSentence(pathsGone(parts, 'never')),
  ].filter((sentence) => sentence !== '');
  const first = `This one file holds ${holds === '' ? 'no pictures or logs' : `${holds} of the run`}.${holds === '' ? '' : ' Whoever gets it can see the screens of the app.'}`;
  return [first, ...left, ...(left.length > 0 ? [WORDS.zip] : [])];
}

function listed(parts: ShareParts): string {
  if (parts.listed.length === 0) return '';
  const file = ({ path, name }: { path: string; name: string }): string =>
    parts.files.has(path) ? `<a data-sc="${e(path)}">${e(name)}</a>` : `<span class="nic">${e(name)} ${WORDS.notHere}</span>`;
  const items = parts.listed.map(({ label, files: held }) => `<li><span>${e(label)}:</span> ${held.map(file).join(' ')}</li>`);
  return `<details><summary>${WORDS.listed}</summary><ul>${items.join('')}</ul></details>`;
}

const note = (parts: ShareParts): string =>
  `<div class="sc-note" role="note"><h2>${WORDS.head}</h2>${sentences(parts).map((s) => `<p>${e(s)}</p>`).join('')}<p class="sc-nojs">${WORDS.noScript}</p>${listed(parts)}</div>\n`;

/** The policy of the page, made narrower: pictures from `data:` only (the copy loads no file), and one script more. */
function copyPolicy(page: string): string {
  return page.replace(/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(">)/, (_whole, open: string, policy: string, close: string) => {
    const narrowed = policy.replace('img-src &#39;self&#39; file: data:', 'img-src data:').replace('script-src ', `script-src &#39;sha256-${SHARE_SCRIPT_HASH}&#39; `);
    return `${open}${narrowed}${close}`;
  });
}

/** Puts `text` before the tabs of the page, which is near its tools. */
const beforeTabs = (page: string, text: string): string => page.replace('<nav class="tabs"', () => `${text}<nav class="tabs"`);

/** The command that opens a trace, as `evidenceLinks` writes it: the copy holds no trace and its reader has no run folder. */
const TRACE_COMMAND = /<br><span class="muted">From the run folder[^<]*<\/span><br><code>npx playwright show-trace [^<]*<\/code>/g;

/** The copy of `page`: the same page, holding its files. */
export function renderShareCopy(page: string, parts: ShareParts): string {
  const linked = inMarkup(copyPolicy(page), (markup) => markup.replace(TRACE_COMMAND, '').replace(ANCHOR, anchor(parts.files)).replace(IMAGE, loneImage(parts.files)));
  const noted = beforeTabs(linked, note(parts)).replace('</head>', () => `<style>${SHARE_CSS}</style>\n</head>`);
  const elements = [...parts.files.values()].map((file) => file.element).join('\n');
  const end = noted.lastIndexOf('</body>');
  return `${noted.slice(0, end)}${SHARE_DIALOG}\n${elements}\n<script>${SHARE_SCRIPT}</script>\n${noted.slice(end)}`;
}

/**
 * `report.html` with the button that opens the file to send. A page cannot make that file from the folder it lies in, so the run
 * writes it, and the words beside the button say how large it is (`copyBytes`), what it holds and that it shows the screens of
 * the app. A copy that holds no pictures or logs (`holdsFiles` false: over the limit, or the files could not be added) says so,
 * and how to send them. Not on paper, where nothing opens.
 */
export const withSendNote = (page: string, name: string, copyBytes: number, holdsFiles = true): string => {
  const what = holdsFiles
    ? 'with the pictures and logs inside. It shows the screens of your app: look at it before you send it.'
    : 'without pictures or logs: the note at its top says why. To send them too, run <code>smokejumper report --zip</code>.';
  const text = `<code>${e(name)}</code> is one file of ${sizeText(copyBytes, 'up')} ${what}`;
  return beforeTabs(page, `<div class="send no-print" data-part="send"><a class="send-open" href="${e(encodeURIComponent(name))}">Open the file to send</a><p>${text}</p></div>\n`);
};
