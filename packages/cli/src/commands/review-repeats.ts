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
  const otherTexts = a.size > 0 && b.size > 0 && shared.length === 0;
  if (normal(earlier.title) === normal(later.title) && earlier.category === later.category) {
    return !otherTexts && (oneWidth || shared.length > 0) ? 'same route, title and category' : undefined;
  }
  const kind = kindOf(earlier.title);
  if (kind === undefined || kind !== kindOf(later.title) || !oneWidth) return undefined;
  if (a.size === 0 || b.size === 0 || !(within(a, b) || within(b, a))) return undefined;
  const [short, long] = [wordsOf(earlier.title), wordsOf(later.title)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return short.size >= 2 && within(short, long) ? `same route, quoted text "${shared[0]}" and kind of fault` : undefined;
}

/** A quoted text the finding says is the one that covers, not the one under it. */
function isCoverer(text: string, quote: string): boolean {
  const q = `["“]${quote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["”]`;
  const before = `${q}(?:\\s+[\\p{L}-]+){0,2}\\s+(?:covers|hides|overlaps|obscures|lies over|sits over|sits on|runs across|is over|is on top)`;
  const after = `(?:covered|hidden|overlapped|obscured)\\s+by\\s+(?:the\\s+|a\\s+)?${q}`;
  return new RegExp(`${before}|${after}`, 'iu').test(text);
}

/** What each check can be matched by: only what names the same text, page fault or file as the finding. */
const BY_CHECK: Partial<Record<string, (f: ReviewFinding, kind: Kind, message: string) => boolean>> = {
  layout: (f, kind, message) => {
    const at = message.lastIndexOf(' covers ');
    if (kind !== 'covered' || at < 0) return false;
    const covered = new Set(quotesIn(message.slice(at)));
    const named = quotesOf(f);
    return named.size > 0 && within(named, covered) && ![...named].some((q) => isCoverer(textOf(f), q));
  },
  overflow: (f, kind, message) => kind === 'sideways' && /\bpage\b/i.test(f.title) && message.startsWith('Page scrolls sideways'),
  'failed-requests': (f, kind, message) => {
    const address = /^GET (\S+) .*\(image\)$/.exec(message)?.[1] ?? /^Cross-origin image (\S+) failed/.exec(message)?.[1];
    const file = address?.split(/[?#]/)[0]?.split('/').pop()?.toLowerCase() ?? '';
    return kind === 'missing-picture' && file.length >= 5 && textOf(f).toLowerCase().includes(file);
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
      BY_CHECK[c.source]?.(f, kind, c.message) === true,
  );
}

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
  const kept = files.map(({ name: file, findings }) => {
    const own: Placed[] = [];
    findings.forEach((finding, index) => {
      const check = checkThatHas(finding, code, widths);
      if (check !== undefined) return void dropped.push({ file, index, finding, reason: `repeats the code check ${check.source}: ${siteValue(check.message)}` });
      for (const of of earlier) {
        const why = repeats(of.finding, finding);
        if (why !== undefined) return void dropped.push({ file, index, finding, of, reason: `repeats ${of.file} findings[${of.index}] ${JSON.stringify(of.finding.title)} (${why})` });
      }
      own.push({ file, index, finding });
    });
    earlier.push(...own);
    return own.map((placed) => placed.finding);
  });
  return { kept, dropped };
}
