/**
 * Which findings of an ingest report again what is already reported: by an earlier answer file of the same ingest, or by a
 * code check of the run. A wrong drop is worse than a repeat, so every rule asks for the same route and the same element
 * or text and kind of fault, and in doubt both stay. Pure: the answers and the report are input, and nothing of either is
 * ever read as more than text.
 */
import type { Report, ReviewFinding } from '@smokejumper/core';
import { siteValue } from './review-paths';

type CodeFinding = Report['findings'][number];

/** A finding by where its answer holds it. */
export interface Placed {
  file: string;
  index: number;
  finding: ReviewFinding;
}

export interface Dropped extends Placed {
  /** what it repeats and why, as the line of the ingest says it */
  reason: string;
  /** the finding of an earlier file it repeats; absent when it repeats a code check */
  of?: Placed;
}

type Kind = 'covered' | 'cut' | 'contrast' | 'alignment' | 'spacing' | 'spelling' | 'missing-picture' | 'sideways' | 'stretched';

/** The words of a title that name a kind of fault. A title that names two kinds, or none, has no kind. */
const KINDS: ReadonlyArray<[Kind, RegExp]> = [
  ['covered', /\b(?:covers?|covered|covering|hides?|hidden|hiding|overlaps?|overlapped|overlapping|obscures?|obscured|obscuring|on top of|lies over|behind)\b/g],
  ['cut', /\b(?:cut off|cut|clipped|clips|clipping|truncated|truncates|truncation|off[- ]screen|past the (?:edge|screen))\b/g],
  ['contrast', /\b(?:low[- ]contrast|contrast|hard to read|unreadable|illegible|faint)\b/g],
  ['alignment', /\b(?:misaligned|misalignment|alignment|not aligned|not in line|off the line)\b/g],
  ['spacing', /\b(?:spacing|gaps?|empty (?:space|area)|padding|margins?|crowded)\b/g],
  ['spelling', /\b(?:typos?|misspell(?:ed|ing|s)?|misspelt|spelling)\b/g],
  ['missing-picture', /\b(?:(?:missing|broken|blank) (?:image|picture|photo|logo|thumbnail|icon)s?|(?:image|picture|photo|logo|thumbnail|icon)s? (?:(?:is|are) )?(?:missing|broken|blank|not (?:loading|loaded|shown)))\b/g],
  ['sideways', /\b(?:scrolls? sideways|sideways scroll(?:ing)?|scrolls? horizontally|horizontal(?:ly)? scroll(?:s|ing|bar)?)\b/g],
  ['stretched', /\b(?:stretched|stretches|distorted|distorts|squashed)\b/g],
];

/** Words that say which part of a page is meant: two findings that differ in one are of two elements. */
const REGION = /\b(?:header|footer|nav|navigation|menu|sidebar|hero|modal|dialog|toolbar)\b/g;
const STOP = new Set(['a', 'an', 'the', 'is', 'are', 'of', 'on', 'in', 'at', 'to', 'and', 'or', 'with', 'for', 'its', 'this', 'that', 'it', 'be', 'by', 'from', 'as', 'has']);
/** A quoted name of a picture file is the evidence, not text of the page. */
const PICTURE_FILE = /\.(?:png|jpe?g|svg|webp|gif)$|screenshots\//;

const normal = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');

function kindOf(title: string): Kind | undefined {
  const found = KINDS.filter(([, words]) => title.toLowerCase().match(words) !== null);
  return found.length === 1 ? found[0]?.[0] : undefined;
}

/** The content words of a title, the words of its kind as the one kind: `covers the price` and `hides the price` are alike. */
function wordsOf(title: string): Set<string> {
  let text = title.toLowerCase();
  for (const [kind, words] of KINDS) text = text.replace(words, ` ${kind.replace('-', '')} `);
  return new Set((text.match(/[\p{L}\p{N}$€£%]+/gu) ?? []).filter((w) => !STOP.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)));
}

const quotesIn = (text: string): string[] => [...text.matchAll(/"([^"]{2,200})"|“([^”]{2,200})”/g)].map((m) => normal((m[1] ?? m[2]) as string)).filter((q) => !PICTURE_FILE.test(q));
const textOf = (f: ReviewFinding): string => `${f.title}\n${f.detail}\n${f.evidence}`;
const quotesOf = (f: ReviewFinding): Set<string> => new Set(quotesIn(textOf(f)));
const regionsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(REGION) ?? []);
const within = (small: ReadonlySet<string>, large: ReadonlySet<string>): boolean => [...small].every((x) => large.has(x));
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && within(a, b);

/** The two name parts of a page, and none in common. */
function namedApart(a: ReviewFinding, b: ReviewFinding): boolean {
  if (!sameSet(regionsOf(a.title), regionsOf(b.title))) return true;
  const [one, other] = [regionsOf(a.detail), regionsOf(b.detail)];
  return one.size > 0 && other.size > 0 && ![...one].some((r) => other.has(r));
}

/** Why `later` is the same report as `earlier`; `undefined` when that is not clear. */
function repeats(earlier: ReviewFinding, later: ReviewFinding): string | undefined {
  if (earlier.route !== later.route || (earlier.url !== undefined && later.url !== undefined && earlier.url !== later.url)) return undefined;
  if (namedApart(earlier, later)) return undefined;
  const oneWidth = earlier.viewport === undefined || later.viewport === undefined || earlier.viewport === later.viewport;
  const [a, b] = [quotesOf(earlier), quotesOf(later)];
  const shared = [...a].filter((q) => b.has(q));
  const oneHoldsTheOther = a.size > 0 && b.size > 0 && (within(a, b) || within(b, a));
  if (normal(earlier.title) === normal(later.title) && earlier.category === later.category) {
    // one title for two elements is common: with no text quoted on both sides, only the same words are the same fault
    const sameTexts = a.size > 0 && b.size > 0 ? oneHoldsTheOther : normal(earlier.detail) === normal(later.detail);
    return sameTexts && (oneWidth || shared.length > 0) ? 'same route, title and category' : undefined;
  }
  const kind = kindOf(earlier.title);
  if (kind === undefined || kind !== kindOf(later.title) || !oneWidth) return undefined;
  if (!oneHoldsTheOther) return undefined;
  const [short, long] = [wordsOf(earlier.title), wordsOf(later.title)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return short.size >= 2 && within(short, long) ? `same route, quoted text "${shared[0]}" and kind of fault` : undefined;
}

/** What a finding says covers: the words before such a verb, or after "covered by" and "behind", in one clause. */
const COVERS = /^(.*?)\b(?:covers|covering|hides|hiding|overlaps|overlapping|obscures|obscuring|lies (?:over|on)|sits (?:over|on|in front of)|runs (?:across|into)|is (?:over|on top of|in front of|drawn over))\b/;
const COVERED_BY = /\b(?:(?:covered|hidden|overlapped|obscured) (?:by|behind|under|beneath)|behind)\b(.*)$/;
const CLAUSES = /[.!?](?=\s|$)|[,;:\n]|\b(?:and|but|because|while|which|so|where)\b/;
/** Words of a selector that say how a box is built or placed, not which box it is. */
const GENERIC = new Set(
  'div span section article main fixed sticky absolute relative top bottom left right box wrapper wrap container inner outer content item nth type child data testid aria label role class the flex grid full root app page active open show visible hidden'.split(' '),
);

/** The covers a finding names. A quoted text is taken out first: it is text of the page and says nothing by its own words. */
function namedCovers(f: ReviewFinding): string[] {
  const clauses = textOf(f).toLowerCase().replace(/"[^"]*"|“[^”]*”/g, '""').split(CLAUSES);
  return clauses.flatMap((clause) => [COVERS.exec(clause)?.[1], COVERED_BY.exec(clause)?.[1]]).filter((phrase): phrase is string => phrase !== undefined);
}

/** The words that name the element of a selector: those of its last part, without tags and classes any box could have. */
function elementWords(selector: string): string[] {
  const last = selector.trim().split(/\s*>\s*|\s+/).pop() ?? '';
  const words = last.replace(/:[\w-]+\([^)]*\)/g, '').split(/[^a-zA-Z]+|(?<=[a-z])(?=[A-Z])/);
  return words.map((w) => w.toLowerCase()).filter((w) => w.length >= 3 && !GENERIC.has(w));
}

/**
 * The finding says what covers, and every cover it says is the element of the check, by every word of the element's name:
 * a "chat banner" is not the "cookie-banner".
 */
function namesOnlyThisCover(f: ReviewFinding, selector: string): boolean {
  const element = elementWords(selector);
  const covers = namedCovers(f);
  if (element.length === 0 || covers.length === 0) return false;
  return covers.every((phrase) => {
    const words = (phrase.match(/\p{L}+/gu) ?? []).flatMap((word) => [word, word.replace(/s$/, '')]);
    return element.every((name) => words.includes(name));
  });
}

/** The names of the pictures of a run, which a finding cites as evidence: never a picture of the site. */
const SCREENSHOT = /screenshots\/[^\s"'`“”<>()]+|[^\s"'`“”<>()/]*@\d+(?:-part\d+)?\.png/gi;
const PICTURE = /\.(?:png|jpe?g|svg|webp|gif|avif|ico|bmp)$/;

/** The words of a finding that could name a file: no query, no hash, no full stop behind them. */
const fileWords = (f: ReviewFinding): string[] =>
  textOf(f)
    .replace(SCREENSHOT, ' ')
    .toLowerCase()
    .split(/[\s"'`“”<>()[\]{},;]+/)
    .map((word) => word.replace(/[.:!?]+$/, '').split(/[?#]/)[0] ?? '')
    .filter((word) => word !== '');

/** `word` is the whole name, path or address of the file at `at`. */
function namesFile(word: string, at: URL): boolean {
  const path = at.pathname.toLowerCase();
  if (!word.includes('//')) return word === path || path.endsWith(`/${word}`);
  try {
    const written = new URL(word);
    return written.host === at.host && written.pathname === path;
  } catch {
    return false;
  }
}

/** The finding names the file that failed, by its whole name, and no other picture. */
function namesOnlyThisPicture(f: ReviewFinding, address: string, page: string): boolean {
  let at: URL;
  try {
    at = new URL(address, page);
  } catch {
    return false;
  }
  if ((at.pathname.split('/').pop() ?? '').length < 5) return false;
  const words = fileWords(f);
  return words.some((w) => namesFile(w, at)) && words.every((w) => !PICTURE.test(w) || namesFile(w, at));
}

/** The title says that the page itself scrolls sideways, and nothing more: a box of the page that does is another fault. */
const PAGE_SCROLLS = /^(?:(?:the|this) )?(?:whole |entire )?(?:[\w-]+ )?page (?:itself )?scrolls? (?:sideways|horizontally)(?: (?:at|on) (?:\d+ ?px|(?:the |a )?(?:phone|mobile|(?:narrow|small) screen)))*$/;

/** What each check can be matched by: only what names the same text, page fault or file as the finding. */
const BY_CHECK: Partial<Record<string, (f: ReviewFinding, kind: Kind, check: CodeFinding) => boolean>> = {
  layout: (f, kind, { message }) => {
    const at = message.lastIndexOf(' covers ');
    if (kind !== 'covered' || at < 0) return false;
    const covered = new Set(quotesIn(message.slice(at)));
    const named = quotesOf(f);
    return named.size > 0 && within(named, covered) && namesOnlyThisCover(f, message.slice(0, at));
  },
  overflow: (f, kind, { message }) => kind === 'sideways' && PAGE_SCROLLS.test(normal(f.title)) && message.startsWith('Page scrolls sideways'),
  'failed-requests': (f, kind, { message, url }) => {
    const address = /^GET (\S+) .*\(image\)$/.exec(message)?.[1] ?? /^Cross-origin image (\S+) failed/.exec(message)?.[1];
    return kind === 'missing-picture' && address !== undefined && namesOnlyThisPicture(f, address, url);
  },
};

/** The code check that already reports `f`, at every width the finding speaks of. */
function checkThatHas(f: ReviewFinding, code: readonly CodeFinding[], widths: readonly number[]): CodeFinding | undefined {
  const kind = kindOf(f.title);
  if (kind === undefined) return undefined;
  const seenAt = f.viewport === undefined ? widths : [f.viewport];
  return code.find(
    (c) =>
      c.status !== 'suppressed' &&
      c.route === f.route &&
      (f.url === undefined || f.url === c.url || (c.urls ?? []).includes(f.url)) &&
      seenAt.every((w) => c.viewports.includes(w)) &&
      BY_CHECK[c.source]?.(f, kind, c) === true,
  );
}

const SEVERITY_RANK = { low: 0, medium: 1, high: 2 } as const;

/**
 * `kept` with what a dropped repeat of it says more of, and the words for it: the higher severity, every width when the two
 * were not of one, and its `loss` when the kept one has none.
 */
function takenFrom(kept: ReviewFinding, dropped: ReviewFinding): { finding: ReviewFinding; taken: string[] } {
  const finding = { ...kept };
  const taken: string[] = [];
  if (SEVERITY_RANK[dropped.severity] > SEVERITY_RANK[kept.severity]) {
    finding.severity = dropped.severity;
    taken.push(`severity ${dropped.severity}`);
  }
  if (kept.viewport !== undefined && dropped.viewport !== kept.viewport) {
    delete finding.viewport;
    taken.push('all widths');
  }
  if (kept.loss === undefined && dropped.loss !== undefined) {
    finding.loss = dropped.loss;
    taken.push('its loss');
  }
  return { finding, taken };
}

const listed = (words: readonly string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/**
 * The findings of each file without what is already reported, and what was dropped. A finding is compared with the code
 * checks of the run and with the kept findings of the files before its own, never with another of its own file: one reader
 * that wrote two meant two. `widths` are the widths of the run.
 */
export function dropRepeats(
  files: ReadonlyArray<{ name: string; findings: readonly ReviewFinding[] }>,
  code: readonly CodeFinding[],
  widths: readonly number[],
): { kept: ReviewFinding[][]; dropped: Dropped[] } {
  const earlier: Placed[] = [];
  const dropped: Dropped[] = [];
  // what is kept of a finding that took something from a repeat; a later file is still compared with it as it was written
  const enriched = new Map<Placed, ReviewFinding>();
  const taken = files.map(({ name: file, findings }) => {
    const own: Placed[] = [];
    findings.forEach((finding, index) => {
      const check = checkThatHas(finding, code, widths);
      if (check !== undefined) return void dropped.push({ file, index, finding, reason: `repeats the code check ${check.source}: ${siteValue(check.message)}` });
      for (const of of earlier) {
        const why = repeats(of.finding, finding);
        if (why === undefined) continue;
        const merged = takenFrom(enriched.get(of) ?? of.finding, finding);
        enriched.set(of, merged.finding);
        const more = merged.taken.length === 0 ? '' : `; the kept one takes ${listed(merged.taken)}`;
        return void dropped.push({ file, index, finding, of, reason: `repeats ${of.file} findings[${of.index}] ${JSON.stringify(of.finding.title)} (${why})${more}` });
      }
      own.push({ file, index, finding });
    });
    earlier.push(...own);
    return own;
  });
  return { kept: taken.map((own) => own.map((placed) => enriched.get(placed) ?? placed.finding)), dropped };
}
